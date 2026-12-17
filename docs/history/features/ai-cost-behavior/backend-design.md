# ai-cost-behavior — 后端数据与信任设计

> 状态：F2 已确认 | 日期：2026-12-17（基于既有 AI PRD 与共享 cloud-auth）

## 模块边界

### `cloudfunctions/parseUserInput/`

- `index.js`：薄包装，读取运行环境并注入 `cloud`、`db`、`fetch`、环境变量。
- `runtime.js`：鉴权、分钟额度、缓存锁、每日/全站预算、LLM 调用、结构化日志。
- `policy.js`：纯函数——输入规范化、Unicode 计数、配置解析、时间/场景/图标/输出收敛、UTC+8 日期键、JSON 提取。
- `prompt.js`：更新输出格式为 `{"items":[...]}` 并要求模型严格遵守字段约束，导出 `PROMPT_VERSION`。
- `vendor/cloud-auth/`：由 `scripts/sync-cloud-auth.js` 同步，禁止手改。
- `config.json`：`timeout` 按个人版上限设为 3；`permissions.openapi` 仍为空。

### `cloudfunctions/taskCrud/`

- `runtime.js` 新增 `recordTaskSkip`、`recordAiReview`，并抽取 `safeWriteBehaviorLog()`。
- 行为写入失败只记录不含内容的通用错误，不阻断核心任务操作。
- 所有任务查找与更新继续带 `uid` 条件；新增 action 不信任客户端身份。

### 客户端

- `miniprogram/utils/parse-input.js`：规范化、缓存、错误对象与新增响应元数据。
- `miniprogram/utils/ai-behavior.js`（新增小型纯逻辑模块）：构造无原文的 review payload、生成 reviewId、决定 warnings 文案；避免把逻辑散进页面。
- 页面只负责触达：`text-input`、`scene-empty` 输入限制；`ai-result` 提示与 review；`scene-checklist` skip。

## 数据模型

### `ai_usage_daily`

文档 `_id`：

- 用户：`u_${date}_${uid}`
- 全站：`g_${date}`

字段：

```js
{
  scope: 'user' | 'global',
  date: 'YYYY-MM-DD',            // UTC+8
  uid,                           // 仅 user scope
  minute_key: 'YYYY-MM-DDTHH:mm',// 仅 user scope
  minute_requests: number,
  daily_llm_requests: number,
  daily_input_chars: number,
  last_request_at: Date,
  created_at: Date,
  updated_at: Date
}
```

- 日期切换自然生成新文档，不需要重置任务。
- 分钟窗口通过比较 `minute_key` 自动归零。
- 所有读写仅在 `db.runTransaction()` 中完成，依赖冲突重试保证原子性。
- 计数失败 fail closed：不把额度状态不确定的请求发往 LLM。

### `ai_quota_whitelist`

文档 `_id = uid`，字段按 PRD：`reason`、`created_by`、`created_at`、`expires_at`、`revoked_at`。只有控制台/管理端维护，无客户端接口。读取时仅在 `revoked_at == null` 且 `expires_at == null || expires_at > now` 时生效。

### `ai_parse_cache`

文档 `_id = c_${HMAC-SHA256(cacheMaterial, DEEPSEEK_API_KEY)}`。`cacheMaterial = uid + '\0' + normalizedText + '\0' + promptVersion + '\0' + date`，原文不落库、不进 ID。

```js
{
  uid,
  prompt_version,
  status: 'processing' | 'ready',
  request_id,          // processing 时标识持有者
  lock_expires_at,     // 5 秒，大于云函数 3 秒硬上限；崩溃后允许接管
  items,               // ready 后保存服务端收敛后的结果
  truncated,
  warnings,
  expires_at,          // ready 后 now + 5 分钟
  created_at,
  updated_at
}
```

- ready 且未过期、uid/prompt_version 匹配才命中；不返回已过期文档。
- 过期缓存文档不会命中；物理清理由部署环境的 TTL/运维策略负责，本期 handler 不扫描全表。
- 缓存只保存结果，不保存 `rawText`；不跨用户、不做语义相似匹配。

### `behavior_logs`

保持现有集合。新增 `skip` 与 `ai_review` 文档，并修正 `done/restore/edit/delete` 的 `source` 为任务原来源。所有文档不保存任何原文或内容字段。

## `parseUserInput` 执行顺序

