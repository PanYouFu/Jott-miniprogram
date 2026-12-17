# settings-feedback-about — 后端设计

> 日期：2026-12-17 | 状态：F2 已确认

## 模块

- `shared/user-feedback/rules.js`：前后端共享的反馈规范化、字符校验和错误文案。
- `scripts/sync-user-feedback-rules.js`：同步到 `cloudfunctions/userAccount/vendor/user-feedback-rules.js` 和 `miniprogram/utils/user-feedback-rules.js`。
- `cloudfunctions/userAccount/feedback.js`：`createFeedbackSubmitter()`、幂等 ID、元数据清洗和错误映射。
- `cloudfunctions/userAccount/runtime.js`：新增 `submitFeedback` action，经共享 `withAuthenticatedUser()` 后调用 submitter。
- `cloudbase/database/rules/user_feedback.json`：客户端 `read:false / write:false`。

## 数据模型

集合：`user_feedback`，仅服务端访问。

```js
{
  _id: 'f...',             // uid + feedbackId 哈希，共 32 字符
  uid: 'u...',             // 可信用户主键
  content: '反馈正文',
  app_version: '1.0.0' | null,
  env_version: 'develop'|'trial'|'release' | null,
  platform: 'wechat_mp',
  status: 'new',
  created_at: Date,
  updated_at: Date
}
```

- 不存 openid；不记录反馈正文日志。
- `status` 固定 `new`，管理端后续人工处理，本期不做状态流转。
- 版本/环境元数据非法时降级为 `null`，不因可选元数据阻断反馈提交。

## 写入流程

1. `runtime.main()` 校验 action 经 `getTrustedContext()` + `withAuthenticatedUser()` 得到 `uid`。
2. `feedback.js` 校验 `feedbackId` 与 `content`；内容失败不发数据库请求。
3. 在 `db.runTransaction()` 中读取目标哈希文档：
   - 存在：直接返回成功，保持首次正文与时间不变（幂等）；
   - 不存在：`set` 新文档并提交。
4. 数据库异常只记录 `[user-feedback] submit failed` 通用日志，返回 `FEEDBACK_SUBMIT_FAILED`（retryable=true）。

## 权限与安全

- `submitFeedback` 只信任平台上下文；event 中 `uid/openid` 被忽略。
- `user_feedback` 客户端禁读写，防止读取所有用户反馈或伪造他人反馈。
- 长度、控制字符与 `feedbackId` 格式均在服务端重新校验。
- 共享规则同步检查纳入 `unit/contract`，避免前后端限制漂移。

## 部署与回滚

- F6 时需要：
  1. 创建 `user_feedback` 集合；
  2. 应用 `read:false / write:false` 规则并回读；
  3. 上传部署新版 `userAccount`；
  4. 真机提交 1 条并确认日志/数据库，之后发布客户端。
- 回滚 `userAccount` 或客户端不会破坏已有 `user_feedback` 文档；旧函数忽略新 action。
- 本期不创建额外索引：写入走确定性 `_id` 主键，读取不在客户端开放。

## 自动验证

- 共享规则：空/空白、1/150/151、换行保留、CRLF 规范化、控制字符拒绝、NFC。
- 服务端：鉴权失败不写库、伪造 uid 忽略、正常写入字段、重复 feedbackId 幂等且不覆盖、不同用户隔离、数据库失败映射。
- 客户端：反馈 ID 生成、失败保留原 ID、错误映射、成功清理、版本解析与回退。
- 静态接线：设置页两个入口、页面注册、`user_feedback` 规则禁读写、vendor 规则同步。

