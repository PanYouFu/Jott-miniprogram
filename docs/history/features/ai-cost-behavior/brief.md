# ai-cost-behavior — 需求简报

> 日期：2026-12-17 | 所属 feature：`ai-cost-behavior` | 状态：F1 已确认 | profile：fullstack / standard

## 目标

上线前补上两组上线门槛：

1. 为 `parseUserInput` 增加服务端输入输出约束、用户与全站成本保护、缓存、白名单和可观测性。
2. 补齐阶段二需要的第一层无原文行为数据：记录动作、场景、时间、来源、对象 ID 和结果，不保存用户原文、AI 返回内容或任务内容。

## 用户结果与完整流程

### AI 解析成本保护

- 用户从文字或语音入口发起解析；云函数只信任微信平台上下文，通过 `uid` 区分用户，不接受客户端传入的 `uid` 或身份字段。
- 服务端先规范化输入并校验 1000 个 Unicode 字符上限。空输入或超长输入不调用 LLM，不扣每日额度。
- 非白名单用户受到 5 次/分钟、30 次/日、20,000 字符/日限制，并受全站 1,000 次/日、300,000 字符/日预算约束。
- 同一用户、相同规范化文本、相同 prompt 版本和 UTC+8 日期在 5 分钟内复用服务端解析结果；只缓存成功且有事项的结果，不做语义缓存，不跨用户复用。
- 缓存命中不扣每日与全站额度，但仍计入每分钟请求；相同用户的相同文本并发请求不应重复穿透到 LLM。
- 只有真正准备发往 LLM 的请求才扣每日与全站额度；发出后即使超时或上游失败也不自动返还，且绝不自动重试。
- DeepSeek 请求上限 12 秒，`max_tokens = 3000`；`parseUserInput` 云函数超时 20 秒，内部安全预算 18 秒。
- 模型输出由服务端强制收敛：最多 15 条、单条最多 120 个 Unicode 字符，非法时间/场景/图标局部降级，整体结构错误才判失败。
- 超限、频控、全站繁忙、裁剪和字段修正都保留用户原文，并给出可区分的中文反馈；不自动重试。
- 白名单按 `uid` 配置，跳过全部成本保护，但仍记录调用结果、耗时、缓存命中和实际 token usage。
- 每次请求记录结构化日志：请求 ID、`uid` 不可逆哈希、缓存命中、输入字符数、token usage、耗时、状态、错误码和白名单标记；禁止记录原文、模型完整响应或 API Key。

### 第一层行为数据

- 现有任务行为 `add / done / restore / edit / delete` 继续写入 `behavior_logs`，并保留任务最初来源 `manual / ai_suggest`，不因后续完成、编辑、删除而变成 `manual`。
- 场景卡片模式下用户跳过一张卡片时记录 `skip`，只记录行为，不改变任务状态。
- AI 结果页记录用户最终如何处置 AI 解析结果：展示、接受、拒绝、编辑和手动新增的数量，以及不含原文的建议分类信息；用于计算建议接受率和定位被拒绝的类型。
- 行为日志只记录 `uid`、任务或建议的匿名 ID、场景、时间上下文、来源、动作和结果，不记录用户原文、AI 生成的待办内容、任务内容或编辑前后的文本。
- 行为记录失败不能阻塞用户新增、完成、编辑、删除任务或确认 AI 结果；核心任务操作不能被遥测错误回滚或要求重试。

## 系统边界与权限

- `parseUserInput` 改用共享 `cloud-auth`，每个请求解析一次 `uid`；`parseUserInput` 新增为 `scripts/sync-cloud-auth.js` 的部署副本目标。
- 新增三组仅服务端访问的 AI 数据：
  - `ai_usage_daily`：用户与全站 UTC+8 自然日计量；
  - `ai_quota_whitelist`：按 `uid` 的服务端白名单；
  - `ai_parse_cache`：按用户隔离的 5 分钟解析结果缓存与短期并发锁。
- 三个新集合的客户端规则均声明为 `read: false / write: false`；不新增客户端直写、OpenAPI 权限或开放存储。
- 白名单本期不提供管理页面，由管理员通过 CloudBase 控制台维护集合文档。
- `taskCrud` 仍是任务及行为日志唯一写入口；行为事件必须校验当前 `uid` 的任务归属。
- 不改变现有任务、历史、统计、提醒的数据归属和页面入口。

## 失败、重试与兼容

- 鉴权失败不调用 LLM，也不执行后续 handler；返回统一 `success:false + code + error + retryable`。
- 输入校验失败、分钟限流、每日次数/字符限制、全站熔断和上游失败使用不同错误码与用户文案；客户端保留原文，只有用户主动操作才能重试。
- 服务端缓存或并发锁失败不导致重复调用 LLM；锁等待超时返回可重试的“处理中”错误，不消耗每日额度。
- 响应保留现有 `success / items / rawText / error` 主结构，新增 `code / retryable / truncated / warnings / meta` 为向后兼容字段；旧客户端仍可继续展示 `items` 与 `rawText`。
- 现有 `parseText()` 客户端 5 分钟缓存继续保留，但其命中不作为成本保护依据。
- 本地不部署、不创建远程集合、不修改线上配置；云端资源创建、规则应用和函数部署留到获得明确发布授权后的 F6。

