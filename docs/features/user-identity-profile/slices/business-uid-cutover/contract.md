# business-uid-cutover — 前后端契约（F2 v1）

> 状态：F2 已确认（2026-12-16）
> 依赖：`identity-auth-foundation` 的 `uid`、统一鉴权、身份映射与失败响应

## 兼容目标

- 客户端可见的 `taskCrud` 与 `remind` action 名称、请求字段和成功响应保持现有形状。
- 不新增页面、不改变排序/分页/统计口径，不把 owner 字段返回给客户端。
- `taskCrud` 与 `remind` 交互式 action 只信任可信微信上下文解析出的 `uid`；event 中的 `uid`、`openid`、`_openid`、`owner_uid` 等字段全部忽略。
- 业务数据所有权只看 `uid`；微信 `openid` 只存在于 `user_identities`，发送订阅消息时由服务端读取。

## 统一鉴权边界

`taskCrud` 与 `remind` 的交互式入口都通过：

```js
withAuthenticatedUser({
  trustedContext: cloud.getWXContext(),
  allowedStatuses: ['active', 'pending_deletion'],
  handler
})
```

- 普通任务、历史、统计和提醒操作在 `active`、`pending_deletion` 下可用；`disabled`、身份 inactive、无上下文和账号不一致拒绝。
- 每个请求只解析一次身份；鉴权失败不进入 handler。
- 鉴权失败返回既有统一形状：

```js
{
  success: false,
  code: 'AUTH_UNAUTHENTICATED' | 'AUTH_IDENTITY_INACTIVE' |
        'AUTH_ACCOUNT_PENDING_DELETION' | 'AUTH_ACCOUNT_DISABLED' |
        'AUTH_ACCOUNT_UNAVAILABLE' | 'AUTH_UNAVAILABLE',
  error: string,
  retryable: boolean
}
```

- 非鉴权业务错误沿用现有 `{ success:false, error }`；不借本片重写错误码体系。

## `taskCrud` 契约

所有 action 的客户端入参不变，服务端查询、写入和删除统一增加 `uid` 归属：

| action | 现有用途 | 本片归属规则 |
|---|---|---|
| `batchAdd` | 批量新增任务并写 `behavior_logs` | 新 `tasks` 与 `behavior_logs` 写 `uid`，不依赖 `_openid` |
| `getByScene` | 获取场景进行中清单 | 只查当前 `uid` |
| `toggleTask` | 完成/恢复任务 | 更新条件必须包含 `_id + uid + 可操作状态` |
| `updateTask` | 编辑任务 | 更新条件必须包含 `_id + uid` |
| `deleteTask` | 删除任务 | 删除条件必须包含 `_id + uid`，行为日志写 `uid` |
| `closeList` | 关闭清单 | 清单查询与更新只针对当前 `uid` |
| `getRecentTasks` | 首页最近任务 | 只查当前 `uid` |
| `getAllTasks` | 全部待办 | 只查当前 `uid` |
| `getHistory` | 历史分页 | 只查当前 `uid`，返回字段裁剪不变 |
| `getProfileStats` | “我的”统计 | 只统计当前 `uid` |
| `getSceneStatus` | 首页场景状态 | 只查当前 `uid` |

`batchAdd` 中客户端提供的 `created_by` 等展示字段不改变所有权；任务/日志新增后的有效 owner 只来自服务端解析的 `uid`。

### 数据形状

- 新写入的 `tasks` 与 `behavior_logs`：
  ```js
  { uid: 'u...', /* 现有业务字段保持不变 */ }
  ```
- 迁移后的历史文档可暂时同时保留旧 `_openid`，但任何查询、统计、更新、删除和鉴权都不读取它。
- 返回给客户端的任务、历史、统计字段保持不变；历史裁剪继续不返回 owner。

## `remind` 契约

### 交互式 action

| action | 请求 | 成功响应 | 归属/发送规则 |
|---|---|---|---|
| `getSettings` | `{ action:'getSettings' }` | 与现有 `success + settings` 形状一致 | 只读取当前 `uid` 的提醒设置 |
| `saveSettings` | 现有 `enabled/times/prompted` 不变 | 与现有 `settings` 形状一致；不返回 `uid/openid` | 只写当前 `uid` 的设置 |
| `sendTest` | `{ action:'sendTest' }` | 现有结果形状不变 | 只查当前 `uid` 的任务；`touser` 使用当前鉴权身份的微信 subject |

