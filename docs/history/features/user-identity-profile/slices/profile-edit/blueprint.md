# profile-edit — 实施蓝图（最小直传版）

> 状态：代码与文档已按免费套餐方案收敛；本地自动门禁通过后由用户部署云函数并做真机验证
> 所属 feature：`user-identity-profile`

## 文件清单

| 路径 | 职责 |
|---|---|
| `shared/user-profile/rules.js` | 共享昵称规范化、长度/字符校验、完成时间判定 |
| `scripts/sync-user-profile-rules.js` | 同步共享规则到云函数与小程序副本并支持 `--check` |
| `cloudfunctions/userAccount/profile.js` | 头像 file ID 归属校验、资料事务、幂等与旧文件清理 |
| `cloudfunctions/userAccount/runtime.js` | 注册 `updateProfile`，注入 `deleteFile`，保留 `ensureUser` |
| `cloudfunctions/userAccount/config.json` | `openapi: []`，无任何云调用权限 |
| `cloudfunctions/userAccount/vendor/user-profile-rules.js` | 共享规则部署副本 |
| `miniprogram/utils/profile-edit.js` | 客户端直传、pending 复用、错误映射与清理 |
| `miniprogram/utils/user-profile-rules.js` | 共享规则客户端副本 |
| `miniprogram/components/profile-edit-sheet/*` | 官方昵称/头像选择与草稿弹窗 |
| `miniprogram/pages/settings/index.*` | 真实资料卡、打开弹窗、保存与刷新 |
| `scripts/check-user-profile.js` | 服务端规则、路径归属、事务、清理和鉴权测试 |
| `scripts/check-user-profile-ui.js` | 客户端编排、弹窗和页面集成测试 |
| `cloudbase/storage/README.md` | 免费 `PRIVATE` 直传路径与限制说明 |

已删除的旧实现：`cloudfunctions/userAccount/image.js`、`cloudfunctions/userAccount/moderation.js`。

## 接口

```js
createProfileUpdater({
  db,
  now,
  logger,
  deleteFile
})

update(context, {
  nickname?: string,
  avatarFileId?: string
})
  -> { success: true, user }
  | { success: false, code, error, retryable }
```

客户端：

```js
createProfileEditor({
  callFunction,
  uploadFile,
  deleteFile,
  generateUploadId
})

save({
  currentUser,
  nickname,
  avatarTempPath,
  pendingUpload
})
```

## 实现顺序

1. 共享昵称规则与两份同步副本。
2. `profile.js` 校验 `avatarFileId` 归属并在事务中更新资料。
3. `runtime.js` 注册 `updateProfile`，`config.json` 清空 OpenAPI 权限。
4. 客户端改为直传 `avatars/{uid}/...`，保存 `avatarFileId`。
5. 重写服务端与前端测试，移除旧审核/暂存/图片解析断言。
6. 删除无用的 `image.js`、`moderation.js`。
7. 重写需求、契约、设计、蓝图、验证与存储文档。

## 安全与边界

- 当前用户只由统一鉴权解析，event uid 被忽略。
- 只接受当前环境、当前 uid、avatars 目录、32 位 hex 文件名的 file ID。
- 仅接受 `PRIVATE` 本人读写语义；不开放公开头像。
- 不验证上传文件内容；用户只能把自己的头像设为本人 uid 路径下的文件。
- 旧文件删除仅在事务成功且旧路径属于当前 uid 时执行。
- 客户端失败不写成功态；云函数失败不回滚已保存旧资料。

## 门禁

```bash
node scripts/sync-user-profile-rules.js --check
node scripts/check-user-profile.js
node scripts/check-user-profile-ui.js
/Users/wj/.agents/skills/fullstack-workflow/harness/gates.sh --phase f5 --tail 60
```

再通过微信开发者工具编译当前小程序工程。

## 真机验证边界

本地测试不能替代真实微信能力。用户需在部署新版 `userAccount` 后验证：

- `chooseAvatar` 与 `type="nickname"` 交互；
- `wx.cloud.uploadFile` 直传、本人 `<image>` 展示；
- 保存、重启后保留、替换旧头像与失败重试；
- 云函数日志无语法/模块错误。

## 云函数权限清单

- **OpenAPI 权限：无。** `config.json` 为 `"openapi": []`，不需要 `security.msgSecCheck` 或其他权限。
- **云存储权限：无需修改。** 保持当前 `PRIVATE` 即可。
- **部署动作：** 在微信开发者工具右键 `cloudfunctions/userAccount` → “上传并部署：云端安装依赖”。
