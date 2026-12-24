# appearance-theme — 全栈实现蓝图（F3）

## Scope budget

- Allowed files/modules: `shared/cloud-auth/{auth,profile}.js` 及同步副本、`cloudfunctions/userAccount/profile.js`、`miniprogram/app.{js,json,wxss}`、`miniprogram/utils/theme.js`、`miniprogram/components/**`、`miniprogram/pages/**`、`scripts/check-theme.js`、`scripts/check-user-{auth,profile}.js`、`.claude/workflow/manifest.json`、相关 phase1 与 feature 文档。
- Explicit non-goals: 新集合/函数/页面、主题接口版本、系统色跟随、实时推送、形状/字号/间距变化。
- Stop-and-ask triggers: 需要新增权限或云端资源、引入第三方样式/依赖、主题扩展到服务端业务集合、改变主题以外视觉几何。

## 文件、模块与责任人

- 服务端：`userAccount/profile.js` 校验并事务写入主题；`shared/cloud-auth` 提供默认与公开投影；同步副本由脚本生成。
- 客户端基础层：`utils/theme.js` 单一 JS 色板、缓存、页面广播、云端保存；`app.wxss` 两组 CSS 变量；`app.js` 启动校准。
- 客户端展现层：7 个页面根主题类与「我的」切换入口；图标组件按语义 token 动态重着色；全仓 WXSS/WXML 颜色字面量收口。
- 验证：新增 `check-theme.js`；扩展账号与资料测试；纳入 unit 门禁。

## 契约测试与共享 Fixture

先写测试：新用户默认 morning；缺失/非法字段投影为 morning；单独更新 theme 不改变 profile completion；非法 theme 拒绝；客户端色板与 CSS 变量一致、缓存/回滚/图标 token 正确；主题切换不影响圆角。

## 垂直切片与依赖

1. backend-preference：默认值、公开投影、`updateProfile.theme` 与测试（先可单独验证）。
2. client-tokens：主题运行时、CSS 色板、图标语义 token、全页面硬编码颜色与根主题类、固定圆角校准。
3. settings-switch：入口、乐观切换、云端保存与回滚、启动/「我的」同步。

## 前后端并行与集成顺序

契约冻结后服务端与客户端基础层可并行，但最终联调依赖两者完成。发布顺序必须是 `userAccount` 先于客户端；本地用 fake cloud 完整验证。

## 兼容矩阵与发布顺序

旧用户缺失 theme → 读为 morning；旧客户端不传 theme → 行为不变；新客户端 + 旧云函数 → 切换失败并回滚。无数据库迁移。

## 验证证据与回滚

运行专项脚本、fullstack f4/f5 门禁、WXML 编译与 `git diff --check`。代码回滚后数据库中的 theme 字段可保留且无副作用。真机未执行时明确标注待用户验证。
