# settings-feedback-about — 需求简报

> 日期：2026-12-17 | 状态：F1 已确认 | profile：fullstack / standard

## 目标

1. 设置页「关于随记」改为「关于 Jott」，进入独立页面展示当前版本信息与内容简介。
2. 设置页「反馈建议」进入独立页面，多行输入最多 150 个 Unicode 字符并提交到 CloudBase。

## 用户流程

### 关于 Jott

- 设置页点击「关于 Jott」→ 打开关于页。
- 展示产品名 `Jott（记一下）`、当前版本、品牌 Logo（`miniprogram/images/jott_logo.png`）和简介；不在页面展示开发版/体验版/正式版标识。
- 版本优先读取 `wx.getAccountInfoSync().miniProgram.version`；开发/体验环境取不到版本号时回退 `1.0.0`。
- 简介固定为：

> Jott 是一个极简的 AI 场景清单助手，也是随手可用的“记忆外挂”。把想记住的事说出来或写下来，AI 会帮你整理成待办、识别时间和场景，在合适的时候轻轻提醒。我们不把待办做成负担，只希望让“记一下”更简单，让你少记挂、多生活。

### 反馈建议

- 设置页点击「反馈建议」→ 打开反馈页。
- 多行输入框，最多 150 个 Unicode 字符，实时显示 `已输入/150`。
- 空内容不能提交；提交中禁用提交按钮；成功后 toast「反馈已收到，感谢你」并返回设置页。
- 失败时保留草稿和原 `feedbackId`，用户可手动重试；客户端不自动重试。
- 服务端通过 `userAccount.submitFeedback` 写入 `user_feedback` 集合，只信任平台上下文解析的 `uid`。

## 系统行为

- 反馈内容允许换行和普通标点；统一换行为 `\n`，去首尾空白并做 NFC 规范化；拒绝除换行/制表符外的控制字符，长度按 Unicode 码点计算 1–150。
- `feedbackId` 为 32 位小写十六进制；服务端用 `uid + feedbackId` 哈希生成 32 字符内部文档 ID，重复提交同一 ID 幂等返回成功，不覆盖原内容。
- 保存字段：`uid`、`content`、`app_version`、`env_version`、`platform`、`status:'new'`、`created_at`、`updated_at`。
- `user_feedback` 客户端 `read:false / write:false`，仅云函数可写；不新增客户端读取反馈的后台页面。
- 复用 `userAccount` 云函数、共享鉴权和 `runTransaction` 幂等模式，不新建云函数或依赖。

## 错误与兼容

- 反馈错误码：`FEEDBACK_EMPTY`、`FEEDBACK_TOO_LONG`、`FEEDBACK_INVALID`、`FEEDBACK_INPUT_INVALID`、`FEEDBACK_SUBMIT_FAILED`。
- 鉴权失败沿用统一 `cloud-auth` 结构；服务端不记录反馈正文到日志。
- 新增页面与 `submitFeedback` action 均为 additive；旧客户端不调用时无影响。
- 不修改现有提醒、历史、资料、任务、AI 解析和账号行为。

## 非目标

- 不做管理员查看反馈的控制台页面、回复、状态流转、未读数或通知。
- 不做图片/截图附件、联系方式、匿名提交、反馈列表或客服会话。
- 不做限频、内容审核、广告或付费能力；仅做长度/字符与鉴权边界。
- 不实现场景管理、常用模板或其他设置占位入口。

## 验收标准

- 设置页显示「关于 Jott」与真实版本号；点击进入关于页，简介和版本信息正确，可返回。
- 设置页「反馈建议」进入独立页面；`0/150` 实时更新，150 字可提交，151 字被拦截。
- 空串/纯空白被客户端和服务端拒绝；换行被保留；控制字符被拒绝。
- 正常提交后 `user_feedback` 新增 1 条记录，正文规范化，包含可信 `uid`、版本、环境和状态 `new`。
- 相同 `feedbackId` 重试只保留 1 条记录且不覆盖原正文；不同用户相同 `feedbackId` 不冲突。
- 网络或数据库失败保留草稿可重试；客户端失败提示正确，无未处理 Promise rejection。
- 日志不包含反馈正文；现有 userAccount/资料/鉴权回归通过。
- `typecheck + unit + contract` 全部通过；真实云集合与真机验证在部署后完成。

## Context check

- **Sources inspected**：`miniprogram/pages/settings/index.{js,wxml,wxss}`、`miniprogram/pages/history/*`、`miniprogram/app.json`、`cloudfunctions/userAccount/{runtime,profile}.js`、`shared/user-profile/rules.js`、`scripts/sync-user-profile-rules.js`、`scripts/check-user-profile.js`、`cloudbase/database/README.md`、`.claude/workflow/manifest.json`。
- **Reuse candidates**：历史页自定义导航样式、设置页 row 样式、`userAccount` 鉴权与事务、既有 vendor 同步模式和数据库规则格式。
- **Current hard constraints**：云函数无第三方新增依赖；云函数独立打包，共享规则需同步 vendor；个人版云函数 3 秒上限；`user_feedback` 只能服务端访问；不部署。
- **Conflicting or stale documents**：设置页当前把「反馈建议」「关于随记」绑定到 `onComingSoon`；数据索引/设计文档仍写「关于随记 v1.0」，实现时统一改为「关于 Jott」和动态版本号。
- **Unresolved facts**：`user_feedback` 集合尚未创建，需 F6 部署时创建并应用规则；不影响本地实现和测试。

## Decision check

### Confirmed

- 反馈采用用户确认的方案 A：由 `userAccount.submitFeedback` 写入 CloudBase `user_feedback`。
- 关于页标题为「关于 Jott」，简介使用本简报版本。
- 反馈输入最多 150 字，允许换行。

### Agent-decidable

- `feedbackId` 生成、内部文档 ID 哈希、页面样式、字段命名、错误文案和测试桩。

### User decision required (blocking)

- 无。结论：不触发 brainstorming，直接进入 F2/F3。

