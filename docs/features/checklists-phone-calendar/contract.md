# checklists-phone-calendar — 前后端契约（F2）

> 状态：F1/F2 已确认；Slice 1 phone-calendar 已真机验证并提交。Slice 2 checklists-and-ia 已按本契约完成本地实现与自测，等待用户真机确认，尚未提交/部署。清单条目首版没有时间字段；普通事项的图标/emoji 能力保留。

## 版本与接口 / 事件清单

沿用现有四个云函数，不新增云函数：

| 函数 | 本版职责 |
|---|---|
| `parseUserInput` | 普通事项解析（含保守的存清单建议）、清单起草、核对补充候选；均不返回/接受场景 |
| `taskCrud` | 事项、日常、历史；新增清单模板/核对/记录动作；返回日历能力描述 |
| `userAccount` | 注销时追加清理清单集合；现有主题/资料不变 |
| `remind` | 不变；每日回看仍只统计普通事项，不读取清单 |

所有业务写请求带毫秒时间戳 + 32 位随机十六进制组成的 `requestId`；相同请求重试复用，内容变化换新 ID。读接口无副作用。响应沿用：

- 成功：`{ success: true, data: ... }`
- 失败：`{ success: false, code, error, retryable }`

客户端只允许传下表白名单字段；`uid`、归属时间、状态、清单进度和日历标记均不可由客户端指定。

## AI 解析契约

### 请求

```js
{
  action: 'parse',
  text: string,                 // trim 后 1–1000 Unicode 字符
  source: 'text' | 'voice',
  mode: 'now' | 'checklistCreate' | 'checklistSupplement' // 省略为 now
}
```

移除 `sceneId`、`scenes`；出现即 `INVALID_ARGUMENT`。三种模式共享现有鉴权、超时、全站/用户配额、并发锁、5 分钟缓存和脱敏日志；缓存键加入 `mode` 与新 promptVersion。一次请求仍只调用一次模型。

### 普通事项：`mode:'now'`

```js
{
  items: [{
    content: string,                  // 1–120 字，trim 后
    planned_at: string | null,        // 仅“明确日期 + 明确时刻”的 ISO；UTC+8 语义
    planned_date: 'YYYY-MM-DD' | null,// 仅明确日期、没有明确时刻
    time_text: string | null,         // 仅模糊时间，保留原话，如“周末”“今晚”
    icon_name: string | null,
    emoji: string,
    routine: boolean                  // 仅“每天/每日/天天”且非清单模式
  }],
  checklistSuggestion: null | {
    name: string,                    // 1–20 字，仅建议，可被用户修改
    reason: 'packing' | 'purchase' | 'prep'
  },
  truncated: boolean,
  warnings: string[],
  cacheHit: boolean,
  promptVersion: string
}
```

时间不变量：

1. `planned_at`、`planned_date` 不能同时非空；`time_text` 仅在前两者均为空时允许。
2. 只有原文给出明确日期和明确钟点（含可由原文无歧义换算的“明天下午三点”）才可给 `planned_at`。不得用默认 09:00、当日零点或模型猜测补齐。
3. 原文只给明确日期（如“明天”“下周三”）给 `planned_date`，不生成钟点。
4. “周末、今晚、下周、改天、有空、早上/下午（未给钟点）”等保留为 `time_text`，通常也保留在条目文字/原话中；不改写成某日 HH:MM。
5. 过去且明确的日期时刻仍可解析展示，但日历能力由服务端按当前时间判定；无效时间字段按现有策略降级为 null 并加 warning，绝不让模型补值。
6. 日常有明确钟点才给 `planned_at`，服务端开启日常时取 HH:MM 存 `planned_time`；模糊时段和纯日期日常的 `planned_time=null`，仍按天出现但无日历能力。

现有 `timeDisplay` 不再作为独立展示字段返回；展示所需信息由三个结构化时间字段表达。模型原始输出只作为候选，服务端策略再次校验枚举、长度、互斥和日期合法性。

