# Slice 02 接口契约（F2 已确认）

[07 章](../../phase1/features/07-交互v2数据契约.md#5-v2-action-接口合同)列出任务和回看接口。本文补充传输、重试与并发规则，与 07 章共同约束 Slice 02。本地云函数已接入，页面未切换。

## 调用边界

沿用 `taskCrud`、`parseUserInput`、`remind` 三个入口，按 `action` 调用，无需传接口版本号。`getHistory` 直接替换原实现，只返回撤销结束后正式完成的一次性事项，按完成时间倒序分页。移除旧动作，不做双读、双写或回退。

- 客户端仅提交 action 和白名单字段。拒绝 uid、openid、接收方、服务端时间、发送状态等越权参数。服务端从 cloud-auth 取得 uid，归属不符与不存在均返回 NOT_FOUND。
- 时间戳传带时区 ISO 字符串，返回 UTC ISO，空值用 null。自然日按 UTC+8，日常只存 HH:mm 或 null。数据库内部使用 Date。返回投影剔除 uid、私有身份、发送锁及日志内部字段。
- 读取返回 {success:true,data}。错误返回 {success:false,code,error,retryable}。写入携带 requestId，格式为首次提交毫秒时间、下划线及 32 位随机十六进制串。同次重试复用完整请求，回执有效期为 24 小时，超时返回 REQUEST_EXPIRED。客户端时间仅用于判断请求新鲜度，未来超过 5 分钟返回 INVALID_ARGUMENT。服务端判定业务时间。

## 记录与读取

parseUserInput 的 parse 请求包含 text、可选 sceneId，返回 items、warnings、truncated。每项含 content、planned_at、icon_name、emoji 和 scene。scene 取 null、{id} 或 {proposalId,name,icon} 之一。无法验证的场景清空并给出警告。沿用 1000 字输入、最多 15 条 AI 建议及原有额度。AI 无写权限。

commitReview 示例，省略请求 ID。

```json
{"action":"commitReview","source":"text","items":[
  {"clientItemId":"a","content":"带充电器","planned_at":null,"scene":{"proposalId":"p","name":"出差","icon":null},"routine":false},
  {"clientItemId":"b","content":"吃维生素","planned_at":null,"scene":null,"routine":true}
]}
```

source 为 text 或 voice。条目可附 created_by（manual 或 ai，默认 manual）、icon_name 与 emoji。clientItemId 在批内唯一，同一 proposalId 的定义必须一致。一次事务写入，返回按输入顺序排列的 taskIds 和去重后的 createdSceneIds。重试返回原 ID 和 idempotent:true，不重建已删除事项。已存在场景失效时整批拒绝并保留草稿。手动内容按 07 章 1–500 字校验，超长原话保留给用户编辑，不截断。

首页默认 5 条。历史默认 30 条、最多 50 条。场景和全部默认 30 条、最多 100 条。游标绑定视图、日期和用户版本，冲突后从首页重新读取。场景和全部可用 cursor、limit 分页，返回 nextCursor，空值表示结束。全部五组的 stats 按整组计算，禁止把分页长度当总量。历史沿用 limit、skip，按 completed_at 和 _id 倒序。读模型包含 sceneLabel。`getHomeView` 与 `getSceneView` 同时返回 `sceneCounts`（已有场景 ID 到当前事项数的映射，口径同 `getCurrentTasks`），首页据此只渲染非空场景，完整场景目录继续供归类编辑使用；选中场景变空时返回「现在」。场景写入只回传场景变化和影响数量，避免回传全部历史与模板，客户端刷新对应视图。

## 写入与冲突

- 编辑、切换重复和删除携带读取时的 revision，版本不符返回 CONFLICT。开启日常的 routineId 由服务端生成。场景合并、删除和排序以读取时的场景版本校验。
- 详情使用 updateItem 的 patch.routine 一并保存重复状态。场景合并先读 getSceneMergePreview，确认时带回 sceneRevision 和 previewKey。具体计数与失效处理见 [07 章](../../phase1/features/07-交互v2数据契约.md#51-taskcrud)。
- completeItem 返回 completionId、undoTaskId、undoUntil。restoreItem、confirmCompletion 同时匹配 taskId 和 completionId。离页确认只清理匹配的目标。重复完成不延长窗口，已过期或被覆盖的撤销返回 UNDO_WINDOW_EXPIRED。
- 写入重放优先查回执。相同 ID 不同负载返回 CONFLICT。除 commitReview 外，重放返回 {idempotent:true,affectedIds}，客户端重新读取最新状态，不复用旧撤销条或旧预约。任何失败均不能返回部分成功。
- reserveDailyReview 仅在客户端授权 accept 后调用，time 可选。已预约不叠加。发送中返回 IN_FLIGHT。sendDailyReviewNow 默认关闭，只有可信服务端开发环境允许，测试使用替身。定时器不得由客户端 event 冒充。

## 错误映射

沿用 AUTH_* 和 AI_* 码及 07 章业务错误。AUTH_UNAVAILABLE、暂时性存储错误可重试，身份拒绝和 NOT_FOUND 不重试。INVALID_* 保留输入并提示修正。CONFLICT、REQUEST_EXPIRED、IN_FLIGHT、ALREADY_RESERVED 先刷新。超时结果未知时保留原请求 ID，禁止新建请求自动重提。AI 超时不自动重试。
