# Slice 05 · 实现蓝图（F3，已通过，真机验收待办）

目标：完成「我的」清理（P13）、每日回看设置层（P14）与推送进入「全部」的续约入口（P12），使原计划功能闭环。契约与设计见 [contract.md](contract.md)、[backend-design.md](backend-design.md)、[frontend-design.md](frontend-design.md)。

## Scope budget

- 新增：miniprogram/utils/daily-review.js；miniprogram/components/daily-review-sheet/（index.js/json/wxml/wxss）；scripts/check-daily-review-client.js、scripts/check-all-tasks-digest.js；docs/features/jott-interaction-v2-slice-05/ 下的过程文档。
- 修改：miniprogram/pages/settings/index.{js,json,wxml,wxss}；miniprogram/pages/all-tasks/index.{js,wxml,wxss}；cloudfunctions/remind/delivery.js；scripts/check-daily-review.js；scripts/check-f7.js 的 settings 页断言迁移；.claude/workflow/manifest.json（新增检查命令）；docs/phase1/features/03-提醒与历史.md；miniprogram/components/jott-icon/icons-data.js（P13 所需图标）。
- 明确不做：不新增云函数、动作、集合、索引、环境变量或依赖；不改其他页面；不删除旧 components/reminder-sheet 与 utils/reminder（留待收口阶段清理）；不处理旧 text-input、ai-result、scene-checklist。
- 停下确认：需要新 remind 动作或改返回结构、需要新权限/模板 ID、需要写真实订阅消息或改云端触发器/部署时，先说明再继续。

## 垂直切片一 · 推送入口与客户端契约

- [x] cloudfunctions/remind/delivery.js：subscribeMessage.send 的 page 改为 pages/all-tasks/index?from=dailyReview，其余发送参数与状态机不动。扩展 scripts/check-daily-review.js 断言 page 带参数，同时保留一次授权一次发送、空内容顺延、失败恢复、不重发断言。
- [x] 新建 miniprogram/utils/daily-review.js：导出 TEMPLATE_ID 引用、状态文案与下一次时间格式化等纯函数；封装 getSettings、reserve（先同步 requestSubscribeMessage，accept 才提交）、changeTime 请求；按操作类型与时间维护 pending requestId，弱网重试复用；已知错误码映射为可展示文案，不抛技术细节。
- [x] 纯函数测试覆盖四态摘要、今晚/明晚文案、授权 accept/reject/fail、requestId 幂等与错误映射；无 wx 的纯函数用本地桩即可。

## 垂直切片二 · 我的（P13）与每日回看设置层（P14）

- [x] 新建 components/daily-review-sheet：按 P14 实现底部层（头部居中拖拽条 + X 关闭、标题与副文案、时间卡片与系统 time picker、四态展示区、主按钮）。按钮状态：idle/sent/failed 可预约，reserved 显示已预约且不重复申请；调整时间在 reserved 时不弹授权、只 changeDailyReviewTime。加载失败显示重试，保存中禁用，隐藏后丢弃旧响应。
- [x] 重写 pages/settings 视觉与结构为 P13：保留资料卡、资料编辑层、refreshCurrentUser、loadProfileStats、历史/场景管理/反馈/关于入口和 onOpenHistory/onOpenFeedback/onOpenAbout/onOpenScenes 方法名；移除齿轮、旧「提醒设置」与 reminder-sheet 引用；新增「每日回看」行与状态摘要，打开新 daily-review-sheet。保持 check-user-profile-ui.js、check-feedback-about.js、check-f8.js 对方法名与文案的断言。
- [x] 迁移 scripts/check-f7.js 的「我的页」断言：从旧 saveSettings 三档行为改为四态展示、授权后预约、拒绝不预约、改时间不弹授权、失败重试与错误恢复；保留其旧 reminder 工具与 reminder-sheet 独立断言。

## 垂直切片三 · 全部（P12）与联动验收

- [x] pages/all-tasks onLoad 读取 options.from；仅等于 dailyReview 时进入推送续约态。新增底部续约栏：左侧按实际送达时间显示「今晚/今早/今天已经看过了」或中性的「这次已经看过了」，按钮按保存时间与下一次预约时间显示「预约今晚/今早/明晚回看」；授权并预约成功后按真实下一次时间显示「明晚会再轻声提醒你 / 已约好明晚」等；失败保留可重试。普通进入不渲染。撤销条出现时上移避让，滚动区底部留出栏高。
- [x] 推送续约使用 utils/daily-review.js 同一授权与预约逻辑；页面隐藏/卸载后丢弃旧响应，不把续约态带出本页。
- [x] 更新 docs/phase1/features/03 的提醒与回看章节为最终口径；写实施记录与验证证据。运行专项检查、fullstack gates f5 全量与 git diff --check；用模拟器或离线预览核对 P12/P13/P14 布局。
- [ ] 真机走查清单：订阅授权 accept/reject、额度耗尽、空内容不发送、到点发送与点击进入全部显示续约栏。真机未执行前不宣称完成验收。

## 发布与兼容

- 仅 remind 云函数需要重新部署（云端安装依赖），部署前确认其超时仍为 60 秒、模板 ID 与前端一致。
- 上线顺序：先部署 remind（发送页带查询参数不影响旧客户端，旧客户端会忽略未知 query 正常打开全部），再发布小程序前端。
- 回退：前端可回退到上一版本，云端 page 参数兼容旧页面；不回退到已移除的 getSettings/saveSettings 三档接口。

## 实施与验证记录（2026-12-23）

- **云函数**：cloudfunctions/remind/delivery.js 的订阅消息 page 改为 pages/all-tasks/index?from=dailyReview；scripts/check-daily-review.js 增加 page 断言，发送状态机与授权额度口径保持 Slice 02 实现。
- **客户端工具**：新增 miniprogram/utils/daily-review.js，提供四态文案、下一次时间、授权后预约、改时间、requestId 重试与错误映射；新增 scripts/check-daily-review-client.js、scripts/check-all-tasks-digest.js 并纳入 manifest。
- **我的（P13）**：pages/settings 移除旧三档提醒、getSettings 调用与右上齿轮，新增每日回看摘要与入口；保留资料卡、资料编辑、历史、场景管理、反馈、关于的现有方法名与绑定。
- **每日回看设置层（P14）**：新增 components/daily-review-sheet，按 P14 展示单一时间卡片、四态说明与预约按钮；scripts/check-f7.js 的旧 settings 断言迁移到新流程，保留旧 reminder 工具与组件独立测试。
- **全部（P12）**：pages/all-tasks 仅 onLoad 收到 from=dailyReview 时显示底部续约栏，授权预约成功后切换为已约好状态；撤销条在有续约栏时上移避让。
- **已验证**：fullstack gates f5（typecheck、unit、contract）全部通过；专项覆盖授权接受/拒绝/不支持、预约弱网复用 requestId 不重复弹授权、改时间不申请授权、四态文案、推送 page 参数与普通进入不显示续约栏。
- **尚未验证**：真机真实模板授权弹窗、拒绝/额度耗尽、云端定时触发与真实消息送达，以及 P12/P13/P14 模拟器或真机视觉走查。remind 需要重新部署本次 page 参数改动；其余云函数不因本片改动。
