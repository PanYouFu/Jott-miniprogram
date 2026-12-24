# jott-interaction-v2-slice-05 — 需求简报（F1）

## Context check

- 来源：交互逻辑定稿 5.6 我的、5.8 每日回看设置、6.7 流程；路线图 Slice 05 与退出标准；UI 稿 P12/P13/P14；Slice 02 的 daily-review 契约与实现；当前 pages/settings、components/reminder-sheet、utils/reminder.js；cloudfunctions/remind 的 runtime/review-settings/daily-review/delivery；app.json、all-tasks。
- 复用：remind 已有 getDailyReviewSettings、reserveDailyReview、changeDailyReviewTime 和发送状态机；每日摘要口径、预约、防重复、空数据顺延已在 Slice 02 实现并有单测。复用 interaction-api、jott-icon、profile-edit、反馈/关于/场景管理/历史的现有入口。
- 现状：pages/settings 仍调用已移除的 getSettings/saveSettings/sendTest，旧 reminder-sheet 是三档提醒，页面右上还有无作用齿轮，数据加载会失败。cloudfunctions/remind/delivery.js 发送的 page 固定为 pages/all-tasks/index，没有标记来自推送。all-tasks 没有接收进入来源，也没有「预约明晚回看」按钮。
- 硬约束：一次订阅授权只兑现一次发送；未预约/已预约/已送达/发送失败四态；默认 20:30，只允许一个时间；改时间只影响下一次未发送预约，不额外消耗授权；今天含以往，明天只算计划为明天的一次性事项，随时与更晚不进摘要；空数据不发且不消耗授权；from push 只在当次访问提示续约，普通进入不显示。
- 冲突或过时：docs/phase1/features/03 第 1 节仍描述旧三档提醒，Slice 05 完成后同步更新。历史档案保持只读。
- 待核实：真机订阅消息模板、授权拒绝/额度耗尽、云端 reminder 函数实际超时与触发器配置；本地可先验证逻辑，真机证据单列。

## 目标 / 非目标 / 边界

- 目标：完成「我的」页清理（P13）、每日回看设置层（P14）、推送进入「全部」的续约入口（P12），并核对推送口径与授权、失败状态，使原计划功能闭环。
- 非目标：不新增独立每日回看内容页，不做永久提醒开关，不做多时间档位，不改事项/日常/历史逻辑，不在本片处理旧 text-input、ai-result、scene-checklist 的迁移（留给收口清理）。
- 边界：仅改动 settings 页面及其所需组件、all-tasks 推送来源提示、remind 发送 page 参数与对应测试、文档。沿用现有路由与集合，不新增依赖、集合、索引、环境变量或常驻任务。

## 用户路径与产品口径

1. 「我的」：保留真实个人资料卡、历史、场景管理、反馈建议、关于 Jott；新增「每日回看」入口并展示状态摘要；移除旧「提醒设置」三档流程、右上角无作用齿轮与不实入口。
2. 每日回看设置层：打开时读 getDailyReviewSettings，显示默认 20:30、当前状态与下一次时间；用户可修改单一时间；未预约或失败时提供预约按钮，点击先申请一次性订阅授权，授权成功才调用 reserveDailyReview；已预约显示具体时间，不显示永久开启。
3. 推送发送：沿用 Slice 02 摘要口径，一次授权只发一次；空内容不发送、不消耗授权；发送失败如实恢复可预约状态。
4. 推送进入「全部」：仅当次访问显示轻量「预约明晚回看」，用户点击才再次申请授权并预约下一次；成功后本次提示切换为已预约或收起；普通进入不显示。
5. 状态口径：未预约（idle）、已预约（reserved，展示下一次时间）、已送达（sent）、发送失败（failed，如实展示并可重新预约）。

## 失败、离线与重试

- 读取失败显示错误与重试，不把失败当未预约。
- 订阅授权拒绝或失败不调用预约接口，不消耗授权额度；页面停留在当前状态并给出说明。
- 预约或改时间遇弱网/超时：复用同一 requestId 重试；返回 ALREADY_RESERVED、IN_FLIGHT、CONFLICT 等已知错误时重读设置，避免重复占用授权。
- 发送失败按服务端返回状态展示，不伪造成已送达；发送结果未知时保持服务端状态，不自动重发。
- 页面隐藏后丢弃旧响应，账号切换时清空旧用户数据。

## 待用户决定的交互、兼容与风险取舍

无需 brainstorming。产品语义沿用定稿与路线图，时间选择使用系统时间 picker；按钮文案可按所选时间是否已过今天显示今晚或明晚，属于可逆细节。

## 决策检查（Decision check）

### Confirmed / 已确认
全文口径、四态、一次授权一次发送、改时间不消耗授权、空内容不消耗授权、仅推送进入显示续约入口，以及 standard 流程。

### Agent-decidable / AI 可决定
组件拆分与命名、请求去重、状态文案细节、测试替身、按 P12/P13/P14 的布局还原。

### User decision required (blocking) / 待用户决定
无。待你确认本片范围后进入契约与设计阶段。
