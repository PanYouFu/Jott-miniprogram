# profile-edit — 部署与真机验证清单

> 使用真实微信号在微信开发者工具或真机验证。不要把完整 openid、file ID、Token 或数据库导出写入文档或截图。

## 云函数权限清单

当前方案**不需要配置任何云函数 OpenAPI 权限**。

- `cloudfunctions/userAccount/config.json`：
  ```json
  {
    "permissions": {
      "openapi": []
    },
    "timeout": 8
  }
  ```
- 不需要 `security.msgSecCheck`。
- 不需要新增数据库或云存储管理权限，当前云函数运行环境默认具备管理端能力。
- 不需要修改云存储规则；保持 CloudBase 存储 ACL 为 `PRIVATE`。

## 已有环境状态

- CloudBase 环境：`cloud1-d2gqzsnkc3928d617`。
- 账号集合与禁读写规则已完成；`user_identities.uid` 索引已创建。
- 云存储当前为 `PRIVATE`，正是本方案所需，不再尝试自定义路径规则。
- 远程 `userAccount` 可能仍是旧版本；请先部署本次修改后的本地 `cloudfunctions/userAccount`。

## 1. 本地同步与检查

在仓库根目录执行：

```bash
node scripts/sync-cloud-auth.js
node scripts/sync-user-profile-rules.js
node scripts/check-user-profile.js
node scripts/check-user-profile-ui.js
```

确认 `sync` 命令没有产生新的意外差异。

## 2. 部署 `userAccount`

1. 用微信开发者工具打开当前 `Jott-miniprogram` 工程。
2. 确认云环境为 `cloud1-d2gqzsnkc3928d617`。
3. 右键 `cloudfunctions/userAccount`。
4. 选择“上传并部署：云端安装依赖”。
5. 等待部署成功，确认依赖为 `wx-server-sdk@4.0.2`。
6. 打开云函数日志，确认没有语法或模块加载错误。

部署后无需到控制台申请任何 OpenAPI 权限。

## 3. 编译小程序

在微信开发者工具编译工程，确认：

- 首页可加载，无未处理 Promise rejection；
- “我的”页可加载，提醒设置与历史记录入口仍在；
- 页面底部没有“退出登录”。

## 4. 真机/模拟器资料编辑

进入“我的”，点击顶部资料卡：

### 4.1 昵称

1. 使用微信昵称输入框或手动输入。
2. 清空或输入 21 个字符，保存应被拦截并保留弹窗。
3. 输入 `  测试小明  ` 保存。
4. 期望：
   - 不调用任何内容审核接口；
   - 保存成功、弹窗关闭；
   - 资料卡显示“测试小明”；
   - 数据库 `nickname` 为“测试小明”；
   - 首次保存非默认昵称后 `profile_completed_at` 非空；
   - 重启小程序或重新进入“我的”仍显示该昵称。

### 4.2 头像

1. 点击弹窗头像，使用微信 `chooseAvatar` 选择一张图片。
2. 预览区出现所选图片。
3. 点击保存。
4. 期望：
   - 云存储出现对象 `avatars/{uid}/{uploadId}.jpg|png|webp`；
   - `users.avatar_cloud_path` 保存对应 cloud file ID；
   - 资料卡在 `PRIVATE` 存储下显示本人头像；
   - 重启小程序后仍能显示。
5. 再次更换头像并保存：
   - 新文件存在；
   - 旧文件被云函数管理端删除；
   - 资料卡显示新头像。

### 4.3 失败重试

1. 选择新头像并让保存请求失败（可临时停用云函数或断网后恢复）。
2. 期望弹窗不关闭，昵称草稿和头像预览保留。
3. 恢复后再次点击保存：
   - 复用已上传的同一个 `avatarFileId`，不重复上传；
   - 最终保存成功，资料卡更新。
4. 若在上传后直接关闭弹窗，客户端会尽力删除尚未保存的本次文件。

### 4.4 安全边界

在开发者工具 Console 可验证直接调用：

```js
wx.cloud.callFunction({
  name: 'userAccount',
  data: {
    action: 'updateProfile',
    avatarFileId: 'https://example.com/a.png'
  }
}).then(res => console.log(res.result))
```

期望返回 `AVATAR_UPLOAD_INVALID`，数据库不变。

## 5. 回归检查

- 打开并保存提醒设置，订阅授权行为正常。
- 进入历史记录，分页与返回正常。
- 新建、完成、恢复待办流程正常。
- “我的”页任务统计仍正常显示。

## 6. 反馈结果

真机验证后可按以下格式反馈：

```text
userAccount 部署：通过/失败
昵称保存：通过/失败
头像选择与上传：通过/失败
重启后头像展示：通过/失败
替换头像与旧文件清理：通过/失败
保存失败重试：通过/失败
提醒/历史/任务回归：通过/失败
```

只有真实验证通过后，workflow 的 `profile-edit` verify 才能从 pending/blocked 更新为 verified。
