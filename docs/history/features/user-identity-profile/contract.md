# user-identity-profile — 前后端契约（F2）

> 版本：v1（切片 1 身份与鉴权基础） | 状态：F2 已确认；F4 契约偏差已收敛
> 适用范围：`userAccount.ensureUser` 与共享服务端鉴权返回值。后续切片在同一 `userAccount` 上增加 action，不改变本片既有字段。

## 版本与接口/事件清单

### 云函数 action

| 名称 | 调用方 | 状态 |
|---|---|---|
| `userAccount.ensureUser` | 小程序启动预取；后续账号页面可复用 | 本切片实现 |

请求：

```js
{
  action: 'ensureUser'
}
```

客户端只能发送 `action`。即使请求中包含 `uid`、`openid`、`appId`、`subject`、`status` 等字段，服务端也必须忽略。

### 客户端事件/方法

```js
ensureUser() -> Promise<EnsureUserResult>
```

- 同一时刻多次调用共享同一个 in-flight Promise。
- 请求结束后释放 in-flight 状态，后续调用可重新请求。
- 该方法只用于预取，不是业务写入的鉴权前提。

## 数据形状、ID 与时区

### 成功响应

```js
{
  success: true,
  user: {
    uid: 'u...',                       // 不透明稳定 ID，客户端不得解析
    nickname: 'Jott 用户',              // 当前已保存昵称
    avatarCloudPath: null,             // 云存储路径；空头像为 null
    status: 'active',                  // active | pending_deletion | disabled
    profileCompletedAt: null,          // 首次完成头像或昵称的 UTC 时间
    createdAt: Date,                    // 服务端生成
    updatedAt: Date                     // 服务端生成
  }
}
```

- `uid` 是 32 字符不透明 ID，以 `u` 开头；不可变，不作为客户端可信输入。
- `createdAt / updatedAt / profileCompletedAt` 是由服务端生成的 UTC 瞬间。云函数传输层可序列化为平台支持的日期或 ISO-8601 字符串；客户端不得把它们当成本地墙上时间，也不得以客户端时钟生成后回写。
- `nickname` 为空时当前 DTO 回退展示“Jott 用户”；持久化服务端仍应保存规范值。
- `avatarCloudPath` 缺失或为空时统一返回 `null`。
- 成功响应不得包含 `openid`、`unionId`、`appId`、`subject`、`phoneHash`、`phoneCiphertext` 或完整 identity 文档。

### 失败响应

统一结构：

```js
{
  success: false,
  code: 'AUTH_UNAVAILABLE',
  error: '账号服务暂不可用，请稍后重试',
  retryable: true
}
```

本切片所有失败响应都必须带 `success:false`、`code`、`error`、`retryable`。

## 身份、所有权与可信字段

### 可信输入

服务端只信任 `cloud.getWXContext()` 提供的：

- `APPID`：非空字符串，用于限定微信应用渠道。
- `OPENID`：非空字符串，作为 `wechat_mp` 身份 `subject`。
- `UNIONID`：可选；只存作跨端关联信号，不用于自动合并或选择 `uid`。

### 客户端不可信输入

以下值全部忽略，不能决定当前用户、账号状态或资料归属：

- `event.uid / event.openid / event.appId / event.subject / event.status`
- 本地存储中的 `currentUser.uid`
- 任何前端隐藏或禁用状态

### 组织规则

- 云函数根据 `provider + app_id + subject` 生成确定性 identity `_id`。
- 业务所有者和鉴权上下文只使用服务端找到或创建的 `uid`。
- 本切片不把 `uid` 写入现有任务、提醒或行为日志；业务迁移属于切片 4。

## 错误码与前端状态映射

| code | 触发条件 | retryable | 服务端副作用 | 客户端默认行为 |
|---|---|---:|---|---|
| `AUTH_UNAUTHENTICATED` | 缺少可信 `APPID` / `OPENID` | false | 不创建、不调用 handler | 保留默认展示；不弹阻断框 |
| `AUTH_IDENTITY_INACTIVE` | 身份状态不是 `active` | false | 不调用 handler | 保留默认展示；后续账号页可展示不可用状态 |
| `AUTH_ACCOUNT_PENDING_DELETION` | 普通业务鉴权遇到注销冷静期账号 | false | 不调用 handler | 当前启动预取不会返回此错误；后续账号/业务页显示冷静期提示 |
| `AUTH_ACCOUNT_DISABLED` | 用户为 `disabled`、未知账号状态或被篡改状态 | false | 不调用 handler | 保留默认展示；不授予业务能力 |
| `AUTH_ACCOUNT_UNAVAILABLE` | 身份、用户处于其它不可用状态 | false | 不调用 handler | 保留默认展示；后续页面显示通用不可用 |
| `AUTH_UNAVAILABLE` | 身份与用户不一致、数据库/依赖异常 | true | 不签发可信上下文 | 静默失败；允许下次启动或显式调用重试 |
| `INVALID_ACTION` | 缺少 action 或 action 未知 | false | 不执行任何账号操作 | 调用方视为开发/契约错误，不自动重试 |