## 非目标

- 不保存用户原文、AI 原始响应、拒绝项原文或编辑前后文本作为 Eval 样本；`ai_eval_samples` 不在本期。
- 不做语义缓存、自动重试、付费套餐、剩余额度页面或额度购买。
- 不做阶段二习惯预测、向量搜索、RAG、推荐 UI、评估看板或监控大屏。
- 不做提醒定时器 AI 摘要的成本限制；该项是已确认 AI PRD 的显式非目标，若要一起做需另扩范围。
- 不做旧 `_openid` 清理。
- 不恢复手机号绑定、账号合并或注销。

## 验收标准

- 1000/1001 字符、15/16 条、120/121 字符边界正确，裁剪与字段降级标记可见。
- 非法时间、场景、图标只修正对应字段；非法 JSON、缺少事项数组或模型空内容整体失败。
- 分钟限制包含缓存命中；每日与全站只扣真实 LLM 尝试；北京时间跨日重置正确。
- 并发请求下用户与全站计数原子，不能绕过额度；相同用户同文本并发只产生一次 LLM 调用。
- 缓存按用户、规范化文本、prompt 版本和日期隔离，只存 5 分钟，不保存原始输入。
- 白名单跳过全部保护但仍写结构化日志；日志不含原文、任务内容、完整模型响应或密钥。
- 所有任务动作保留 `uid` 与真实来源；`skip`、AI 结果接受/拒绝/编辑统计均可验证，且任何内容字段都不进入 `behavior_logs`。
- 行为记录写入失败时任务操作仍成功；现有文字、语音、场景入口和历史/统计/提醒回归通过。
- 本地 typecheck、unit、contract 门禁全部通过；真实 CloudBase 事务、规则和部署验证留给 F6。

## Context check

- **Sources inspected**：`CLAUDE.md`、`.claude/workflow/manifest.json`、`docs/history/prd/Jott-ai-parse-limits-and-cost-protection.md`、`docs/history/prd/Jott-product-requirements.md`、`docs/history/design/Jott-interaction-data-model.md`、`shared/cloud-auth/`、`scripts/sync-cloud-auth.js`、`cloudfunctions/parseUserInput/`、`cloudfunctions/taskCrud/runtime.js`、`miniprogram/utils/parse-input.js`、`miniprogram/utils/scene.js`、`miniprogram/pages/ai-result/index.{js,wxml}`、`miniprogram/pages/text-input/index.js`、`miniprogram/pages/scene-empty/index.js`、`miniprogram/pages/scene-checklist/index.js`、`cloudbase/database/README.md`、`cloudbase/database/rules/`。
- **Reuse candidates**：现有 `behavior_logs`、`taskCrud` 统一鉴权和 `uid` 归属、`shared/cloud-auth`、`parseUserInput/prompt.js`、客户端 `parse-input.js` 5 分钟缓存、`ai-result` 现有拒绝/撤回/编辑状态和场景映射。
- **Current hard constraints**：业务云函数只信任微信平台上下文；集合由云函数管理端访问；云函数独立打包，共享鉴权必须同步 vendor 副本；现有应用无 npm lint/build，门禁依靠 `node --check` 和无头测试；不新增付费能力或 OpenAPI 权限。
- **Conflicting or stale documents**：产品 PRD 3.4 一方面要求采集输入原文与 AI 返回结果，隐私章节和交互数据模型又规定行为日志只记行为、不存内容；本期按用户确认的第一层方案取“不存原文”，把原文样本留出本期。当前 `taskCrud` 后续动作把 `source` 固定写为 `manual`，与数据模型“source 表示操作对象来源”不一致，本期修正。
- **Unresolved facts**：CloudBase 新集合是否已存在需要 F6 部署授权后只读核对；个人版云函数超时固定 3 秒，仓库配置已按 3 秒修正，不存在“设为 10 秒”的步骤。

## Decision check

### Confirmed

- 实现 AI 解析成本保护完整主功能，不扩展到提醒摘要 AI 调用。
- 行为数据只做第一层，不保存用户原文、AI 返回文本或编辑前后文本。
- 不清理旧 `_openid`，不恢复暂缓的账号切片。
- 本地实现不包含远程部署或云端资源写入。

### Agent-decidable

- 模块拆分、集合文档 ID 规则、错误码命名、缓存锁等待策略、日志格式和测试桩形态。
- 行为事件的具体 action 命名与聚合方式，只要满足“无原文、可算接受率、保留来源、不阻塞主流程”。

### User decision required (blocking)

- 无。用户已确认“只做第一层和 AI 成本保护”；提醒摘要按既有 PRD 明确留在范围外。

结论：无阻塞产品决策；不触发 brainstorming。用户已明确批准开始实现该范围，进入 F2/F3 并推进至本地验证。
