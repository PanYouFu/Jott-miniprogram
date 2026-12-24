# ai-cost-behavior — 实施蓝图

> 日期：2026-12-17 | 状态：F4/F5 本地实现与门禁通过，待部署与真机验证 | profile：fullstack / standard
> 输入：[brief.md](brief.md)、[contract.md](contract.md)、[backend-design.md](backend-design.md)、[frontend-design.md](frontend-design.md)

## Scope budget

### Allowed files/modules

- `cloudfunctions/parseUserInput/index.js`、`runtime.js`（新增）、`policy.js`（新增）、`prompt.js`、`config.json`
- `cloudfunctions/parseUserInput/vendor/cloud-auth/*`（仅由同步脚本生成）
- `cloudfunctions/taskCrud/runtime.js`
- `miniprogram/utils/parse-input.js`、`miniprogram/utils/ai-behavior.js`（新增）
- `miniprogram/pages/text-input/index.{js,wxml,wxss}`
- `miniprogram/pages/scene-empty/index.{js,wxml,wxss}`
- `miniprogram/pages/ai-result/index.{js,wxml,wxss}`
- `miniprogram/pages/scene-checklist/index.js`
- `scripts/sync-cloud-auth.js`
- `scripts/check-ai-cost.js`（新增）、`scripts/check-ai-client.js`（新增）、`scripts/check-ai-behavior.js`（新增）
- `.claude/workflow/manifest.json`
- `cloudbase/database/rules/ai_usage_daily.json`、`ai_quota_whitelist.json`、`ai_parse_cache.json`（新增）
- `cloudbase/database/README.md`
- `docs/history/features/ai-cost-behavior/*`、`docs/README.md`、`docs/history/prd/Jott-ai-parse-limits-and-cost-protection.md`（仅状态同步）

### 明确不改

- 不新增 npm 依赖、云函数、定时任务、页面、组件、OpenAPI 权限或付费能力。
- 不修改 `remind` 的 AI 摘要、提醒触发、提醒数据模型。
- 不保存原文样本，不创建 `ai_eval_samples`，不改行为日志为内容仓库。
- 不清理 `_openid`，不恢复手机号/合并/注销。
- 不部署、不创建远程集合、不修改线上规则或环境变量。

### Stop-and-ask triggers

- 需要额外集合、索引、TTL 配置之外的后台任务或第三方依赖；
- 需要改表结构、迁移旧任务、清理旧数据或修改 CloudBase 安全规则；
- 用户-visible 交互超出输入计数、提示条和后台埋点；
- 发现现有 AI PRD 的已确认数值/口径需要改变。

## 文件与职责

| 文件 | 职责 |
|---|---|
| `parseUserInput/policy.js` | 纯规则：规范化、Unicode 长度、环境配置、输出收敛、UTC+8 日期、模型 JSON 提取 |
| `parseUserInput/runtime.js` | 鉴权、限流/预算事务、缓存锁、DeepSeek 调用、结构化日志 |
| `parseUserInput/index.js` | 绑定 SDK、node-fetch、env 与 runtime |
| `parseUserInput/prompt.js` | 提升 prompt 版本并输出 `{items:[...]}` |
| `taskCrud/runtime.js` | 来源保留、遥测非阻断、`recordTaskSkip`、`recordAiReview` |
| `miniprogram/utils/parse-input.js` | 客户端规范化、5 分钟缓存、错误对象和 meta 透传 |
| `miniprogram/utils/ai-behavior.js` | review payload 构造、reviewId、结果警告文案、skip 调用封装 |
| 页面层 | 1000 字上限/计数、警告提示、确认 review 与跳过事件的后台触发 |

## 垂直切片

### 切片 1：AI 服务端成本保护

- `parseUserInput` 接入共享鉴权，增加 policy/runtime、vendor 同步目标与 20 秒超时配置（安全预算 18 秒、上游请求上限 12 秒）。
- 实现输入输出边界、结构化错误、分钟/日/全站额度、白名单、5 分钟缓存、并发锁和脱敏结构化日志。
- 新增三个集合的客户端禁读写规则声明与数据库 README 运行前检查。
- `scripts/check-ai-cost.js` 覆盖纯规则、事务、缓存、并发等待、白名单、日志隐私和旧客户端兼容。

### 切片 2：客户端限制反馈

- 客户端 `parseText()` 使用同口径规范化缓存，透传 code/retryable/truncated/warnings/cacheHit。
- 文字页/场景页限制 1000 字并显示计数；结果页显示裁剪与字段修正提示。
- `scripts/check-ai-client.js` 覆盖客户端缓存、错误字段、旧响应兼容、计数和页面提示接线。

### 切片 3：第一层无原文行为事件

- 修正任务后续行为的 `source` 和 edit 的 `changed_fields`；所有日志写入 best-effort。
- 新增 `recordTaskSkip`、`recordAiReview`；场景卡片跳过与 AI 结果确认接入后台调用。
- 测试确保任何日志/fixture 中不出现用户原文、AI 内容或任务内容；重复 review 幂等。
- `scripts/check-ai-behavior.js` 覆盖来源保留、失败不阻断、skip、review 校验/幂等与页面接线。

## 依赖与集成顺序

1. 先完成切片 1 的契约测试（纯规则 + fake DB/fetch），再实现 runtime/policy，跑 `check-ai-cost.js`。
2. 切片 2 只依赖已冻结合约，可独立实现并通过 `check-ai-client.js`。
3. 切片 3 只依赖现有 `taskCrud` 鉴权/数据库和 `ai-result` 状态，可独立实现并通过 `check-ai-behavior.js`。
4. 三个切片均进入 manifest `unit`/`contract`，统一跑 f4/f5 门禁。

## 兼容矩阵与发布顺序

| 服务端 | 客户端 | 结果 |
|---|---|---|
| 旧 `parseUserInput` | 旧客户端 | 行为不变 |
| 旧 `parseUserInput` | 新客户端 | 新字段走安全默认值；客户端缓存/提示仍可用 |
| 新 `parseUserInput` | 旧客户端 | 主响应字段不变，旧客户端正常解析 |
| 新 `parseUserInput` | 新客户端 | 完整限制反馈、服务端成本保护与元数据 |
| 旧 `taskCrud` | 新客户端 | skip/review 调用返回未知 action，客户端静默忽略；任务主链路正常 |
| 新 `taskCrud` | 旧客户端 | additive action；旧客户端不调用，无副作用 |

部署顺序（F6，需另行授权）：

1. 创建 `ai_usage_daily`、`ai_quota_whitelist`、`ai_parse_cache` 并应用禁读写规则。
2. 确认环境变量，并确认 `parseUserInput` 部署为 20 秒超时配置。
3. 部署新版 `parseUserInput`，观察日志中的限流/缓存/错误分布。
4. 部署新版 `taskCrud`，确认任务主链路与行为日志。
5. 最后发布新版小程序客户端，真机验证限制文案、裁剪提示和埋点。

回滚：先回退客户端；再回退函数。新集合文档可保留，旧函数忽略它们；回退 `parseUserInput` 会失去成本保护，必须作为临时风险处置而不是长期状态。

## 验证与完成定义

- F4：新增测试先红后绿；全量 `typecheck + unit + contract` 通过；vendor 与共享鉴权同步一致。
- F5：复查 Scope budget、错误码/权限/并发/日志隐私与回归；明确记录“未部署、未创建远程集合、未真机验证”。
- F6 未授权前保持 `verified`，不得写 `released`。

