# appearance-theme — 全栈需求简报（F1）

## Context check

- Sources inspected: `UI/UI_v1.1/stitch_jott_ui` 与 `stitch_jott_ui 2` 的 16 页稿、`miniprogram/app.wxss`、7 个页面与共享组件的 WXML/WXSS、`components/jott-icon`、`cloudfunctions/userAccount/{runtime,profile}.js`、`shared/cloud-auth/`、`utils/user-account.js`、`utils/profile-edit.js`、现有账号/资料测试。
- Reuse candidates: 现有 `users` 文档、`ensureUser`/`updateProfile`、`App.globalData.currentUser`、`jott-icon` 组件、`wx.setBackgroundColor`、全局 CSS 变量。
- Current hard constraints: 客户端不可直接读写 `users`；身份只取可信微信上下文；现有用户没有主题字段，不能批量迁移；页面已有大量硬编码颜色和图标色值，必须收口后才能真正整页换色。
- Conflicting or stale documents: 两套设计系统圆角令牌一致；逐页比对仅 P02 场景标签使用不同圆角。用户已裁定圆角统一且不随主题变化，场景标签固定 4px（8rpx）。
- Unresolved facts: 无。云端是否已部署以用户实际部署为准，本轮只完成本地代码与验证。

## 用户结果与完整流程

用户在「我的」页看到「外观风格」一行，点击立即在「晨光」与「暖纸」间切换；当前页面无需刷新即可整套换色，下次启动保持，同账号其他设备启动或进入「我的」后同步为服务端主题。默认主题为「晨光」。

## 涉及的系统边界

- 前端：主题调色板、全局语义变量、页面根主题类、SVG 图标语义着色、本地即时缓存与失败回滚。
- 云端：`users.theme` 仅允许 `morning|warm`，默认与缺失值归一为 `morning`；复用 `userAccount.ensureUser/updateProfile`。
- 视觉：仅颜色随主题变化；字号、间距、圆角、动效、图标名称与布局均不随主题变化。首页场景标签圆角固定 `8rpx`（4px）。

## 成功、失败、离线与重试状态

- 点击后先立即应用新主题并写入本机缓存；调用 `updateProfile({theme})` 成功后再以服务端返回值为准。
- 写入失败时回滚到切换前主题并提示「切换失败，请重试」；请求中禁用重复点击。
- 冷启动先用本地缓存避免闪烁；`ensureUser` 成功后用服务端主题覆盖缓存。离线时保留本机主题，不阻断业务页面。
- 老用户缺少 `theme` 字段时不迁移文档，读取时默认「晨光」；非法存量值同样归一为「晨光」。

## 权限与数据归属

主题属于账号偏好，存入该用户自己的 `users` 文档。客户端只提交主题枚举，服务端从可信上下文取得 uid；不接受 uid、openid 或任意样式字段。

## 非目标与兼容边界

- 不新增集合、云函数、页面、依赖或主题版本号。
- 不做自动跟随系统深色/浅色，不同步其他客户端实时推送。
- 不让主题控制圆角、字体、间距或布局；本片只修正既有错误圆角到统一规范。

## 需用户确认的决策

无。用户已确认：圆角统一、只变颜色、场景标签 4px、入口在「我的」点击直接切换、账号跨设备同步、默认晨光。

## 决策检查（Decision check）

### Confirmed / 已确认

- 晨光为默认；暖纸为第二主题。
- 入口为「我的」页的一行，点击直接切换。
- 主题跟随账号跨设备同步。
- 主题只改变颜色；全部圆角固定，场景标签固定 4px。

### Agent-decidable / AI 可决定

- 复用 `updateProfile` 而非新增 action；字段名 `theme`。
- 本地缓存键、语义色变量命名、图标 token 名称。
- 乐观切换 + 失败回滚的交互反馈。

### User decision required (blocking) / 待用户决定（阻塞）

无。无需 brainstorming。
