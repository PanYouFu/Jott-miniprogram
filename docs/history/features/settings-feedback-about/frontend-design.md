# settings-feedback-about — 前端设计

> 日期：2026-12-17 | 状态：F2 已确认

## 入口

设置页第二组：

- `反馈建议`：`bindtap="onOpenFeedback"` → `/pages/feedback/index`。
- `关于 Jott`：`bindtap="onOpenAbout"` → `/pages/about/index`；右侧动态显示 `v{version}`。
- 场景管理、常用模板仍保留原 `onComingSoon`。

## 关于 Jott 页

- 复用历史页自定义导航：状态栏占位 + 返回按钮 + 标题「关于 Jott」。
- 顶部品牌卡：使用 `miniprogram/images/jott_logo.png` 品牌 Logo + `Jott（记一下）` + 版本徽章；不展示开发版/体验版/正式版文字。
- 下方简介卡展示固定文案，保持唯一主内容焦点，不加入二维码、版权年份或多余按钮。
- 背景、文字、圆角、阴影全部复用 `app.wxss` Token。
- 版本信息由 `utils/app-info.js` 统一解析；读取异常不阻断页面，直接回退 `v1.0.0`。

## 反馈建议页

- 导航栏标题「反馈建议」。
- 说明文案：「遇到问题或有建议，都可以告诉我们。」
- 多行 textarea：
  - placeholder：`告诉我们哪里不好用，或者你希望 Jott 增加什么…`
  - `maxlength="{{maxLength}}"`，最大 150；
  - 自动增高，禁用默认 padding；
  - 下方右对齐计数 `{{charCount}}/{{maxLength}}`，达到上限使用 danger 色。
- 提交按钮固定在底部安全区上方，空内容/提交中禁用；使用现有主色胶囊按钮和阴影。
- 提交失败在输入框下显示行内错误并 toast，保留草稿和 `feedbackId`；用户再次点击为同一 ID 的幂等重试。
- 成功后按钮保持禁用，toast「反馈已收到，感谢你」，约 700ms 后返回设置页；页面已卸载时不再导航。
- 提交中点击返回不响应，避免产生未确认状态。

## 页面生命周期与兼容

- 两个页面在 `app.json` 注册，均为 `navigationStyle:custom` + 空 `usingComponents`（全局图标组件由 app.json 提供）。
- 关于页无网络请求。
- 反馈页在 `onLoad` 创建一次 `feedbackId`；编辑内容不更换 ID，成功提交后页面退出。
- 不使用第三方 UI 库、图片资源或新动画。
- 最小热区：返回与提交按钮 ≥88rpx；输入区域字号 30rpx、行高 1.6。

## 客户端验证

- `scripts/check-feedback-about.js` 验证版本解析、反馈 ID、客户端错误映射、重试保持 ID、页面接线与规则。
- 真机/模拟器检查：入口跳转、返回、150 字计数、换行输入、键盘避让、提交成功/失败状态。