1. 生成 `request_id`，记录开始时间。
2. `withAuthenticatedUser()` 解析 `uid`；失败只记无身份日志并返回统一 auth failure。
3. 规范化输入并计算 Unicode 字符数；空或超 1000 直接返回，不读写用量、不调用 LLM。
4. 读取白名单；普通用户执行分钟额度事务，超限返回 `AI_RATE_LIMITED`。
5. 计算 cache key，尝试事务获取缓存：命中返回；已有有效锁则每 100ms 等待，最多约 0.4 秒；锁过期可接管。等待超时返回 `AI_IN_PROGRESS`，不能用掉模型调用预算。
6. 获得锁后（非白名单）在单个事务中检查并递增用户、全站每日请求与字符计数；超限则释放锁并返回对应错误。
7. 调 DeepSeek，固定 `max_tokens=3000`、不自动重试。函数内部安全预算 2.4 秒；请求超时取 `min(1900ms, 剩余安全预算)`，小于 250ms 就不再发起请求，直接释放锁并返回 `AI_UPSTREAM_TIMEOUT`，为缓存写入和响应保留至少 600ms。模型为 `deepseek-v4-flash`。
8. 解析并收敛输出；字段级错误局部修正；结构错误或空数组判失败。
9. 成功用单次直接更新写入 ready cache（5 分钟）；失败用单次直接更新释放当前 request_id 持有的锁。锁 TTL 5 秒大于函数 3 秒硬上限，本次执行期间不会被其他请求接管，因此不再用事务做收尾写。
10. 结构化日志包含结果、token usage、耗时、是否命中、是否白名单；任何分支都输出一条，不包含原文/模型响应/密钥。

## 并发与故障语义

- 分钟额度、用户日额度、全站日额度各自是独立原子事务；相同文本并发由缓存锁阻断第二次 LLM。
- 第二个并发请求等待锁完成后可复用结果；等待超时返回 `AI_IN_PROGRESS`，不扣每日额度。
- 预算预留发生在真正调用前；调用一旦发起，上游失败/超时均不返还（符合 PRD）。
- 缓存锁释放必须校验 `request_id`，避免慢请求释放新持有者的锁。
- 锁/用量存储异常返回 `AI_UNAVAILABLE`，不调用 LLM。
- 上游返回内容不在日志输出中；HTTP 错误只记状态码和错误码。

## 配置与可观测性

完整运行时效、嵌套预算、废弃数值和错误对照见 [time-budget.md](time-budget.md)。修改任一时间常数前先对照该文档，不能只调大单个值。

环境变量及默认值严格使用 PRD：

`AI_USER_MINUTE_LIMIT=5`、`AI_USER_DAILY_LIMIT=30`、`AI_USER_DAILY_CHARS=20000`、`AI_GLOBAL_DAILY_LIMIT=1000`、`AI_GLOBAL_DAILY_CHARS=300000`。

非法/负数配置回退默认值并打一条不含敏感内容的警告。

结构化日志字段：`request_id`、`uid_hash`、`source`、`cache_hit`、`input_chars`、`token_usage`、`duration_ms`、`status`、`error_code`、`limit_reason`、`whitelist`、`truncated`。`uid_hash` 使用带固定域分离的 SHA-256，不输出 `uid` 原文到日志；集合文档里的 `uid` 是业务归属必需字段。

## 兼容、回滚与部署前置

- 新集合不存在或未应用规则前，新 `parseUserInput` 应 fail closed，不产生无上限调用；旧函数无保护，因此发布顺序必须先是集合/规则，再函数，再客户端。
- 回滚函数不会删除已有用量/缓存文档；旧函数忽略它们。若回滚到旧函数，必须接受成本保护失效风险并尽快处理。
- `taskCrud` 新日志为 additive，回滚客户端或函数不会影响任务数据。
- 本 feature 不执行部署、不创建集合。F6 必须：
  1. 创建 `ai_usage_daily`、`ai_quota_whitelist`、`ai_parse_cache`；
  2. 应用三个 `read:false / write:false` 规则，并核对；
  3. 确认 `parseUserInput` 云函数超时为个人版 3 秒上限，并配置上述环境变量及保留现有 API Key；
  4. 部署 `parseUserInput`、`taskCrud`；
  5. 真机验证正常解析、限流/缓存日志、行为日志无原文；
  6. 之后才发布客户端。

## 验证矩阵

- 纯函数：空白规范化、Unicode 边界、15/16 条、120/121 字、时间范围/非法时间、场景/图标白名单、JSON 结构失败、emoji 截断、条数裁剪与单条裁剪提示区分。
- 预算与缓存：分钟含缓存命中；日/全站只扣真实 LLM；白名单绕过；UTC+8 跨日/分钟；事务失败 fail closed；同文本并发等待/复用；锁过期接管和 request_id 保护。
- 鉴权与兼容：伪造 uid/额度无效；auth failure 不执行 handler；旧响应消费者仍可工作。
- 日志隐私：任何路径都不含原文、AI 返回正文、API Key；token/耗时/状态/白名单字段齐全。
- 行为日志：source 保留、edit changed_fields 无值、skip 不改任务、review 无原文且幂等、遥测失败不阻断核心操作。

