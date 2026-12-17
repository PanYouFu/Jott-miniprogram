# profile-edit — 前端交互与数据流（最小直传版）

## 入口与视觉

入口仍是“我的”页顶部资料卡，点击后打开底部“编辑资料”弹窗。沿用现有暖色 token、圆角、无重阴影和 `reminder-sheet` 的布局节奏，不新增页面或视觉系统。

```text
“我的”页
  └── 资料卡（头像 / 昵称 / 统计）→ 点击
        └── 编辑资料弹窗
              ├── button open-type="chooseAvatar"
              ├── input type="nickname"
              └── 保存 / 关闭
```

## 微信官方组件

- 头像：
  ```html
  <button open-type="chooseAvatar" bindchooseavatar="onChooseAvatar">
  ```
  微信不会静默返回真实头像，必须由用户主动选择。
- 昵称：
  ```html
  <input type="nickname" />
  ```
  用户可手动输入，也可使用微信昵称候选；无法静默读取真实昵称。

## 组件状态

`profile-edit-sheet` 只管理本地草稿：

```js
properties: {
  visible: Boolean,
  user: Object,
  saving: Boolean,
  errorMessage: String,
  avatarResetToken: Number
}

events: {
  close: {},
  clearerror: {},
  invalid: { code },
  save: { nickname: String, avatarTempPath: String }
}
```

- 打开时用当前 user 初始化昵称和已保存头像。
- 选择头像后本地显示临时路径预览。
- 保存时先做与后端一致的昵称校验；无改动不发请求。
- 保存中禁用关闭、选头像、编辑和重复保存。
- 服务端判定头像路径无效时，通过 `avatarResetToken` 清空临时预览但保留昵称草稿。
- 头像组件本身返回的图片加载失败时，可由用户重新选择。

## 保存编排

`miniprogram/utils/profile-edit.js` 负责上传和云函数调用：

```text
选择头像且尚无 pending
  → 生成 32 位 hex uploadId
  → 根据临时路径确定扩展名（jpeg/jpg→jpg，png/webp 保留，其他→jpg）
  → wx.cloud.uploadFile({
       cloudPath: `avatars/${uid}/${uploadId}.${ext}`,
       filePath: avatarTempPath
     })
  → 保存 pendingUpload = { uid, uploadId, avatarFileId, tempFilePath }

调用 userAccount.updateProfile
  → 仅传实际变更的 nickname 和 avatarFileId
```

重试与清理：

- 上传失败：返回 `AVATAR_UPLOAD_FAILED`，保留昵称草稿和头像预览，再次保存会重新上传。
- 上传成功但云函数失败：返回 `pendingUpload`，重试复用同一 `avatarFileId`，不重复上传。
- 服务端返回 `AVATAR_UPLOAD_INVALID`：客户端尽力删除此次上传文件并清空临时头像。
- 重新选择头像：先尽力删除旧 pending 文件，再上传新文件。
- 关闭弹窗或页面卸载：尽力删除尚未保存成功的 pending 文件，失败不提示。
- 保存成功：清空 pending，更新 `globalData.currentUser` 与资料卡，关闭弹窗。

## 资料卡展示

- `profile.avatarCloudPath` 非空时直接作为 `<image src>` 渲染 cloud file ID。
- 图片加载失败时回退首字符默认头像，不阻断卡片点击。
- `profile.name` 使用真实昵称，空值回退“Jott 用户”。
- 任务统计继续使用现有 `taskCrud.getProfileStats`，不在本切片迁移。

## 错误映射

| 场景 | 页面行为 |
|---|---|
| 昵称无效 | 弹窗内错误 + toast，不发请求，保留草稿 |
| 头像上传失败 | 保留昵称和头像预览，提示稍后重试 |
| 云函数调用失败 | 不关闭弹窗、不写 `currentUser`，保留 pending 供重试 |
| 头像路径无效 | 删除 pending，清空临时头像，保留昵称草稿 |
| 冷静期/停用 | 显示既有账号状态文案，不更新资料 |
| 页面卸载 | 丢弃迟到结果，尽力清理 pending |

## 隐私边界

- 当前存储为 `PRIVATE`，头像只用于本人资料卡；客户端不请求公开访问。
- 不调用内容审核，不显示“昵称检查不可用”之类旧错误。
- 不依赖任何新增云函数 OpenAPI 权限或付费存储规则。

## 自动验证

`scripts/check-user-profile-ui.js` 覆盖：

- 弹窗使用 `chooseAvatar` 与 `type="nickname"`。
- 未改不发请求、仅昵称、仅头像、同时修改。
- 直传路径为 `avatars/{uid}/{uploadId}.{ext}`。
- 上传失败、函数失败复用 pending、无效路径清理 pending。
- 关闭弹窗清理 pending。
- 成功更新资料卡与退出登录入口移除。

真实设备仍由用户验证：微信头像选择、昵称候选、云端上传、本人头像加载和重启后保留。
