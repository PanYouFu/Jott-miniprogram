# user-identity-profile — 后端数据与信任设计（F2）

> 范围：切片 1 身份与鉴权基础 | 状态：F2 已确认；F4 修正已关闭

## 数据模型与约束

### `users`

```js
{
  _id: uid,
  nickname: 'Jott 用户',
  avatar_cloud_path: null,
  status: 'active',                 // active | pending_deletion | disabled
  profile_completed_at: null,
  created_at: Date,
  updated_at: Date
}
```

- `_id` 即永久稳定 `uid`；由服务端随机生成，不接受客户端指定。
- 首次创建只写默认资料；昵称头像编辑属于切片 2。
- `status` 是访问策略输入；切片 6 才会通过受控状态机写 `pending_deletion`。

### `user_identities`

```js
{
  _id: deterministicIdentityId,
  uid,
  provider: 'wechat_mp',
  subject: openid,
  app_id: appId,
  union_id: unionId || null,
  phone_hash: null,
  phone_ciphertext: null,
  phone_masked: null,
  verified_at: null,
  status: 'active',                 // active | unbound | blocked
  created_at: Date
}
```

确定性 identity ID：

```text
digest = SHA-256(JSON.stringify([
  'jott:user_identity:v1',
  provider,
  appId,
  subject
]))
_id = 'i' + hex(digest)[0..30]
```

- 域分离前缀为协议版本；改变算法必须引入新版本和迁移，不得静默重算。
- 输出 31 位十六进制加前缀共 32 字符，不把原始 openid 暴露在 `_id`。
- `subject` 仍按 PRD 保存 openid，供身份审计/后续跨端关联；集合禁止客户端直接读取。
- `uid` 使用 16 字节随机数，截为 31 位十六进制加 `u` 前缀，共 32 字符。
- `union_id` 在本切片只记录，不参与主键、冲突合并或账号选择。
- 手机号字段本切片保持 `null`；切片 3 才定义 HMAC/加密密钥与写入规则。

### 其它账号集合

- `auth_challenges`、`account_deletion_requests` 本切片只准备客户端禁读写规则，不创建业务记录。
- 四个账号集合的客户端 `read/write` 均为 `false`，云函数使用管理权限访问。

### 索引

- `users._id`、`user_identities._id` 是主键；本切片身份查询只走主键。
- 部署时为 `user_identities.uid` 建普通升序索引，供后续按用户枚举身份。
- 手机号唯一索引/稀疏约束在切片 3 确认 CloudBase 能力后再配置，不以普通字段权限代替唯一性控制。

## 鉴权与隐私

### 可信边界

1. 云函数调用 `cloud.getWXContext()`。
2. 只读取 `APPID`、`OPENID`、可选 `UNIONID`；任一必填值缺失即拒绝。
3. 用规范化后的 provider/appId/openid 定位或创建 identity。
4. `resolveUid()` 每个请求调用一次，handler 只接收 `{ uid, user, identity }`。
5. event 中所有身份与资料字段不进入解析逻辑。

### 账号状态策略

- identity 状态必须严格等于 `active`。
- 默认业务鉴权仅允许 `active`。
- `ensureUser` 明确允许 `active | pending_deletion` 读取公开资料。
- `disabled` 以及未知 user 状态是硬拒绝，不允许调用方通过 `allowedStatuses` 放开。
- `allowedStatuses` 只用于在 `active` 与允许的 `pending_deletion` 之间选择；任何非白名单值拒绝。

### 公开输出与日志

- handler 与响应只返回公开 user DTO，不返回 identity。
- 失败日志只记录固定事件，例如 `[cloud-auth] identity resolution failed`，不记录原始异常正文。
- 任何日志都不得包含 openid、unionId、手机号、验证码、完整 event 或底层数据库文档。
- `AUTH_UNAVAILABLE` 对客户端保持通用消息，避免暴露集合缺失、字段不一致或数据库细节。

## 事务、并发、幂等与重试

### 首次创建

在 `db.runTransaction(callback, 5)` 中：

1. `candidateUid` 在事务外生成一次，避免同一请求重试时变化。
2. 读取确定性 identity 文档。
3. 不存在时，创建 `users/<candidateUid>` 与 `user_identities/<identityId>`。
4. 两者在同一事务提交；失败则都回滚。

### 已存在