### “以后还会用到？存为清单”建议

- 只允许 `mode:'now'` 返回；最多一条，不下发多份草稿，不改变 `items`，不触发清单写入。
- 模型在同一回复里给出结构化 `checklistSuggestion`；服务端确定性闸门：非 null 时必须有允许的 reason、合法名称、至少 2 个有效非日常条目且不存在 routine 条目，否则丢弃建议（主结果仍成功）。
- 判定语义不是“有多条”或“提到了旅行”，而是同时满足：**同一反复准备/采购/出门前核对场景；至少两项可下次照着重做的条目；不是缴费、开会、回电、取件等一次性动作。**
- 建议只是低干扰发现入口，不宣称预测准确；不显示置信度、不阻止保存、不自动创建清单。具体误判/漏判处理见前端设计。
- 行为统计只记录“建议展示/被采用/被忽略”等枚举与计数，不保存正文、名称或原因文本。

### 清单起草：`mode:'checklistCreate'`

```js
{
  checklist: {
    name: string,                       // 1–20 字
    items: [{ content: string }]        // 1–15 条候选，每条 1–120 字
  },
  truncated, warnings, cacheHit, promptVersion
}
```

- 名称和条目都只是候选；服务端不落库，用户可在客户端改名称、改/删/增条目或重说，确认后调用 `createChecklist`。
- 清单模式下模型不提取时间、不返回 routine/icon/日历字段，即使原话带日期也仅保留为条目文字的一部分。
- 结构非法、名称为空或没有有效条目时整次 `AI_RESPONSE_INVALID`，由失败态保留原话。

### 核对补充：`mode:'checklistSupplement'`

返回 `{items:[{content}], truncated, warnings, cacheHit, promptVersion}`，1–15 条候选。模型只拆分/清理新条目；不合并旧条目、不改勾选、不生成时间/日历字段。用户确认哪些后调用 `supplementChecklistRun`；候选进入本轮和模板，用户取消的候选不落库。

## taskCrud 读接口

响应 `data` 均附全局 `revision`（写入后自增），用于下一次乐观并发校验。

| action | 请求 | 成功 data |
|---|---|---|
| `getHomeView` | `limit?` | `{items,total,limit,hasActiveChecklist}`；省略 limit 时返回完整当前池，显式 limit 仍可截取；不再返回 scenes/sceneCounts，元素不投影场景字段 |
| `getAllView` | `cursor?,limit?` | `{nextCursor,groups:[{key,label,items,stats}]}`；场景标签消失，其余分组/统计口径不变 |
| `getHistory` | `category:'items'|'checklists',skip?,limit?` | items：`{records:[{_id,content,completed_at}],hasMore,nextSkip}`；checklists：`{records:[{runId,checklistName,total,checked,completed_at}],hasMore,nextSkip}` |
| `getChecklistRecord` | `runId` | `{record:{_id,checklistId,checklistName,status:'completed',items:[{runItemId,content,checked}],total,checked,started_at,completed_at}}`；仅本人已完成运行 |
| `getChecklists` | 无 | `{checklists:[{_id,name,itemCount,created_at,updated_at,activeRun:null|{runId,checked,total},lastCompletedRun:null|{runId,checked,total,completed_at}}]}`；顺序固定为进行中→从未开始→已完成，已完成组内按最近 `completed_at` 倒序 |
| `getChecklistRun` | `checklistId` | `{checklist:{_id,name,itemCount,items:[{itemId,content,order}]},run:null|{_id,status:'active',items:[{runItemId,content,checked}],checked,total,started_at}}`；重复进入恢复活动轮；模板项供管理面板使用 |
| `getItem` | `taskId` | `{task,routine?,calendar}`；不再返回 scenes |

`getHomeView` 与 `getAllView` 的组内排序口径一致：按计划发生时间升序，明确时刻取 `planned_at`，仅日期取 `planned_date` 当天 00:00（UTC+8）作为排序下界；两者都缺才排最后。发生时间相同时按 `created_at`、`_id` 升序。首页「今天」与全部「今天」、首页「接下来」与全部「明天+更晚」保持同序。

