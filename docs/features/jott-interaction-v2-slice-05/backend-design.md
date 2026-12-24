# Slice 05 · 后端设计（F2）

## 数据与权限

沿用 Slice 02 的 daily_review_settings、daily_review_logs、interaction_operations 与 routines/tasks。字段、索引、集合规则均不新增。daily_review_settings 仍按 uid 访问，客户端不可直接读写；所有预约请求经 cloud-auth 得到 uid，不信任客户端传入身份。

## 现有能力复用

- getDailyReviewSettings：读取并归一化设置，返回 project 后的 settings 与 state。
- reserveDailyReview：在事务中写入 reserved、reserved_at、next_at，并生成 reservationId；已预约时 ALREADY_RESERVED，发送中 IN_FLIGHT；requestId 幂等回执沿用 shared/interaction/operations.js。
- changeDailyReviewTime：校验 HH:MM（INVALID_REVIEW_TIME），发送中拒绝（IN_FLIGHT）；未预约只更新 time，已预约时用 nextReviewAt(time, now) 重算 next_at。不申请、不消耗订阅授权。
- 定时任务 remindTick：扫描 reserved:true、next_at<=now、sending_at:null，调用 deliver；prepareDailyReview 负责空内容顺延、一次预约一次发送、发送结果落库。
- sendDailyReviewNow 仅开发环境允许，默认关闭，新界面不调用。

## 本次唯一后端改动

cloudfunctions/remind/delivery.js 中 subscribeMessage.send 的 page 从 pages/all-tasks/index 改为 pages/all-tasks/index?from=dailyReview，其余模板、字段、发送状态机和超时配置不改。页面查询参数只作为入口标记，不作为授权或身份凭据；预约仍以 cloud-auth 的 uid 和 requestId 回执为准。

## 幂等、失败与重试

- 预约与改时间都由 write 事务写业务数据和回执；相同 requestId 相同内容重放返回原结果，相同 requestId 不同内容返回 CONFLICT。
- 客户端网络超时后用同一 requestId 重试；收到 ALREADY_RESERVED、IN_FLIGHT、CONFLICT 时停止自动重试并重读设置。
- 发送成功：reserved=false、last_sent_at 写入；发送失败：reserved=false、last_error 写入，可重新预约；结果未知：保持 sending，不自动重发。
- 为空跳过：不写发送日志、不消耗预约，next_at 顺延到下一次同一时间。
- 日志不记录正文，只有数量与摘要。

## 部署与验证

- 改动后需要重新部署 remind（唯一涉及的后端函数），选择云端安装依赖；其余云函数不因 Slice 05 改动。
- 扩展 scripts/check-daily-review.js，断言订阅消息 page 带 from=dailyReview，同时保留一次授权一次发送、空内容顺延、失败恢复和并发不重发断言。
- 真机核对依赖真实模板 ID、微信订阅授权弹窗与云端定时触发；本地替身只覆盖状态机，不能替代真机证据。
