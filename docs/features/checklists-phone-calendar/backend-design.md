# checklists-phone-calendar — 后端数据与信任设计（F2）

> 状态：F2 设计已确认。Slice 1 已提交；Slice 2 清单/去场景服务端已本地实现并通过门禁，等待用户真机确认，未部署。清单首版无时间/日历状态；手机日历不新增任何云端持久化；普通事项图标/emoji 保留。

## 数据模型与约束

### 1. 新增 `checklists`（清单模板）

```js
{
  _id: string,                       // 服务端随机 ID
  uid: string,                       // 可信会话归属
  name: string,                      // trim 后 1–20 Unicode 字符，无控制/换行
  items: [{
    itemId: string,                  // 服务端随机；模板内唯一且稳定
    content: string,                 // trim 后 1–120 Unicode 字符
    order: number                    // 0..n-1；仅追加/删除后重排，不做拖拽
  }],
  activeRunId: string | null,        // 同一清单最多一个活动轮
  source: 'ai' | 'managed',          // 创建来源，仅供审计，不对外展示
  created_at: Date,
  updated_at: Date
}
```

- 最多 100 项；允许重名清单，不要求名称唯一。列表按 `created_at desc, _id desc`，或明确把进行中的排前；排序为展示细节，不改数据。
- 模板不含 `planned_at/planned_date/time_text`，不存图标、数量、库存或日历标记。

### 2. 新增 `checklist_runs`（一次核对）

```js
{
  _id: string,                       // 服务端随机 runId
  uid: string,
  checklistId: string,               // 来源模板 ID；仅用于回溯，不要求模板仍存在
  checklistName: string,             // 名称快照；活动时随改名同步，完成后冻结
  items: [{
    runItemId: string,               // 服务端随机；每次新轮全部重新生成
    templateItemId: string,          // 来源模板项 ID，用于活动期间同步增删
    content: string,                 // 本轮独立副本；1–120 字
    checked: boolean                 // 生成为 false；勾选仅影响本轮
  }],
  status: 'active' | 'completed',
  started_at: Date,
  completed_at: Date | null,
  updated_at: Date
}
```

- 新建轮时复制全部模板项，全部 `checked:false`；不复制上一轮任何状态。首版无时间，因此不讨论时间继承。
- 完成时保留整份列表、勾选与名称快照；之后不可变，不因模板改名、条目变更或删除而改变。
- `templateItemId` 允许活动轮与模板同步定位；已完成历史不再用该关联查询模板，所以模板删除后快照仍完整。
- 模板最多 100 项，因此单轮不超过 100 项；文档在事务容量内。实测若接近容量上限触发 `TRANSACTION_TOO_LARGE`，降级阈值而非静默丢项。

### 3. 既有集合的最小增量

- `tasks` 仅对普通事项新增可选展示字段：`planned_date:'YYYY-MM-DD'|null`、`time_text:string|null`。`planned_at` 只表示明确的日期+时刻，不再承载日期-only 或模糊时间。旧任务缺字段按 null 读取，无需回填。
- `routines` 不新增时间字段：继续用 `planned_time:'HH:MM'|null`。只有非空合法钟点才具备日常日历能力。
- `scenes` 集合、tasks/routines 上旧 `scene_id/scene_label_snapshot` 数据全部原地保留、停止业务读写。注销仍清理 `scenes`，数据库禁读写规则继续保留，避免旧集合裸奔。
- `interaction_operations` 复用同一 user head、revision 和 receipt；无需新集合。
- `behavior_logs` 新增不涉正文的建议展示/采用枚举统计；不改现有脱敏原则。

### 4. 客户端本地日历标记（不属于云端模型）

- 单机本地存储一份按 uid 隔离的轻量映射；一次性事项键为 `once:<taskId>`，日常键为 `daily:<routineId>`，值为成功时刻毫秒。
- 只在系统 API 成功回调后写入；不存标题、时间快照、系统事件 ID 或权限状态；不上传/同步，不参与业务接口成功判定。
- 标记缺失只影响按钮显示“添加”或“再次添加”，不影响事项、清单或历史正确性。注销/清缓存丢失标记是无害降级。

## 鉴权与隐私