日历能力描述由服务端同一纯函数计算，客户端不自行决定“是否明确/未来”：

```js
calendar: null | {
  mode: 'once' | 'daily',
  title: string,
  startAt: string,             // ISO；once=planned_at；daily=下一个今天/明天计划时刻
  clock: string | null,        // daily 为 'HH:MM'，once 为 null
  routineId?: string           // 仅 daily：本地再次添加标记按日常模板稳定关联
}
```

## taskCrud 写接口

以下写接口均需 `requestId`；除 `createChecklist` 外均需调用方持有并传最新 `revision`。返回值至少包含变化后的实体与新的全局 `revision`。

| action | 请求关键字段 | 成功 data / 语义 |
|---|---|---|
| `commitReview` | `source,items[{clientItemId,content,planned_at,planned_date,time_text,routine,icon_name,emoji,created_by?}]` | `{taskIds,calendarCandidates:[calendar...]}`；去掉 scene/createdSceneIds；新任务不再写场景；仅返回提交时刻已符合条件的事项 |
| `updateItem` | `taskId,revision,patch{content?,planned_at?,planned_date?,time_text?,routine?}` | `{task,routine?,calendar}`；去掉 scene_id；保存后按新值重算日历能力 |
| `toggleRoutine` | `taskId,enabled,revision` | 规则同现状并额外返回 `calendar` |
| `createChecklist` | `name,items[{content}],source:'ai'|'managed'` | `{checklist}`；生成模板与条目 ID，名称 1–20 字、1–100 条、每条 1–120 字 |
| `renameChecklist` | `checklistId,name,revision` | `{checklist}`；活动轮的名称快照同步，已完成记录不变 |
| `deleteChecklist` | `checklistId,revision` | `{deletedChecklistId,deletedActiveRunId|null}`；只删模板和活动轮，已完成记录保留 |
| `addChecklistTemplateItems` | `checklistId,items[{content}],revision` | `{checklist,run?}`；有活动轮时同事务加入其尾部且未勾选 |
| `deleteChecklistTemplateItem` | `checklistId,itemId,revision` | `{checklist,run?}`；至少保留一条模板项；有活动轮时按来源同步移除，本轮不能删模板最后一项 |
| `startChecklistRun` | `checklistId,revision` | `{checklist,run,created}`；已有活动轮原样返回 `created:false`，绝不重置勾选；无活动轮则从模板复制全新未勾选轮 |
| `setChecklistRunItemChecked` | `checklistId,runId,runItemId,checked,revision` | `{run}`；仅活动轮且条目属于该轮；只改本轮 |
| `setChecklistRunItemsChecked` | `checklistId,runId,updates[{runItemId,checked}],revision` | `{run}`；一批 1–100 条目标布尔值，仅活动轮且所有条目属于该轮；重复/未知条目或任一条非法整批拒绝；只改本轮 |
| `supplementChecklistRun` | `checklistId,runId,items[{content}],revision` | `{checklist,run,added:number}`；整批原子加入模板与活动轮，同名文本不自动去重；任何一项超限整批拒绝 |
| `completeChecklistRun` | `checklistId,runId,revision` | `{checklist,record}`；活动轮转 completed，写 completed_at 与最终名称快照，清 activeRunId；0 项已勾也允许结束，之后只读 |
| `recordAiReview` | 脱敏计数/枚举 | 仅供统计；移除场景，增加存清单建议展示/采用/忽略枚举，不接收正文 |

废弃并从白名单/路由删除：`getSceneView`、`getScenes`、`createScene`、`updateScene`、`getSceneMergePreview`、`mergeScene`、`deleteScene`、`reorderScenes`。任务、日常和历史响应不再投影 `scene_id/scene_label_snapshot/sceneLabel`；历史不再接受场景展示逻辑。

