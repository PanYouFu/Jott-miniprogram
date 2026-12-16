# profile-edit — 前后端契约（v2 最小直传版）

> 状态：取代此前付费规则/内容审核版本；当前实现以本文件为准
> 依赖：`identity-auth-foundation` 的统一鉴权、公开 User DTO 与失败结构

## actions

| action | 用途 | 允许状态 |
|---|---|---|
| `ensureUser` | 启动/页面刷新获取当前公开资料 | `active`、`pending_deletion` |
| `updateProfile` | 保存当前用户的昵称和/或头像 | 仅 `active` |

## 头像上传协议

```text
1. 客户端生成 32 位小写十六进制 uploadId
2. 客户端直接用 wx.cloud.uploadFile 上传
   cloudPath = avatars/{currentUser.uid}/{uploadId}.{jpg|png|webp}
3. 上传成功后调用 userAccount.updateProfile
   {
     action: 'updateProfile',
     nickname?: string,
     avatarFileId?: string
   }
```

约束：

- `uid` 来自 `ensureUser` 返回的当前用户；云函数不信任客户端传入的 uid，而是按自身鉴权结果校验 file ID 路径。
- 文件 ID 形态：
  `cloud://<env-host>/avatars/{uid}/{uploadId}.{jpg|png|webp}`。
- `<env-host>` 必须匹配云函数可信上下文中的当前环境 ID（允许 `<envId>` 或 `<envId>.<bucket>`）。
- 扩展名由客户端从临时文件路径归一化：jpeg/jpg → jpg；png/webp 保留；其他默认 jpg。
- 客户端复用同一次已上传文件的 `avatarFileId` 进行保存重试；重新选图才生成新文件。
- 不经过暂存目录，不由云函数下载或转存头像。

## 数据形状

### PublicUser

```js
{
  uid: 'u...',
  nickname: 'Jott 用户',
  avatarCloudPath: null, // 或 cloud://<env-host>/avatars/<uid>/<uploadId>.<ext>
  status: 'active',
  profileCompletedAt: null,
  createdAt: Date,
  updatedAt: Date
}
```

### `updateProfile` 请求

```js
{
  action: 'updateProfile',
  nickname?: string,
  avatarFileId?: string
}
```

- 至少提供 `nickname` 或 `avatarFileId` 之一。
- `nickname` 必须是字符串；服务端 trim + NFC，按 Unicode code point 计 1–20，拒绝换行和控制字符。
- `avatarFileId` 必须是符合当前 `uid`、当前环境的 cloud file ID。
- event 中的 `uid`、`avatarCloudPath`、`profileCompletedAt`、`status` 全部忽略。

### `updateProfile` 成功响应

```js
{ success: true, user: PublicUser }
```

- 无实际变化时返回当前用户，不重写 `updatedAt/profileCompletedAt`。
- 相同 `avatarFileId` 的重复提交幂等，返回当前最新用户。

## 错误码

所有失败继续使用 `{ success:false, code, error, retryable }`。

| code | 触发条件 | retryable | 客户端行为 |
|---|---|---:|---|
| `INVALID_PROFILE_INPUT` | 缺少修改字段或参数类型不合法 | false | 保留弹窗，提示资料参数无效 |
| `NICKNAME_INVALID` | trim/NFC 后为空、超过 20 个字符、含换行或控制字符 | false | 输入框下方显示提示，保留草稿 |
| `AVATAR_UPLOAD_INVALID` | file ID 非 cloud://、非当前环境、非当前 uid、非 avatars 目录或文件名非法 | false | 删除此次已上传文件，清空头像预览，保留昵称草稿 |
| `AVATAR_UPLOAD_FAILED` | 客户端 `wx.cloud.uploadFile` 失败 | true | 保留昵称草稿，允许再次点击保存重新上传 |
| `PROFILE_UPDATE_FAILED` | 云函数调用或数据库事务临时失败 | true | 保留昵称与头像预览，复用同一 `avatarFileId` 重试 |
| 既有 `AUTH_*` | 未认证、冷静期、停用、身份不可用等 | 按既有契约 | 不修改资料，显示既有语义 |

## 保存与事务语义

1. 云函数通过 `withAuthenticatedUser` 解析当前可信 `uid`。
2. 校验昵称（如有）和 `avatarFileId` 归属（如有）。
3. 读取当前用户并校验 `active`。
4. 在 `users/<uid>` 单文档事务中重新读取最新资料，写入实际变化的：
   `nickname`、`avatar_cloud_path`、`profile_completed_at`、`updated_at`。
5. 事务成功后，如旧头像仍属于当前 uid 的合法路径，云函数管理端调用 `deleteFile` 尽力删除。
6. 清理失败不回滚已保存资料，也不让接口失败。

首次完成时间：

```text
已有 profile_completed_at → 保持
否则：头像非空 或 昵称 != "Jott 用户" → 写入本次服务端时间
否则 → null
```

## 重试与幂等

- 上传成功但 `updateProfile` 传输/事务失败：客户端保留 `pendingUpload.avatarFileId`，重试不重复上传。
- 云函数重试已提交成功：同一头像返回成功且不重复删除当前文件。
- 关闭弹窗或页面卸载：客户端尽力删除尚未保存成功的本次上传文件。
- 替换头像成功：只删除事务中读到且属于当前 uid 的旧头像；并发更新不删除新头像。
- 伪造他人 uid、其他环境、外部 URL、暂存路径或非 avatars 路径：`AVATAR_UPLOAD_INVALID`。

## 存储与权限

- 免费套餐 `PRIVATE` 保持不变：仅文件创建者和管理员可读写。
- 当前头像仅本人“我的”页展示，客户端使用本人上传得到的 cloud file ID 加载。
- 云函数 `config.json` 的 `permissions.openapi` 必须为空数组。
- 不配置自定义存储规则，不要求升级套餐。

## 发布顺序

1. 同步共享规则副本。
2. 在微信开发者工具上传并部署 `userAccount`（云端安装依赖）。
3. 编译小程序，用真实微信身份验证昵称、头像上传、替换、重试和重启后展示。
4. 不需要额外云调用权限申请或云存储规则修改。