1. 验证持久化 `provider/app_id/subject` 与本次计算 identity 一致。
2. 用 identity 的 `uid` 读取 user。
3. user 不存在、身份不一致或缺少 `uid` 均返回 `AUTH_UNAVAILABLE`，不创建替代用户。

### 并发

- 并发首次请求竞争同一个确定性 identity `_id`；数据库事务冲突后由 SDK 重试。
- 获胜事务提交后，后续重试读到同一 identity 与 user，返回同一 `uid`。
- 重试次数 5 是本切片实现参数，不改变对外幂等保证。
- `resolveUid()` 单请求只调用一次；handler 不再次解析身份。

## 迁移、备份与回滚

- 本切片是增量集合与新增云函数，不改现有任务、提醒、行为日志或配置。
- 不执行 `_openid → uid` 历史迁移；切片 4 前必须由用户选择旧开发/体验数据策略。
- 部署前先创建集合和规则，再部署云函数，最后发布客户端；详细顺序进入 F3 blueprint。
- 代码回滚可移除新函数或停止客户端预取；已经创建的用户/身份记录不是本地缓存，需按 CloudBase 备份/人工策略处理，不能假称自动回滚。
- 不执行破坏性回滚、批量删除或生产数据修改。

## 外部依赖、配额与可观测性

- 运行时只依赖 Node 内置 `crypto` 和 `wx-server-sdk`；`userAccount/package.json` 固定 `4.0.2`。
- 云函数独立打包，不读取父目录源码；`shared/cloud-auth` 由 `scripts/sync-cloud-auth.js` 同步到 `vendor/cloud-auth`。
- 本切片不调用任何微信 OpenAPI、LLM 或第三方网络服务，不产生额外外部计费。
- 每请求一次数据库事务；新用户请求在一次事务中写两个文档，已有用户只读两个文档。
- 当前可观测性仅保留不含身份信息的通用失败日志。后续需要指标时只记录错误码、耗时和创建结果，不记录原始身份值。

## 威胁与失败模式

| 风险 | 控制 |
|---|---|
| 客户端伪造 uid/openid | 完全忽略 event，只读 `getWXContext()` |
| 重复或并发首登产生多个用户 | 确定性 identity ID + 单事务 + 冲突重试 |
| 有身份无用户导致半初始化 | 视为不一致并拒绝；不静默补建 |
| 状态被构造参数放宽 | disabled/未知状态硬拒绝；更新测试覆盖 |
| 数据库异常泄漏细节 | 统一 `AUTH_UNAVAILABLE` + 固定日志 |
| 响应泄漏身份/PII | 公开 DTO 白名单；测试断言响应不含 openid/identity |
| 部署副本漂移 | `sync-cloud-auth.js --check` 纳入 unit 门禁 |
| 客户端预取导致启动失败 | Promise 吞掉失败、单飞、不等待；无阻断 UI |

## 验证矩阵

### 自动检查

- 可信上下文缺失、身份哈希确定性、不同 app/openid 隔离。
- 首次创建默认字段；串行/并发重复只创建一个用户与身份。
- 已有身份字段不匹配或缺少 user 时拒绝。
- 默认鉴权 active；pending 拒绝；disabled/未知状态不可被 allowedStatuses 放开。
- 鉴权失败 handler 不执行；响应/错误不含原始身份和底层异常。
- 客户端单飞、重复请求重置、传输失败不产生未处理拒绝。
- 四个账号规则文件均为客户端禁读写。

### 环境证据

- 单测中的 FakeDb 只能证明协议和并发逻辑，不能证明真实 CloudBase 事务行为。
- F5 若未获部署授权，必须明确记录“真实集合/规则/函数调用未验证”，状态最多为本地 `verified` 并标注环境限制；不得写成已上线或已做真实并发验证。

## F4 修正关闭记录

1. `createAuthenticator` 先对 `disabled`/未知状态硬拒绝，`allowedStatuses` 只可在 `active | pending_deletion` 中收紧；显式传入 `disabled/unknown` 不再放行。
2. `userAccount` 的两个 `INVALID_ACTION` 响应均补齐 `retryable:false`。
3. 已补 identity 非 active 状态、disabled/unknown 不可覆盖、客户端 `retryable:false` 传播及启动降级的测试。
4. `vendor/cloud-auth` 已从共享源码重新同步并通过 `--check`；F4 gate typecheck/unit 全绿。
