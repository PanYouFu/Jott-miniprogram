# ai-cost-behavior — 前后端契约

> 版本：v1 | 日期：2026-12-17 | 状态：F2 已确认（基于用户批准的 F1 与既有 AI PRD）

## 适用范围

- `parseUserInput`：身份、输入约束、输出收敛、成本保护、缓存和结构化反馈。
- `taskCrud`：第一层行为事件、来源保留和 AI 结果反馈；不改既有任务数据结构。
- 新增服务端集合：`ai_usage_daily`、`ai_quota_whitelist`、`ai_parse_cache`。

## `parseUserInput` 请求

```js
{
  text: string,              // 必填；客户端不做权威校验
  source: 'text' | 'voice'   // 可选，缺省为 text，仅用于日志
}
```

- 客户端传入的 `uid`、`openid`、额度、白名单或模型参数全部忽略。
- 服务端从 `getWXContext()` 经共享 `cloud-auth` 解析 `uid`；每个请求只解析一次。
- `text` 先做规范化：去首尾空白，连续空格/换行/制表符压成一个半角空格，保留文字、标点和大小写。
- 输入长度按 Unicode 码点计数，最多 1000。

## `parseUserInput` 成功响应

```js
{
  success: true,
  items: [{
    content: string,                     // 1–120 个 Unicode 字符
    time: string | null,                 // 合法 ISO 时间，原样保留时区语义
    timeDisplay: string | null,          // 最多 30 个 Unicode 字符
    scene: '出门' | '上班' | '购物' | null,
    icon_name: string | null,            // prompt.js ICONS 白名单内的 name
    emoji: string,                       // 最多 8 个 Unicode 字符，缺省 ''
    truncated?: true,                    // 仅当本条 content 被截到 120 字
    warning?: 'invalid_time'             // 仅当时间被降级
  }],
  rawText: string,                       // 回传当前请求文本，不进入服务端日志
  truncated: boolean,                    // 总条数截断或任一条内容截断
  warnings: Array<'output_truncated'|'item_truncated'|'invalid_fields'|'invalid_time'>,
  cacheHit: boolean,
  promptVersion: string
}
```

- 条目最多 15 条；超过时保留前 15 条并令 `truncated=true`、`warnings` 含 `output_truncated`。
- 空白事项丢弃；单条超长截到 120 个 Unicode 字符并标记该条及顶层 `truncated=true`、`warnings` 含 `item_truncated`（不再误报为“只整理了前 15 项”）。
- 时间只接受 `[now - 30 天, now + 2 年]`；非法时 `time=null`、`timeDisplay=null`、`warning='invalid_time'`，并令全局 `warnings` 含 `invalid_fields`。
- 场景只接受 `出门 / 上班 / 购物` 或 `null`；也接受模型偶尔输出的 `goout / work / shop` 并规范为中文名。
- 非法图标降级为 `null`；非法场景/图标不丢弃该条，全局 `warnings` 含 `invalid_fields`。
- 模型输出允许顶层数组或 `{ items: [...] }`；最终响应统一输出为 `items` 数组。
- `rawText` 只返回给发起请求的客户端用于展示；服务端日志、usage、cache key 中不出现原文。

## `parseUserInput` 失败响应

```js
{
  success: false,
  code: string,
  error: string,        // 可直接展示的中文提示
  retryable: boolean,
  items: [],
  rawText?: string
}
```

鉴权失败沿用共享 `cloud-auth` 结构，不调用 LLM 和后续 handler。其余稳定错误码：

| code | 触发条件 | retryable | 用户提示 |
|---|---|---:|---|
| `INPUT_EMPTY` | 规范化后为空 | false | 请输入内容 |
| `INPUT_TOO_LONG` | 超过 1000 个 Unicode 字符 | false | 内容太长，请精简到 1000 字以内 |
| `AI_RATE_LIMITED` | 用户本分钟达到上限 | true | 操作有点频繁，请稍后再试 |
| `AI_DAILY_LIMIT` | 用户当日请求次数或字符数达到上限 | false | 今天的 AI 整理次数已用完，明天再来 |
| `AI_GLOBAL_BUSY` | 全站当日请求次数或字符数达到上限 | true | AI 整理暂时繁忙，请稍后再试 |
| `AI_IN_PROGRESS` | 相同用户、相同文本的并发锁等待超时 | true | AI 正在整理，请稍候再试 |
| `AI_UPSTREAM_TIMEOUT` | DeepSeek 1.9 秒请求上限或 2.4 秒函数安全预算到达 | true | AI 整理超时，请重试 |
| `AI_UPSTREAM_ERROR` | DeepSeek 非 2xx、网络失败或其他上游错误 | true | AI 整理失败，请重试 |
| `AI_RESPONSE_INVALID` | 非 JSON、缺少事项数组、模型内容为空 | true | AI 暂时没整理出来，请重试 |
| `AI_NOT_CONFIGURED` | 服务端缺少 API Key | false | AI 服务未配置，请联系管理员 |
| `AI_UNAVAILABLE` | 用量/缓存存储暂不可用 | true | AI 服务暂不可用，请稍后再试 |

