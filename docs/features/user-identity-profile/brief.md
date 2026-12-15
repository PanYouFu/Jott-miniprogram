# user-identity-profile — 全栈需求简报（F1）

> 日期：2026-12-15 | 基线：`9dedafb` | 状态：F1 已确认（2026-12-15）
> 需求来源：[用户与资料 PRD](../../0-prd/Jott-user-identity-and-profile.md)、[实施计划](implementation-plan.md)、用户 2026-12-15 确认按 fullstack-workflow standard 档接管现有身份与鉴权基础。

## 用户结果与完整流程

### 主功能长期目标

Jott 跨微信小程序和后续 APP 使用永久稳定的内部 `uid` 识别同一个用户。用户不需要登录页或首次资料表单：小程序启动后可以异步预取资料，首页和输入链路继续使用默认资料，不等待账号接口。

完整主功能将继续提供昵称/头像、手机号绑定、账号冲突与合并、注销冷静期和数据清理。本 feature 使用同一套 fullstack 状态和 slices 统筹后续切片。

### 本次交付边界

本次只接管并审查、验证**切片 1：身份与鉴权基础**。用户已确认该切片按 `standard` 档纳入 fullstack-workflow；仓库中已有未提交实现，但已有代码不视为自动通过需求、契约、蓝图或门禁。

```text
小程序启动
  ↓
客户端异步调用 userAccount.ensureUser（不阻塞页面）
  ↓
云函数只读取平台可信上下文 APPID + OPENID + 可选 UNIONID
  ↓
查找确定性 user_identities 文档
  ├── 已存在 → 读取关联 users 文档，返回同一 uid / 公开资料
  └── 不存在 → 同一事务创建默认 users + wechat_mp 身份
  ↓
校验 identity.status 与 user.status
  ↓
返回可公开资料；鉴权失败返回稳定错误码
```

统一服务端鉴权边界为后续用户业务接口提供 `resolveUid()` 和 `withAuthenticatedUser(handler)`。现有 `taskCrud`、`remind`、`parseUserInput` 的业务查询不在本切片切换。

## 涉及的系统边界

- 小程序：`app.onLaunch` 触发非阻塞 `ensureUser` 预取，只保存公开资料到全局状态；不是鉴权前提。
- 云函数：新增 `userAccount`，当前只开放 `ensureUser` action。
- 共享服务端鉴权：无第三方依赖的身份规范化、确定性身份 ID、事务内幂等建用户、账号状态策略和公开字段裁剪。
- CloudBase 数据库：`users`、`user_identities`；同时准备 `auth_challenges`、`account_deletion_requests` 的客户端禁读写规则，后两者在对应切片启用。
- 存储：本切片不上传或删除头像。
- 外部授权：本切片不调用手机号、短信、OAuth、Apple 或订阅消息接口。

## 成功、失败、离线与重试状态

### 成功

- 首次有效微信上下文调用创建 1 个 `users` 和 1 个有效 `user_identities`，返回稳定 `uid`、昵称“Jott 用户”、空头像、`profile_completed_at: null`。
- 重复调用和并发调用最终只保留 1 个用户，并全部返回同一 `uid`。
- 不同 `APPID` 或 `OPENID` 不串号。
- 客户端并发预取共享一次在途请求；请求结束后允许后续重新预取。

### 可预期失败

- 缺少可信 `APPID` / `OPENID`：返回 `AUTH_UNAUTHENTICATED`，不创建用户、不调用业务 handler。
- 身份处于 `unbound` / `blocked` 等非 active 状态：返回 `AUTH_IDENTITY_INACTIVE`。
- 默认业务鉴权只允许 `active`；`pending_deletion` 返回 `AUTH_ACCOUNT_PENDING_DELETION`，`disabled` 返回 `AUTH_ACCOUNT_DISABLED`。
- `ensureUser` 显式允许 `active` 与 `pending_deletion` 读取公开资料，仍拒绝 `disabled` 和非 active 身份。
- 已有身份找不到关联用户、身份字段与确定性键不一致或数据库异常：返回通用 `AUTH_UNAVAILABLE`，不静默创建新用户，不泄漏底层错误或原始身份标识。

### 离线与重试

- `ensureUser` 启动预取失败、超时或函数尚未部署时，不产生未处理拒绝，不阻塞首页、语音或文字输入；页面保留默认展示。
- 后续重新启动或显式刷新可以再次预取。
- 事务冲突由数据库事务重试收敛到已提交的同一 `uid`；每个请求只解析一次身份。
- 本切片不实现业务写入的重试队列，也不承诺离线完成账号创建。