### 状态策略

- 身份必须为 `active`。
- 默认业务鉴权只允许 `active`。
- `ensureUser` 允许 `active` 与 `pending_deletion` 读取公开资料。
- `disabled` 和未知账号状态必须无条件拒绝；调用方不能通过 `allowedStatuses` 覆盖这一规则。

### 客户端状态

```text
初始
  └─ App 初始化完成 → 启动一次 ensureUser（UI 继续渲染，不等待）
       ├─ success:true → globalData.currentUser = user
       └─ success:false / transport error → currentUser 保持 null，按默认状态继续
```

- 不新增可见 loading 页面。
- 不新增 toast、弹窗或网络失败阻断。
- 普通页面不依赖 `userReady` 才能输入或记录待办。

## 超时、重试、幂等与部分成功

### 服务端

- `resolveUid` 每个请求调用一次并向 handler 复用结果。
- 身份不存在时，`users` 与 `user_identities` 在同一事务中创建；不会暴露“只建了一边”的部分成功。
- 重复/并发请求竞争同一个确定性 identity `_id`。事务冲突最多重试 5 次；成功后所有调用返回同一 `uid`。
- 已有 identity 找不到 user，或持久化字段与生成 identity 不匹配时，返回 `AUTH_UNAVAILABLE`；不得静默补建另一个用户。
- 鉴权失败时业务 handler 不执行。

### 客户端

- 并发 `ensureUser()` 共享一次调用；不发送身份字段。
- 网络/函数缺失/平台错误统一映射为 `AUTH_UNAVAILABLE`、`retryable:true`，不抛出未处理拒绝。
- 本切片不做定时自动重试；下一次显式调用或下次启动可重新请求。
- 客户端不得因为预取成功就跳过后续业务云函数的服务端鉴权。

### 部分成功

- 服务端建用户无部分成功：用户与身份同事务提交或都回滚。
- 客户端预取失败不会改变本地资料以外的任何业务数据；`globalData.currentUser` 保持 `null`。

## 兼容窗口与功能开关

- `userAccount.ensureUser` 是新增能力，不改变现有 `taskCrud / remind / parseUserInput` 的请求或响应。
- 部署顺序：先部署云函数并确认集合/规则，再发布带启动预取的小程序。函数未部署时，新客户端仍正常使用现有功能。
- 旧客户端不调用 `ensureUser` 也可继续工作；不会因此自动创建 `users` 记录，直到调用新接口或进入后续 uid 鉴权切片。
- 本切片无需远程功能开关；客户端发布即可回退。已创建的用户记录属于兼容数据，不随客户端回滚删除。
- 后续 `updateProfile`、手机号、合并、注销 action 必须保持本片成功/失败外层结构和既有 `user` 字段兼容。

## 契约验证

- 纯函数、事务桩和客户端单飞由 `scripts/check-user-auth.js` 验证。
- `scripts/sync-cloud-auth.js --check` 保证云函数部署副本与共享源码一致。
- 真实 CloudBase 事务/集合/函数验证必须在部署得到授权后单独记录，不能用 fake DB 单测替代。
- 人工错误状态映射在 F4/F5 复查：停用账号不能通过任何 `allowedStatuses` 参数放行。

## F4 契约偏差关闭记录

2026-12-15 F4 已按失败测试先行关闭：

1. 两个 `INVALID_ACTION` 分支均返回 `retryable:false`，测试断言完整响应结构。
2. `withAuthenticatedUser` 先拒绝 `disabled` 与未知状态，再在安全状态集合内评估 `allowedStatuses`；显式传入 `disabled/unknown` 仍不能放开。
3. 新增非 active identity 拒绝、客户端保留 `retryable:false`、启动成功写入与失败静默降级断言。
4. `f4` gate 的 typecheck/unit 均已通过，结果记录在 `.claude/workflow/user-identity-profile/evidence.jsonl`。
