# user-identity-profile — 前端交互与设计（F2）

> 范围：切片 1 身份与鉴权基础 | 状态：F2 已确认；F4/F5 前端复核通过

## 入口与信息架构

本切片不新增页面、路由、入口或可见控件，不改变现有“我的”页。

唯一前端变化位于应用启动：`App.onLaunch` 在云开发初始化与 `globalData` 建立完成后，异步发起一次 `ensureUser`，将成功返回的公开资料写入 `globalData.currentUser`。

因此本切片没有新的 Figma 设计源、视觉系统或响应式布局，不调用 `ui-ux-pro-max`、`frontend-design`、Figma 或 Stitch。后续“我的”资料卡和账号设置属于新切片，届时再按设计路由执行。

## 加载、空、拒绝、错误、重试与部分成功

| 状态 | 触发 | 当前展示 | 数据状态 |
|---|---|---|---|
| 初始 | App 尚未调用 | 现有页面正常渲染，默认“Jott 用户” | `currentUser = null` |
| 预取中 | `ensureUser` 在途 | 不显示加载页或阻塞遮罩 | `currentUser = null`；并发调用复用 Promise |
| 成功（首次或已有） | 返回有效 user | 当前页面不变；后续页面可读真实资料 | `currentUser = user` |
| 未认证/身份不可用 | 平台上下文缺失或 identity 非 active | 不弹窗、不跳转登录页 | `currentUser` 保持之前值/初始 `null` |
| 冷静期账号 | `ensureUser` 返回 `pending_deletion` | 仍能读取公开资料；本片无新页面状态 | `currentUser.status = pending_deletion` |
| 停用/未知账号状态 | 服务返回硬拒绝 | 保留默认展示，不授予业务能力 | `currentUser` 不更新 |
| 网络/云函数未部署/数据库异常 | `AUTH_UNAVAILABLE` 或调用 reject | 静默降级，首页和输入不受影响 | `currentUser` 保持 `null`，`userReady` 解析为失败对象 |
| 重试 | 下次显式调用/下次启动 | 无额外动画 | 重新发起一次；成功后正常更新 |
| 部分成功 | 不适用 | 不暴露服务端半完成状态 | 服务端单事务保证用户/身份同成同败 |

## 视觉方向与设计 Token

- 本切片没有新增视觉表面，不新增颜色、字体、间距、圆角、阴影或动效 token。
- 保留现有暖色、极简和“不打断记录”的产品体验；尤其不能因账号预取引入骨架屏、登录页、启动遮罩或错误弹窗。
- 若未来账号接口耗时，本切片仍不展示等待文案；这是一次后台预取，不是用户主动提交。

## 组件状态与交互

### `miniprogram/utils/user-account.js`

- 输入只有 `{ action: 'ensureUser' }`，不包含 uid/openid/状态字段。
- 并发调用返回同一个 in-flight Promise；完成或失败后在 `finally` 释放，下一个调用可重试。
- 云函数响应必须满足 `success === true` 且存在 `user.uid` 才视为有效成功；否则转为标准失败对象。
- `Promise` reject、函数不存在、网络失败统一返回：

```js
{
  success: false,
  code: 'AUTH_UNAVAILABLE',
  error: '账号服务暂不可用，请稍后重试',
  retryable: true
}
```

- 不把原始网络异常、云函数错误正文或身份值输出到 UI/日志。

### `miniprogram/app.js`

- `wx.cloud` 初始化之后、`globalData` 建立之后启动预取。
- 保留 `this.userReady` 作为可等待句柄，但任何现有页面都不得把等待它当作渲染或输入前提。
- 仅当 `result.success` 时写 `globalData.currentUser`；失败时静默保留默认值。
- 不修改现有 `userInfo`、`presetScenes`、`aiStage`、`currentScene`、`pendingParse`、`pendingText` 等状态。

## 无障碍、设备与性能边界

- 本切片不新增可交互元素，不引入焦点、对比度、字体缩放或触控热区变化。
- 保留基础库兼容路径；不使用当前小程序工程不支持的 API。
- 启动预取增加一次后台云函数调用，但不阻塞 onLaunch 完成后的页面渲染、语音或文字输入。
- 首次创建在服务端执行一次事务；客户端不循环重试，避免网络弱时放大调用。
- 预取 Promise 必须有失败收敛，不能产生未处理拒绝或控制台敏感异常。

## 兼容与回归面

- 旧页面不需要读取 `currentUser` 即可继续工作。
- `userAccount` 未部署时，新客户端仍可进入首页、文字输入、语音与现有云函数链路。
- 现有前端 workflow 状态与 `p4/p5` 门禁不受 fullstack feature 影响。
- 不改变现有视觉截图、页面跳转或“我的”页布局。

## 前端验证

### 自动

- `createEnsureUser` 并发单飞、请求 shape 只含 action、成功映射、网络失败收敛、结束后可重试。
- `app.js` 语法检查和现有前端 feature 单测回归。
- 确保 `currentUser` 初始化和现有 `globalData` 字段不被覆盖。

### 人工/运行环境

- 在微信开发者工具模拟器启动，确认无启动遮罩、无 toast，首页与输入可用。
- 在 `userAccount` 未部署/断网条件下启动，确认页面仍可用且无未处理拒绝。
- F5 若没有真实云环境或真机条件，需明确记录未验证项；不能用单元测试代替启动链路实测。

## F4 前端复核记录

- `invalidResponse` 已通过测试确认保留服务端 `retryable:false`；网络/传输失败仍映射为 `AUTH_UNAVAILABLE` 且 `retryable:true`。
- `app.onLaunch` 已通过测试确认：预取完成前 `currentUser` 为 `null`，成功只写入返回的公开 user，失败保留默认状态且 `userReady` 正常收敛。
- 服务端响应不含 openid/identity 的断言与客户端单飞断言继续通过；未新增任何可见 UI。
