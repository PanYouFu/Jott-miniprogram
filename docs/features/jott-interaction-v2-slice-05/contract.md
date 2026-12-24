# Slice 05 · 接口契约（F2）

沿用唯一云函数入口 remind 与 action 路由，不引入 apiVersion、双写或旧接口回退。客户端通过 interaction-api 调用，服务端从可信上下文识别 uid。

## remind 现有动作

| action | 请求 | 成功返回 data | 主要错误码 |
|---|---|---|---|
| getDailyReviewSettings | {action} | {settings, state} | AUTH_*、INTERNAL |
| reserveDailyReview | {action, requestId, time?} | {settings, state:'reserved', revision?, idempotent?} | ALREADY_RESERVED、IN_FLIGHT、INVALID_REVIEW_TIME、REQUEST_EXPIRED、CONFLICT |
| changeDailyReviewTime | {action, requestId, time} | {settings, state, revision?, idempotent?} | INVALID_REVIEW_TIME、IN_FLIGHT、REQUEST_EXPIRED、CONFLICT |

settings 字段：time（HH:MM，默认 20:30）、timezone（UTC+8）、reserved（布尔）、reserved_at、next_at、last_sent_at、last_error、updated_at，时间均为 ISO 或 null。服务端不返回 uid、reservationId、attemptId、sending_at 等内部字段。

state 取值由服务端决定：reserved 优先；否则 last_error 存在为 failed；否则 last_sent_at 存在为 sent；否则 idle。客户端只按返回 state 展示，不自行推算发送结果。

requestId 沿用毫秒_32位十六进制格式，同一次操作重试必须复用；修改时间或操作类型变化需换新 requestId。reserveDailyReview 不传 time 时使用已保存时间；changeDailyReviewTime 只更新下一次尚未发送的时间，不额外申请或消耗订阅授权。

## 订阅授权与客户端动作

- 预约按钮点击必须同步调用 wx.requestSubscribeMessage，templateId 与 remind 发送默认模板一致。
- 仅当模板结果为 accept 才调用 reserveDailyReview；拒绝、未弹出或不支持时不调用预约接口。
- 已预约时再次预约：服务端返回 ALREADY_RESERVED，客户端重读设置并展示已预约状态。
- 页面隐藏或账号变化后旧响应不得覆盖当前展示。

## 推送进入协议

订阅消息 page 改为 pages/all-tasks/index?from=dailyReview。全部页 onLoad(options) 仅在 options.from === 'dailyReview' 时进入推送续约态；普通进入不带该参数，不显示续约栏。该状态只属于当前页面实例，离开后不保留。

推送续约栏动作仍使用 reserveDailyReview：授权 accept 后提交，requestId 规则同上。成功返回 state:'reserved'，页面显示已约好明晚；失败保留重试。

## 发送侧口径（沿用 Slice 02）

定时器只处理已预约、到期且未发送的记录。一次预约只发送一次；发送成功进入 sent，失败进入 failed；发送结果未知保持 sending 等人工核实。今天（含以往）与明天都没有可汇总事项时不发送，保留授权并顺延 next_at。

## 客户端状态到界面

| state | 我的页摘要 | 设置层状态 | 可用动作 |
|---|---|---|---|
| idle | 未预约 | 下一次回看未预约 | 预约（需授权） |
| reserved | 今晚/明早 HH:MM · 已预约 | 已预约 + 具体时间 | 修改时间（不额外消耗授权） |
| sent | 已送达 | 已送达，可约下一次 | 预约下一次（需授权） |
| failed | 发送失败 | 发送失败，可重新预约 | 重新预约（需授权） |