- 任何失败都不自动重试；客户端保留本地原文，由用户主动重试。
- `rawText` 在通过鉴权后的响应中可回传；不写入日志或持久化集合（缓存只存解析结果）。

## 成本保护语义

- 普通用户：5 次/分钟、30 次 LLM/日、20,000 输入字符/日。
- 全站：1,000 次 LLM/日、300,000 输入字符/日；只统计非白名单用户。
- 每日按 UTC+8 自然日；分钟按 UTC+8 自然分钟。
- 通过鉴权且输入合法的请求先计分钟；输入空/超长不计分钟，也不调用 LLM。
- 缓存命中计分钟，不扣每日/全站；只缓存成功且至少 1 条的结果，TTL 5 分钟。
- 真正准备调用 LLM 时在事务中预留每日和全站额度；发出后无论成功、超时或上游失败都不返还，不自动重试。
- 相同用户、规范化文本、`promptVersion`、UTC+8 日期的 cache key 相同；缓存不跨用户。
- 缓存锁等待最多约 0.4 秒（每次 100ms）；成功命中则正常返回，仍忙返回 `AI_IN_PROGRESS`，把剩余时间留给真正的模型调用。
- 云函数硬上限 3 秒；函数内部以 2.4 秒为安全预算，DeepSeek 请求上限取 `min(1.9 秒, 剩余安全预算)`，至少留 600ms 给缓存直写、响应和平台回收。
- 白名单按 `uid`，必须存在、未撤销且未过期；跳过全部额度与熔断，但仍走缓存、仍写日志。

## `taskCrud` 第一层行为事件

所有事件均经现有 `withAuthenticatedUser`，`uid` 只来自可信上下文；所有文档不包含 `content`、`rawText`、AI 原始响应或编辑前后文本。

### 现有动作的日志语义

- `add`：`task_id`、`scene_id`、`source`（`manual` / `ai_suggest`）、`action='add'`、`context:{time,dayOfWeek}`、`created_at`、`uid`。
- `done` / `restore` / `delete`：`source` 必须取任务最初的 `created_by`，不得固定写成 `manual`。
- `edit`：保留任务最初 `source`，新增 `changed_fields`（仅字段名数组，例如 `['content']`、`['remind_at']`），不写字段值。
- 所有日志写入为 best-effort：失败只写通用日志，不让任务新增/完成/恢复/编辑/删除返回失败。

### `recordTaskSkip`

请求：

```js
{ action: 'recordTaskSkip', taskId: string }
```

- 仅允许当前 `uid` 拥有的任务；找不到或非本人返回 `{ success:false, error:'任务不存在或无权操作' }`。
- 不改变任务状态。
- 成功写入 `behavior_logs`：`task_id`、`scene_id`、`action:'skip'`、原任务 `source`、`context`、`created_at`、`uid`。
- 返回 `{ success:true }`。

### `recordAiReview`

请求：

```js
{
  action: 'recordAiReview',
  review: {
    reviewId: string,          // 客户端生成的 1–80 位不透明 ID
    source: 'text' | 'voice',
    sceneId: 'goout' | 'work' | 'shop' | null, // 当前场景上下文
    shown: number,             // AI 展示的条数，0–15
    accepted: number,          // 最终保留的 AI 条数，0–15
    rejected: number,          // 最终拒绝的 AI 条数，0–15
    edited: number,            // 保留但被用户编辑过的 AI 条数
    manualAdded: number,       // 用户在本页手动新增条数，0–30
    items: [{
      suggestionIndex: number, // 原始 AI 顺序，0–14
      outcome: 'accepted'|'accepted_edited'|'rejected',
      sceneId: 'goout'|'work'|'shop'|null, // 解析结果归一场景，仅分类
      iconName: string | null, // 合法图标名或 null，仅分类
      hasTime: boolean         // 原解析结果是否带时间
    }]
  }
}
```

- 约束：`shown === items.length`，`accepted + rejected === shown`，`edited === accepted_edited 数量`，`items` 最多 15 条，计数均为非负整数。
- 无效参数返回 `{ success:false, error:'行为记录参数无效' }`；不写日志。
- 文档 `_id` 为 HMAC/SHA-256(`uid + reviewId`) 的稳定值，重复提交同一 `reviewId` 幂等覆盖。
- 文档字段：`kind:'ai_review'`、`task_id:null`、`scene_id`、`action:'ai_review'`、`source:'ai_suggest'`、`counts`、`items`（仅上述分类字段）、`context`、`created_at`、`uid`。
- 返回 `{ success:true }`。

## 兼容与发布

- `parseUserInput` 成功响应只新增字段，保留 `success/items/rawText/error`；旧客户端无需升级即可运行。
- `taskCrud` 新 action 为 additive；旧客户端不调用时无影响。
- 新集合和规则必须先创建，再部署新版 `parseUserInput`，最后发布带输入上限提示/行为埋点的客户端。
- 新客户端遇到旧 `parseUserInput` 时仍按旧响应工作；不依赖 `code/cacheHit/warnings` 才能完成解析。
- 本 feature 不配置远程部署命令；F6 前需补真实 smoke 命令并取得用户明确部署授权。