## 身份、所有权与可信字段

- 云函数只从可信会话取得 `uid`；每次按 `uid` 读取模板、运行和目标事项，跨用户 ID 一律按不存在处理，不泄露存在性。
- 名称、正文、勾选意图、routine 开关与用户明确选择的时间可由已认证客户端提交；服务端做长度、类型、数量、状态机与归属校验。
- `checkedCount`、`itemCount`、状态、起止时间、活动轮 ID、服务端时钟、日历能力与本地已添加标记不可由客户端写入。
- 清单与运行不包含时间、系统日历事件 ID、事件副本状态或联系人数据。

## 错误码与前端状态映射

新增/明确以下业务码；网络/鉴权/限流沿用现有码。

| code | 触发 | 客户端表现 |
|---|---|---|
| `INVALID_CHECKLIST_NAME` | 名称空、超 20 字、控制字符 | 保留草稿并聚焦名称 |
| `INVALID_CONTENT` | 条目空、超 120 字 | 定位该条，保留输入 |
| `CHECKLIST_FULL` | 新增后超过 100 条 | 保留草稿，提示删减；不部分写入 |
| `CHECKLIST_EMPTY` | 空模板开始核对，或删最后一项 | 阻止动作并说明 |
| `INVALID_STATE` | 已结束/已删除的运行上勾选、补充、结束；模板/日常状态不匹配 | 停止当前写，重读列表或记录 |
| `NOT_FOUND` | ID 不存在、归属不符、模板已删 | 重读清单库；不显示成功 |
| `CONFLICT` | revision 已被其他设备/操作推进 | 保留用户意图，提示已刷新，按最新状态重试或重新点选 |
| `REQUEST_EXPIRED` | 请求戳超过 24h | 为当前新动作生成新 requestId，不自动重放旧意图 |
| `AI_RESPONSE_INVALID` | 模型结构/策略校验失败 | 普通/清单均进入失败态并保留原话；不写库 |
| `AI_UPSTREAM_TIMEOUT/ERROR` | 模型超时/失败 | 保留原话可重试；重试在弱网不确定时防重复计价沿用既有策略 |

## 超时、重试、幂等与部分成功

- 同一写请求网络超时/结果未知：客户端锁定当前草稿/操作，复用同一 `requestId` 重试，不重复点击生成新 ID。写入回执 24h，重放返回首次结果。
- 批量补充、模板批量添加、保存清单草稿全部原子；超过任一条数/字数/上限时不部分成功。
- 勾选单条是独立写；连续点按按顺序提交。为保持反馈轻量可先乐观更新，失败回滚并重读；下一个请求只能使用服务端返回的新 revision。若实现选择等待后更新，必须防止重复点击，不能吞掉最后一次意图。
- 删除清单/结束核对与另一设备的勾选或补充竞争时，由事务顺序决定：先完成的写入有效；后到者收到 `INVALID_STATE/CONFLICT/NOT_FOUND` 后刷新。不得把已结束记录改回活动或把已删模板复活。
- `startChecklistRun` 重复调用是恢复语义；即使携带不同 requestId，已有活动轮也返回同一个，不创建第二轮。`completeChecklistRun` 重放/再次调用对已完成轮只返回只读结果，不改 completed_at。

## 兼容窗口与功能开关

- 本版只保留一套新任务/日历/清单契约，不做场景双读双写，不保留旧 `sceneId` 请求；旧客户端数据不迁移，但已有 tasks/routines 中的场景字段留在数据库不清理。
- 新集合需先建集合、禁读写规则与必要索引，再发布云端与客户端；本契约不授权部署。
- 不加 feature flag 长期维护两套 AI/页面。AI promptVersion 随新结构升级，使旧缓存自然失效；旧缓存结构不得被新客户端解释。
- 清单首版没有时间/日历字段；未来若加入，必须新增契约版本，不得偷偷塞入保留字段或复用 `planned_at`。