- 新 action 全部走现有云函数可信会话鉴权，归属只从会话取 uid。读取按 uid + 资源 ID 查询，找不到与他人资源统一 `NOT_FOUND`。
- 客户端字段白名单在 action schema 显式声明。`status/checked/total/checkedCount/activeRunId/completed_at/uid` 等派生或服务端状态不接受客户端输入。
- 正文字段只进入业务集合与必要事务；AI 日志/行为统计不记录正文、清单名称、提示原因全文或系统日历内容。
- 站内隐私说明与微信后台隐私保护指引在发布前披露：主动点击时调用系统日历写入一条本机事件，Jott 不读取、不修改、不删除系统事件，不保存日历 ID，不上传联系人或事件。隐私文本与配置属发布前检查，不在本轮假装已生效。

## 事务、并发、幂等与重试

复用 `shared/interaction/operations.js` 的 `write(options,uid,event,names,reduce)`，并随现有 vendor 同步到 `taskCrud`；清单领域纯逻辑独立模块，不依赖数据库：

```text
cloudfunctions/taskCrud/
  checklists.js                 模板/运行纯规则与视图派生
  checklist-actions.js          action 校验、snapshot、write/change 路由
  calendar-capability.js        由任务/日常/服务端 now 派生能力描述
  calendar-capability.test?     由 scripts/check-*.js 覆盖，保持仓库无 npm 测试框架风格
```

具体不变量：

1. **创建**：校验名称与 1–100 条内容，生成确定性顺序与随机 ID；一份模板一次事务写入。客户端重试同一 requestId 返回原模板。
2. **改名**：只改模板 name/updated_at；若活动轮存在，同事务更新该轮 `checklistName`；已完成轮不扫描、不改写。
3. **删清单**：同事务删除模板与 `activeRunId` 指向的活动轮（若有）；不扫描/不删除 completed runs。返回被删活动轮 ID 供页面退出。若活动轮已先完成，删除看到 `activeRunId:null`，已完成记录自然保留。
4. **模板增项**：校验整批后追加到模板尾部；有活动轮时以新 runItemId + 对应 templateItemId 同步追加到活动轮末尾，`checked:false`。总数超 100 整批 `CHECKLIST_FULL`。
5. **模板删项**：模板至少保留一项；活动轮存在时按 `templateItemId` 移除对应条目并保持其余勾选/顺序。已完成轮不可变。若条目不存在，重复删除按当前状态返回或 `NOT_FOUND`，由实现选定一种并测试，不能误删其他项。
6. **开始/恢复**：template.activeRunId 非空且对应 active run 存在时直接返回它；即使不同 requestId 也不创建第二轮。否则检查模板非空，生成新 run、所有新 ID、全未勾选，写 activeRunId，同事务完成。两个并发开始由同一 head revision 串行化，后到事务重读后恢复先创建的轮。
7. **勾选/取消**：客户端连续点按先即时更新本地，再约 300ms 合并调用 `setChecklistRunItemsChecked`，一批 1–100 条 `updates[{runItemId,checked}]` 在一次事务中写完。只接受 active run；每个目标 runItemId 必须属于本轮且不得重复，设置布尔目标值而非盲取反，所以同一 requestId 重放是幂等的；任何一条非法整批不写、不触碰模板。返回最新 run 与 revision。旧单条 `setChecklistRunItemChecked` 保留兼容。
8. **补充**：只接受 active run；整批校验/限额后，为每条生成新模板项和新轮条目，同时追加到两处、round.checked:false。任一项非法或合并后超 100 则整批不写。模板/轮任一状态变化后 revision 冲突由客户端重读；已结束轮返回 `INVALID_STATE`。
9. **完成**：只接受 active run；写 completed_at、当前 checklistName 快照、置 completed；同事务清模板 activeRunId。0/N 也允许。重放同 requestId 返回原记录；不同请求再次完成已完成轮返回同一只读记录，不改时间。
10. **历史**：只查询当前 uid 的 completed runs，按 completed_at desc, _id desc；不 join 模板，删除清单不影响展示和详情。读取 active run 不进入历史。
11. **清单列表**：`getChecklists` 读取当前 uid 的模板与运行，为每份模板关联活动轮和最近一次 completed run（`completed_at` 最新；相同时 `_id` 大者优先），返回 `lastCompletedRun{runId,checked,total,completed_at}`。顺序固定为进行中→从未开始→已完成；已完成组按最近 `completed_at` 倒序，其余沿用创建时间倒序与 `_id` 稳定排序。活动轮存在时仍以活动轮状态为准。

现有 `write` 以整用户 revision 做冲突检测并在外层最多重读 4 次。清单写入只为涉及的模板/运行构造 snapshot 名（如 `[['checklists',{_id:checklistId}],['checklist_runs',{_id:runId}]]`），避免每次扫描全部任务；但 `persist` 的 before 集合必须含所有将改文档、新增 run 也要保证未存在。若单用户写入竞争超过现有重试次数，返回 `CONFLICT`，客户端重读后根据当前状态恢复。

