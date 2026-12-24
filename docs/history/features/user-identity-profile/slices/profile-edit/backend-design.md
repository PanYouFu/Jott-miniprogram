# profile-edit — 后端设计（最小直传版）

## 数据模型

复用 `users` 既有字段，不新增集合、索引或字段：

```js
{
  _id: uid,
  nickname: 'Jott 用户',
  avatar_cloud_path: null,
  status: 'active',
  profile_completed_at: null,
  created_at: Date,
  updated_at: Date
}
```

- 只更新当前鉴权 `uid` 对应文档。
- `status` 不由资料编辑修改。
- 昵称、头像、首次完成时间、更新时间在同一事务提交。

## 云存储

目录：

```text
avatars/{uid}/{uploadId}.{jpg|png|webp}
```

- `uid`：服务端生成的 31 位 hex 前缀 `u...`。
- `uploadId`：客户端生成的 32 位小写十六进制文件名。
- 客户端直接上传，文件创建者即当前用户；云函数不下载、不转存。
- 当前 ACL 为 `PRIVATE`，只有创建者和管理员可读写，满足本人资料卡展示。
- 不创建 `avatar-staging`，不配置路径级自定义规则，不升级套餐。
- 如果未来需要其他用户查看头像，必须在单独切片重新确认公开读取方案。

## 头像归属校验

服务端用可信上下文中的 `uid` 和 `ENV` 校验 `avatarFileId`：

```text
^cloud://([^/]+)/avatars/(u[0-9a-f]{31})/([0-9a-f]{32})\.(jpg|png|webp)$
```

- 环境 host 必须等于 `ENV` 或以 `${ENV}.` 开头。
- 路径中的 uid 必须等于鉴权得到的当前 uid。
- 只接受 avatars 目录和 jpg/png/webp 扩展名。
- 外部 URL、暂存路径、他人 uid、其他环境、路径穿越均拒绝。
- 服务端不读取图片内容，不验证魔数、尺寸、MIME 或 5MB 限制；图片有效性和上传体验由微信 `chooseAvatar` 组件与客户端负责。

## 昵称规则

前后端共用 `shared/user-profile/rules.js`：

1. 必须是字符串。
2. `.trim()` 后做 Unicode NFC。
3. 按 `Array.from(value).length` 计 1–20 个字符。
4. 拒绝空字符串、C0/C1 控制字符、换行和 Unicode 行分隔符。

保存不做服务端内容审核，不调用任何 OpenAPI，不依赖环境权限或外部服务可用性。

## 更新事务

```text
鉴权解析当前 uid
  → 校验 nickname / avatarFileId 格式与归属
  → 读取当前 user，确认 active
  → runTransaction 重新读取最新 user
      → 重新确认 active
      → 写入变化的 nickname / avatar_cloud_path / profile_completed_at / updated_at
  → 返回事务后的公开 user
  → 事务外尽力删除合法旧头像
```

幂等与并发处理：

- 请求头像已等于当前头像时不改写头像。
- 事务内发现最新头像已等于请求值时不重复写。
- 外层读取发现本次请求已生效时仍进入事务读取最新值，返回当前资料而不回退并发更新。
- 同一次失败重试复用客户端已上传的 `avatarFileId`。
- 只有事务实际替换了头像且旧路径属于当前 uid 时才删除旧文件。
- 清理失败仅记录通用告警，不回滚资料。

## 错误与日志

- 失败响应只包含稳定 code、用户可读 error、retryable。
- 日志不记录昵称、openid、完整 file ID 或底层异常正文。
- 允许记录固定事件：`[user-profile] old avatar cleanup failed`、
  `[user-profile] profile transaction failed` 等，不附用户内容。

## 云函数配置

`cloudfunctions/userAccount/config.json`：

```json
{
  "permissions": {
    "openapi": []
  },
  "timeout": 8
}
```

无需新增或修改任何云函数权限。数据库管理与云存储管理能力由当前云函数运行环境默认提供。

## 验证矩阵

本地自动化已覆盖：

- 昵称规范化和完成时间。
- 头像路径归属校验与非法路径拒绝。
- 仅昵称、仅头像、同时更新。
- 相同请求与已生效请求的幂等返回。
- 数据库事务失败保留已上传文件供重试。
- 旧头像删除成功、删除失败、跨 uid 旧路径不删除。
- 冷静期、停用、未知状态拒绝。
- 运行时忽略伪造 uid，只更新可信用户。
- `config.json` 的 OpenAPI 权限为空。

真机/开发者工具仍需验证：

- `chooseAvatar` 真实临时路径与上传结果。
- `PRIVATE` 存储下本人 `<image>` 加载。
- 真实数据库更新、旧文件删除和重启后头像展示。
