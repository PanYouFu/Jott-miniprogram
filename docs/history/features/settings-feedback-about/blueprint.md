# settings-feedback-about — 实施蓝图

> 日期：2026-12-17 | 状态：F4/F5 本地实现与门禁通过，模拟器页面加载通过；待部署与真机验证 | profile：fullstack / standard

## Scope budget

### Allowed files/modules

- `shared/user-feedback/rules.js`（新增）
- `scripts/sync-user-feedback-rules.js`（新增）、`scripts/check-feedback-about.js`（新增）
- `cloudfunctions/userAccount/feedback.js`（新增）、`runtime.js`、`vendor/user-feedback-rules.js`（同步生成）
- `cloudbase/database/rules/user_feedback.json`（新增）、`cloudbase/database/README.md`
- `miniprogram/utils/user-feedback-rules.js`（同步生成）、`miniprogram/utils/app-info.js`、`miniprogram/utils/feedback.js`
- `miniprogram/pages/about/index.{js,json,wxml,wxss}`（新增）
- `miniprogram/pages/feedback/index.{js,json,wxml,wxss}`（新增）
- `miniprogram/pages/settings/index.{js,wxml,wxss?}`、`miniprogram/app.json`
- `.claude/workflow/manifest.json`
- `docs/history/features/settings-feedback-about/*`、`docs/README.md`、相关 PRD/设计文档中的「关于随记」与 F9 状态

### 明确不改

- 不新增云函数、依赖、OpenAPI 权限、后台管理页面、反馈列表/回复、图片附件或联系方式。
- 不改 AI 解析、提醒、任务、历史、资料编辑、账号切片。
- 不改场景管理、常用模板占位行为。
- 不部署、不创建远程集合或修改线上规则。

### Stop-and-ask triggers

- 需要新增云函数、集合以外的基础设施、内容审核、限频或外部通知；
- 需要后台查看/回复反馈的新页面；
- 需要改变反馈字段、开放客户端读取或修改现有账号/任务契约；
- 发现现有用户体系鉴权边界需要调整。

## 垂直切片

### 切片 1：共享规则与反馈后端

- 新增共享反馈规则和同步脚本；`userAccount` 增加幂等 `submitFeedback`。
- 增加 `user_feedback` 客户端禁读写规则声明。
- `scripts/check-feedback-about.js` 覆盖规则、鉴权、幂等、隔离、失败映射与规则声明。

### 切片 2：设置入口与关于/反馈页面

- 新增 `app-info.js`、`feedback.js` 两个小型工具。
- 新增 `pages/about`、`pages/feedback`，设置页接入动态版本与两个入口，注册路由。
- 测试版本回退、错误映射、重试 ID、WXML/JS 接线；保留现有设置入口回归。

## 数据流

```text
settings.onOpenAbout → pages/about → getAppInfo(wx.getAccountInfoSync)
settings.onOpenFeedback → pages/feedback
  → validateFeedback (shared rules)
  → userAccount.submitFeedback { feedbackId, content, appVersion, envVersion }
  → cloud-auth uid
  → user_feedback transaction (idempotent by uid+feedbackId hash)
  → { success:true } → toast → 返回设置页
```

## 兼容与部署顺序

1. 本地 typecheck/unit/contract 通过，`sync-user-profile-rules` 与 `sync-user-feedback-rules` 均一致。
2. F6（需单独授权）：创建 `user_feedback` 集合并应用 `read:false/write:false`。
3. 部署新版 `userAccount`，在真机提交一条反馈并回读数据库。
4. 发布客户端，确认设置页入口、版本显示和反馈成功/失败路径。
5. 回滚：先回退客户端，再回退 `userAccount`；已有反馈文档保留，不清理。

## 验证

- `npm` 门禁：`typecheck`、全量 `unit`、全量 `contract`。
- 新测试覆盖成功/失败/鉴权/幂等/151 字/换行/版本回退。
- F5 记录本地绿色与“未部署、未真机”的环境限制；不写 `released`。