## 日历能力与系统边界（纯逻辑，不落库）

服务端只计算“此刻是否可发送、发什么形状”，不调用系统 API，也不记录是否添加。

### 一次性事项 `mode:'once'`

- 条件：`kind:'oneoff' && status:'pending' && planned_at 是合法 Date && planned_at > now`。仅 `planned_date` 或 `time_text` 不算。
- 输出 title=content、startAt=planned_at。编辑后重新判定；过期后接口自然返回 null。客户端点击前核对 startAt 仍晚于本机当前时刻，已过期则提示刷新详情并隐藏。
- 完成/删除后不再提供返回对象；后端不发出“请取消”事件。

### 日常 `mode:'daily'`

- 条件：`task.kind==='routine' && task.status==='pending' && task.occurrence_date===今天(UTC+8)`，对应 routine 存在、active 且 `planned_time` 合法。无时刻不提供。
- 下一次开始时间按服务端 now：若今天日期 + planned_time 严格晚于 now，用今天；否则用明天（UTC+8）。输出 title=content、startAt=该 ISO、clock=HH:MM。
- 客户端调用按天重复系统日历并开启到点提醒。系统副本会在本机继续重复；用户后来停用/删除 Jott 日常不会自动删除系统副本，这是“发送副本”的已知边界，不追加警告。
- 若今天实例关闭日常后变 oneoff，则按一次性规则判断（保留今天计划时刻）；若已到未来时刻可普通添加，否则不显示。若模板禁用但今天实例仍 routine 的历史边界按现有状态机，只对可操作 pending 输出。

### 能力输出与一致时点

- `commitReview` 在写入成功的同一服务端时刻返回 `calendarCandidates`，只包含新任务中 pending、未来、明确的条目。客户端只展示这些，不自行从原始草稿推断。
- `getItem/updateItem/toggleRoutine` 用同一 helper 重算，避免三个入口阈值不一致。时间字段与 routine 状态只在服务端被确认后出现在响应里。
- 开发者工具内置 lib.wx.api.d.ts 已核对：startTime 为 Unix 秒、alarmOffset 为秒、两接口最低 2.15.0；适配层用 repeatInterval:'day'，不传 endTime。真机回调、实际提醒和勿扰边界仍待实机验证。

## 迁移、备份与回滚

- 仅新建 `checklists`、`checklist_runs` 两集合，为既有集合增加可选 null 字段；不批量回填、不修改/删除旧场景数据。上线前备份不是数据迁移必需，但建集合/规则/索引按发布手册记录回读。
- 发布顺序：创建两集合并应用 `read:false/write:false` 规则与候选索引 → 部署 `parseUserInput`、`taskCrud`、`userAccount`（含注销清理）→ 验证 → 发布新客户端。只部署一端可能使旧客户端请求场景参数被拒，因此必须按获授权的协调窗口上线，不以双写掩盖。
- 回滚应用代码不删除新集合/旧数据；新集合未参与旧功能计算，可保留。若回滚到仍依赖场景的旧代码，之前停止更新的场景字段会使旧展示不完整；因此回滚仅作故障止血，重新上线新版本后继续。不得以迁移脚本恢复旧场景语义。

## 外部依赖、配额与可观测性

- AI 仍为同一次 DeepSeek 调用；建议判断不新增调用次数/延迟，不改变现有令牌上限预算多少，新增字段很小。清单模式同样计入现有用户/全站次数与字符配额。
- 新 action 无需付费能力或第三方服务；系统日历仅在客户端直接写本机。无云函数定时任务、推送、云数据库日历集合。
- 日志：沿用 uid 哈希、状态、缓存、令牌计数；不输出名称/条目。建议统计仅在用户明确保存普通结果或清单草稿后记一次脱敏结果：建议是否展示、选择普通保存/转清单保存；关闭弹层未保存不强制上报，不能把未保存当负反馈。
- 监控/验收：AI 建议可人工离线抽检常见正负样本，观察展示后转清单采用率与用户忽略后是否仍正常保存；没有正文日志，无法云端回放原句，样本评估使用脱敏构造集，不使用真实用户内容。
- 发布前测试新增/更新：AI 策略（时间不补造、建议闸门、三模式）、清单纯逻辑（模板/轮不变量、50+ 并发边界替身）、taskCrud 路由/鉴权替身、注销清理、数据库规则清单、客户端日历适配/本地标记/页面替身。真机不足时只能标 verified，不标 released。