## 权限与数据归属

- `uid` 是唯一长期用户主键；`openid`、`union_id` 和后续手机号只属于登录身份或渠道映射。
- 客户端 event 中的 `uid`、`openid`、`appId` 等字段全部忽略；身份只来自 `cloud.getWXContext()`。
- `users`、`user_identities`、`auth_challenges`、`account_deletion_requests` 禁止小程序客户端直接读写，只能经云函数访问。
- `ensureUser` 只返回 `uid`、昵称、头像路径、账号状态和公开时间字段，不返回 openid、identity 文档或内部一致性信息。
- 普通日志不记录 openid、手机号、验证码、底层数据库正文或完整身份文档。
- 客户端不提供退出登录；小程序身份由微信平台上下文维护。

## 非目标与兼容边界

### 本次明确不做

- 不编辑昵称/头像，不实现“我的”资料卡交互。
- 不接入微信手机号、验证码、账号冲突、合并或注销流程。
- 不改动已验收的记待办、AI 解析、提醒设置、历史和页面交互。
- 不把 `taskCrud`、`remind`、`parseUserInput` 的 `_openid` 查询切换到 `uid`；该工作在切片 4 前置条件满足后实施。
- 不实现 APP、腾讯云短信、Apple 登录或真实用户历史迁移工具。
- 不部署云函数、不创建远程集合、不修改线上安全规则；这些需要 F6 单独授权。

### 兼容要求

- 启动预取必须容错：`userAccount` 尚未部署或网络失败时，现有页面行为不退化。
- 现有前端 feature 的 `.claude/workflow/*/progress.md`、manifest v1 的 `p4/p5` 门禁和 unit 命令保持兼容。
- 当前切片不改变现有业务数据所有者，也不产生 `_openid → uid` 的隐式迁移。
- 后续切片 4 上线前必须由用户选择旧开发/体验数据策略：受控回填、忽略/清空，或过渡期双写兼容；该决策不阻塞切片 1。

## 需用户确认的决策

### 本切片需要用户确认的范围

- 确认本 feature 的当前实现与验收范围仅为“身份与鉴权基础”。
- 确认不把现有业务函数切到 `uid` 作为本切片范围。
- 确认本切片在本地完成验证后仍不等于已部署；任何 CloudBase 集合、规则、函数或客户端发布另行授权。

### 延后到后续切片、当前不阻塞

- 切片 3：微信手机号最终文案、隐私说明与微信后台计费确认。
- 切片 4：开发/体验环境已有 `_openid` 任务采用受控回填、忽略/清空还是双写兼容。
- 切片 5：合并 UI 文案与冲突后的原账号验证交互细节。
- 切片 6：注销入口文案、到期清理通知方式与最终审计保留策略。
- APP 登录另行立项。

## 决策检查（Decision check）

### Confirmed / 已确认

- 产品口径以已确认的 [用户与资料 PRD](../../0-prd/Jott-user-identity-and-profile.md) 为准。
- 本次采用 `fullstack-workflow` 的 `standard` 档；同一 feature 管理客户端预取、服务端鉴权、数据与后续切片。
- 首次使用静默建用户；默认昵称“Jott 用户”、头像为空、资料不阻塞记录。
- 身份主键是永久稳定 `uid`；微信小程序隐式登录；客户端传入身份字段不可信。
- 账号冲突不自动合并；注销保留 7 天冷静期；小程序不提供应用内退出登录。
- 本次先接管并验证现有身份与鉴权基础；资料编辑之后继续，实际部署不在当前授权内。

### Agent-decidable / AI 可决定

- 共享鉴权包、云函数和测试的模块拆分与命名。
- 身份文档 ID 的确定性哈希算法、`uid` 随机格式和事务重试次数，只要满足并发唯一、不可预测和不泄漏原始 openid。
- 内部错误码名称与公开字段映射，只要错误可区分、可重试状态一致且不泄漏内部异常。
- 非 Git 项目的 workflow 状态兼容仅为工具能力，不改变本功能产品语义。
- 具体测试桩、故障注入方式和本地门禁命令组织；最终需在 F2/F3 审查并确认。

### User decision required (blocking) / 待用户决定（阻塞）

- 无。当前切片的范围、权限、失败语义和验收均可由已确认 PRD、实施计划及用户本轮确认推导。
- 切片 4 的旧数据兼容方案是后续切片的阻塞决策，不在本次 F1 触发 `brainstorming`。

结论：无阻塞产品决策，无需 `brainstorming`；可提交 F1 brief 供用户确认后进入 F2。