交互式 `getWXContext()` 中的微信身份经统一鉴权已经解析为当前 `uid` 与其微信身份；`sendTest` 不额外信任客户端 openid。

### 定时提醒 `remindTick`

- 触发字段保持现状：`event.Type === 'Timer'` 或 `event.TriggerName === 'remindTick'`。
- 只遍历同时满足 `enabled: true`、具备合法 `uid` 的 `reminder_settings`；没有 `uid` 的旧格式文档忽略。
- 对每个 `uid` 从 `user_identities` 解析 active 的 `wechat_mp` 身份：
  - 唯一一个有效 subject → 作为本次 `touser`；
  - 缺失或存在多个无法判定的 subject → 不猜测、不发送，记录安全分类日志；
  - 该 openid 只用于微信订阅消息发送，不写回业务归属字段。
- 任务查询只按 `uid`；幂等日志 ID 使用 `{date, slot, uid}`，不再包含 openid。
- 响应摘要仍为现有 `{ success:true, users, sent, skipped, failed }` 形状；内部安全跳过不暴露 openid。

## 数据迁移契约

迁移是本地运维命令，不是客户端 action：

```text
默认：只读 dry-run
显式 --apply：执行幂等回填
```

### 映射来源

- 从 `user_identities` 读取 `provider === 'wechat_mp'`、`status === 'active'` 的身份，建立服务端内部 `subject(openid) → uid` 映射。
- 映射只用于迁移脚本；普通日志和输出不得打印 openid、完整文档或用户内容。
- 任意 owner 缺失、无法映射、同一文档已有冲突 `uid`、提醒配置重复/冲突时必须中止并返回非零退出码，不静默跳过或猜测。

### 迁移结果形状

```js
// tasks / behavior_logs / reminder_logs
{
  uid: 'u...',
  // 既有字段保留；旧 _openid 可暂时保留，代码不再使用
}

// reminder_settings 新文档
{
  _id: 'u...',
  uid: 'u...',
  enabled: Boolean,
  times: Array,
  timezone: 'Asia/Shanghai',
  prompted_at: Date | null,
  created_at: Date,
  updated_at: Date
  // 不依赖 _openid
}
```

- `reminder_settings` 的旧格式文档（`_id=openid`）迁移后必须禁用，避免旧格式与新 `uid` 文档同时 enabled。
- `reminder_logs` 迁移后增加 `uid`；旧 `_id` 可保留供历史读取，新的定时日志 ID 使用 uid。
- 迁移输出只包含每类文档的计数和状态（scanned / updated / skipped / conflicts），不输出身份值或任务内容。

### 幂等与重试

- 已有 `uid` 且与映射一致的文档跳过；已有 `uid` 不一致时中止。
- 新提醒设置文档已存在时，不覆盖运行期新值；确认其具备 `uid` 后仅完成旧文档禁用。
- 中途失败后重跑执行相同检查，不重复创建、不重复计数写入。

## 兼容窗口与发布顺序

- 本环境没有真实用户，不引入长期双写/双读兼容分支。
- 保留旧 `_openid` 字段和旧提醒设置文档作回滚证据，但服务端新代码只认 `uid`。
- 推荐发布顺序：
  1. 备份四类数据，执行 dry-run 并核对计数；
  2. 给 `tasks`、`behavior_logs`、`reminder_logs` 回填 `uid`；旧函数因 `_openid` 仍在可继续工作；
  3. 部署新版 `taskCrud` 与 `remind`；新 `remindTick` 忽略尚无 `uid` 的旧设置文档，提醒短暂暂停而非误发；
  4. 迁移 `reminder_settings` 到 `uid` 并禁用旧文档；新版定时提醒恢复；
  5. 核对数据、鉴权、隔离、统计与提醒发送；
  6. 旧 `_openid` 字段清理不在本片进行。

## 验收映射

- 两个微信身份的 `taskCrud` 数据完全隔离；伪造 event uid/openid 无效。
- 鉴权失败不执行 handler；`active/pending_deletion` 可用，`disabled` 不可用。
- 迁移 dry-run/apply 幂等；计数、内容和状态与迁移前一致；未映射或冲突会中止。
- 迁移后 66 条任务、244 条行为日志、1 条提醒设置、53 条提醒日志均可按现有 `uid` 访问。
- 定时提醒只从身份集合获取 openid，不把 openid 写入业务归属；同一 `{date, slot, uid}` 不重复发送。
- 客户端 action 和成功响应不变，现有错误提示仍可读取 `result.error`。
