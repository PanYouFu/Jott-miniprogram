# F5 全部待办 — 实现蓝图（P3）

> 日期：2026-11-02 | 状态：已确认（P3） | harness：standard，P3
> 设计标准：同目录 `design.md`；需求简报：`brief.md`
> 架构选择：**务实折中** —— 共享纯逻辑与并发原语，页面状态机各自本地

---

## 1. 实施总览

```
A 共享原语 + F4 迁移
  time / task-group / toggle-queue / bubble-layout
  F4 换共享队列（修 flush/close 竞态）· bubble-grid 扩展（默认行为不变）
        │
        ▼
B 云函数
  getAllTasks · 复合索引 · 控制台验证
        │
        ▼
C F5 列表模式
  页面壳/分组/task-row/完成/撤销/关闭计时
        │
        ▼
D F5 气泡模式
  分段/进度/6+「+N」/空组/锁高展开
        │
        ▼
E 门禁与收尾
  check-f5 · manifest · 文档 · 全量回归
```

| 阶段 | 依赖 | 可独立验证 |
|---|---|---|
| A | 无 | `check-f4` 绿 + F4 真机回归（重点：最后一项后立刻返回） |
| B | 无 | 云控制台调用 `getAllTasks` 返回正确结构 |
| C | A、B | 列表分组、左滑完成、撤销、关闭 |
| D | C | 气泡分组、进度、6+N、恢复 |
| E | 全部 | typecheck + 两套自测 + 真机清单 |

---

## 2. 文件改动总表

### 新增

| 文件 | 作用 |
|---|---|
| `miniprogram/utils/task-group.js` | 分组/排序/徽章/场景标签纯函数 |
| `miniprogram/utils/toggle-queue.js` | 单飞、可 await 的 toggle 同步队列 |
| `miniprogram/utils/bubble-layout.js` | F4/F5 槽位、`computeMetrics`、`assignSlots` |
| `miniprogram/components/task-row/` | 左滑完成行（F5 专用） |
| `miniprogram/pages/all-tasks/`（重写） | 全部待办页面 |
| `scripts/check-f5.js` | 纯逻辑 + 页面状态 + 关闭时机测试 |

### 修改

| 文件 | 改动 |
|---|---|
| `cloudfunctions/taskCrud/index.js` | 新增 `getAllTasks` |
| `miniprogram/utils/time.js` | `startOfLocalDay` / `formatBadgeTime` / `formatClock` |
| `miniprogram/components/bubble-grid/index.{js,wxml,wxss}` | `layout` / `maxVisible` / 溢出气泡 / 回收分配；F4 默认值不变 |
| `miniprogram/pages/scene-checklist/index.js` | 换共享 toggle 队列；`_closeNow` 等 in-flight |
| `miniprogram/components/jott-icon/icons-data.js` | `list` / `circle-dot` |
| `miniprogram/app.json` | 注册 `task-row` |
| `.claude/workflow/manifest.json` | `unit` 串跑两套；`designSource` → F5 design |
| `docs/README.md` | 补 F5 行 |

### 不新增

- 不抽 `undo-bar` 组件（F4 在 `.body` 内绝对定位，F5 固定底部，抽出来要动已验收的 F4 视觉）
- 不新建 `bubble-group` 组件（`bubble-grid` 扩展即可，避免重复测量/槽位代码）
- 不动 `card-flow`、`getRecentTasks`、`getSceneStatus`、首页

---

## 3. Stage A — 共享原语与 F4 迁移

### A1. `utils/time.js`（只增不改）

```js
startOfLocalDay(date = new Date()) -> Date       // 本地零点
formatClock(value) -> 'HH:MM'
formatBadgeTime(remindAt, now = new Date()) -> string
```

`formatBadgeTime` 规则：

| 情况 | 返回 |
|---|---|
| 空 / 非法 | `随时` |
| 本地今天，且 00:00 | `全天` |
| 本地今天 | `HH:MM` |
| 本地昨天 | `昨天 HH:MM` |
| 本地明天 | `明天` / `明天 HH:MM` |
| 2–6 天后 | `周X` |
| ≥7 天 | `M月D日` |
| 更早（非昨天） | `M月D日` |

保留现有 `timestamp` / `formatRemindTime` 不变，避免影响首页与 F4。

### A2. `utils/task-group.js`（纯函数，不依赖 wx）

```js
const GROUP_ORDER = ['today', 'tomorrow', 'later', 'anytime'];

classifyRemind(remindAt, now) -> 'today' | 'tomorrow' | 'later' | 'anytime'
  // 今天含过期（day diff <= 0）；null/非法 -> anytime

sortPending(tasks, now) -> Task[]
  // remind_at 升序（Infinity 最后）→ created_at 升序；anytime 按 created_at

groupPending(tasks, now) -> [{ key, label, items }]
  // 固定 GROUP_ORDER；列表模式只渲染 items.length > 0

filterTodayDone(tasks, now) -> Task[]
sortDone(tasks) -> Task[]            // completed_at 倒序

countPendingByList(pending) -> Map<listId, number>   // 跳过 null

enrichTask(task, { scenes, now }) -> TaskView
  // 追加 iconName / iconEmoji / sceneLabel / badgeText / badgeKind / isDone
  // 以及 groupKey = classifyRemind(task.remind_at, now)
  // done 项的 groupKey 用其原始 remind_at 分组（进度条口径），不用 completed_at
  // scenes = app.globalData.presetScenes；未知或 null -> { name:'随记', icon:'' }
```

所有日期比较用 `startOfLocalDay(now)` 与任务的本地日期，不用 UTC 字符串。

### A3. `utils/toggle-queue.js`（并发原语）

```js
createToggleQueue({
  call,                  // (taskId, status) => Promise<{success}>
  debounce = 800,
  retryDelay = 1500,
}) -> {
  set(taskId, status),               // upsert，最新状态覆盖；重置 debounce
  flush(),                           // 触发/复用一次 drain，返回同一个 Promise
  whenIdle({ timeout = 2500 }),      // 队列清空 -> true；超时 -> false
  hasPending(),
  dispose({ drain = true }),         // 清 timer；drain=true 时做最后一次尽力发送
}
```

关键不变式：

1. **单飞**：drain 进行中再次 `flush()` 返回同一个 Promise，而不是立即 resolve。
2. drain 循环直到队列空；每条成功后才删除，且只有「队列里仍是这个状态」才删。
3. 失败保留条目，页面存活时按 `retryDelay` 重试。
4. `dispose` 之后不再重试；in-flight 请求允许完成。

### A4. `utils/bubble-layout.js`

```js
const LAYOUTS = {
  f4: { width: 670, height: 900, slots: [6 槽] },
  f5: { width: 670, height: 920, slots: [7 槽] },
};

computeMetrics(width, height, unit, layout = 'f4') -> { unit, scale, offsetX, offsetY }
assignSlots(ids, state, { maxVisible = 0, recycle = false }) -> { map, free, ordered }
```

F5 七槽位（left / top，rpx）：

| 槽 | 1 | 2 | 3 | 4 | 5 | 6 | 7（+N） |
|---|---|---|---|---|---|---|---|
| left | 0 | 340 | 170 | 450 | 0 | 340 | 170 |
| top | 10 | 10 | 240 | 250 | 470 | 490 | 700 |

- 直径 220rpx；任意两项圆心距 ≥ 255rpx；悬浮 ±5rpx
- `recycle = false`：F4 的粘性分配（完成不释放）
- `recycle = true`：F5 只看当前可见 id，释放不可见项占用的槽，新项取最小空槽

### A5. F4 迁移（只换内部）

`pages/scene-checklist/index.js`：

| 现在 | 改为 |
|---|---|
| `_syncQueue` / `_syncTimer` / `_syncing` / `_queueToggle` / `_flush` | `this._queue = createToggleQueue(...)` |
| `_closeNow` 里的 `await this._flush(); if (queue.size) return false` | `if (!(await this._queue.whenIdle({ timeout: 2500 }))) return false;` 再 `closeList` |
| `onUnload` 的 `_flush()` | `this._queue.dispose({ drain: true })` 后 `_maybeClose()` |
| `_unloaded` 控制重试 | 由队列 `dispose` 接管 |

行为不变：F4 仍然只在离开页面/全完成时关闭，没有 3 秒自动关闭。

**回归重点**：最后一项完成后 800ms 内点返回 → `closeList` 必须真的发出，首页显示「空」。

### A6. `bubble-grid` 扩展（F4 默认行为不变）

新增 properties：

```js
maxVisible: { type: Number, value: 0 },   // 0 = 不限制（F4）
layout:     { type: String, value: 'f4' },
overflowLabel: { type: String, value: '' },
```

- 可见集合：`maxVisible > 0 ? items.slice(0, maxVisible) : items`
- 溢出：`items.length > maxVisible` 时追加合成项
  `{ _id: '__overflow__', more: true, count: items.length - maxVisible }`，固定在槽位 `maxVisible`
- 点击合成项 → `triggerEvent('overflowtap')`，不播放 leaving 动画；真实项 → 原 `complete`
- 画布高度按 layout 渲染（F4 900rpx / F5 920rpx），用内联 style 或 layout class
- `layout` 变化时重新测量
- 分配：F4 用 `recycle:false`（粘性），F5 用 `recycle:true`
- 保留导出 `{ SLOTS, computeMetrics }`，新增 `LAYOUTS`，保证 `check-f4.js` 不改也能跑

### Stage A 验证

1. `node scripts/check-f4.js` 全绿（槽位几何 + 缩放边界）
2. 新增 F4 竞态回归：模拟 in-flight flush 时调用 `_closeNow`，断言 `closeList` 在 toggle 完成后才调用
3. 真机 F4：完成最后一项 → 立刻返回 → 首页「空」；气泡/卡片/庆典/恢复原槽位不回归

---

## 4. Stage B — 云函数 `getAllTasks`

### B1. Action

```js
case 'getAllTasks':
  return await getAllTasks(event, openid, db);
```

### B2. 实现

```js
async function getAllTasks({ limit = 100, skip = 0, todayStart }, openid, db) {
  const today = new Date(todayStart);
  if (!todayStart || isNaN(today.getTime())) {
    return { success: false, error: '缺少或非法参数: todayStart' };
  }

  const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 100);
  const safeSkip = Math.max(0, Number(skip) || 0);

  const res = await db.collection('tasks')
    .where(_.or([
      { _openid: openid, list_closed_at: null, status: 'pending' },
      { _openid: openid, list_closed_at: null, status: 'done',
        completed_at: _.gte(today) },
    ]))
    .orderBy('created_at', 'desc')
    .skip(safeSkip)
    .limit(safeLimit)
    .get();

  const doneRes = await db.collection('tasks')
    .where({
      _openid: openid, list_closed_at: null, status: 'done',
      completed_at: _.gte(today),
    })
    .count();

  return {
    success: true,
    tasks: res.data,
    hasMore: res.data.length === safeLimit,
    todayDoneCount: doneRes.total,
  };
}
```

要点：

- **不加 `list_id: _.neq(null)`**：零散待办要进来
- `todayStart` 由客户端传本地零点 ISO（带偏移），服务端转 `Date` 再 `_.gte`
- `hasMore` 用 `length === limit`；接受多一次空请求
- `todayDoneCount` 单独 `count()`，不受分页影响
- 客户端拿到后仍按本地日期二次过滤 done

### B3. 索引（云开发控制台手动建）

```
tasks: _openid asc, list_closed_at asc, status asc, created_at desc
tasks: _openid asc, list_closed_at asc, status asc, completed_at desc, created_at desc
```

### Stage B 验证

在云开发控制台用测试账号验证：

1. 只有 pending → 返回 pending，`hasMore:false`
2. 今天完成 + 昨天完成 → 只返回今天的 done
3. 零散任务（`list_id:null`）→ 出现在结果里
4. 已关闭清单的任务 → 不出现
5. `skip=0` 与 `skip=100` 不重复、不漏

---

## 5. Stage C — 列表模式

### C1. 页面状态

```js
data: {
  statusBarHeight,
  loading, loadError,
  mode: 'list',              // list | bubble
  groups: [],                // 4 组，含 items/count
  visibleGroups: [],         // items.length > 0
  done: [], doneCount: 0, doneExpanded: false, bodyLockHeight: 0,
  undoVisible: false, undoText: '',
  empty: false,
  hasMore: false, loadingMore: false,
}
```

实例字段：

```js
_rawPending: [], _rawDone: [], _rawFetched: 0,
_queue: createToggleQueue(...),
_armed: new Map(),       // listId -> timer
_closing: new Set(),     // listId
_undoTimer, _undoTaskId,
_loadedOnce, _dayKey, _unloaded
```

### C2. `load(skip = 0)`

```
const todayStart = new Date(y, m, d).toISOString();
callFunction('taskCrud', { action:'getAllTasks', limit:100, skip, todayStart })
  ├─ 失败 → loadError + 重试
  └─ 成功
       tasks = 按 _id 去重（skip>0 时追加）
       _rawPending = tasks.filter(status==='pending')
       _rawDone = filterTodayDone(tasks.filter(done))   // 客户端本地日过滤
       _rawFetched = skip + tasks.length
       _todayDoneCount = result.todayDoneCount || 0
       hasMore = result.hasMore
       _recompute()
```

`_recompute()`：

```
const now = new Date();
const scenes = getApp().globalData.presetScenes;
groups = groupPending(_rawPending.map(t => enrichTask(t, { scenes, now })), now)
done = sortDone(_rawDone.map(t => enrichTask(t, { scenes, now })))
activeGroup 保持不变；首次加载时取第一个非空组
activeItems = groups[activeGroup].items
activeDone = done.filter(t => t.groupKey === activeGroup).length
activeTotal = activeItems.length + activeDone
empty = !_rawPending.length && !done.length
doneCount = hasMore ? Math.max(done.length, _todayDoneCount) : done.length
setData({ groups, visibleGroups, done, doneCount, empty, hasMore, ... })
```

### C3. `task-row` 组件

```js
properties: { task: Object, disabled: Boolean }
events:     complete { taskId }
```

- 行根节点 `bindtouchstart/move/end`
- 纵向意图优先：`Math.abs(dy) > Math.abs(dx) && Math.abs(dx) < 12` 时不动
- 只允许左滑：`dx = Math.min(0, Math.max(-200, dx))`
- 阈值 100px：达到 → 震动 → 250ms 飞出 → `complete`；未达到 → 200ms 回弹
- 右侧固定 96rpx 动作区：主色浅底 + 「完成」文字
- 点击行不绑定动作（F6 再加详情）
- `styleIsolation: 'apply-shared'`；不 `catchtouchmove`，保证页面可纵向滚动

行内容由页面 `enrichTask` 预计算：

```
[task.iconName ? <jott-icon> : task.iconEmoji]  content
[sceneLabel 药丸]  [badgeText 徽章]
```

### C4. 完成 / 恢复 / 撤销

```
onComplete({ detail:{ taskId } }):
  task = _rawPending.find
  listId = task.list_id
  remaining = countPendingByList(_rawPending).get(listId) || 0
  _rawPending 移除；_rawDone.unshift({ ...task, status:'done', completed_at: now })
  _recompute()
  _showUndo(task)               // 3s
  _queue.set(taskId, 'done')
  if (listId && remaining === 1 && !hasMore) _armClose(listId)

onRestore(taskId) / onUndo():
  if (_closing.has(listId)) { toast('正在归档'); return; }
  _cancelClose(listId)
  _rawDone 移除；_rawPending.push({ ...task, status:'pending', completed_at:null })
  _recompute()；bubble 模式下切到该任务所属组
  _queue.set(taskId, 'pending')
```

**关闭计时**：

```
_armClose(listId):
  if (_armed.has(listId)) return
  _armed.set(listId, setTimeout(() => _finalizeClose(listId), 3100))
  // 3100 = 撤销条 3000 + 100ms 缓冲

_cancelClose(listId):
  clearTimeout(_armed.get(listId)); _armed.delete(listId)

_finalizeClose(listId):
  _armed.delete(listId); _closing.add(listId)
  try:
    if (!(await _queue.whenIdle({ timeout: 2500 }))) return   // 留待下次场景页兜底
    if (_queue.hasPending()) return
    const ok = await closeList(listId)
    if (ok) _pruneList(listId)
  finally: _closing.delete(listId)

_pruneList(listId):
  _rawPending/_rawDone 移除该 list 的任务
  _recompute()；若撤销条指向被移除任务则隐藏
```

- `hasMore` 为 true 时**不自动关闭**（看不到全部 pending，服务端会拒绝，交给场景页兜底）
- 关闭失败：不 prune，行仍可恢复；下次进场景页兜底
- 恢复落在关闭进行中：toast「正在归档」，不硬改状态

### C5. 生命周期

| 钩子 | 动作 |
|---|---|
| `onLoad` | 读 `jott:f5:mode`（默认 list）、初始化队列、`load()` |
| `onShow` | 非首次且本地日期变了 → `load()`；否则保持（不打断撤销/关闭计时） |
| `onHide` | `_queue.flush()`（只同步，不关闭，保留 3 秒撤销窗口） |
| `onUnload` | 清撤销/计时器；**先取 `armedIds = [..._armed.keys()]`**；`_queue.dispose({drain:true})`；对 `armedIds` 逐个立即 `_finalizeClose`（尽力而为） |

### C6. 已完成区

- 只在 `done.length > 0` 出现；标题「已完成 N 项 ⌄」
- 列表模式：直接向下展开，页面滚动（不需要锁高）；页面底部留 160rpx 空白，避免撤销条盖住最后一行
- 行：完成图标 + 删除线内容 + `formatClock(completed_at)`；点击恢复
- 空状态：`empty` 为 true 时显示「还没有待办」+「回首页记一下」（有页面栈用 `navigateBack`，否则 `reLaunch` 到首页）；只有 done 时显示「今天都处理完了」+ 折叠区

撤销条：页面底部固定，3 秒自动消失；`_showUndo(task)` 记录 `_undoTaskId`，第二次完成会替换。实现与 F4 相同，但状态属于 F5 页面。

### Stage C 验证

- 四个分组正确（过期归今天、无时间归随时、非空组才显示）
- 左滑出现「完成」，达阈值完成并进入已完成区
- 撤销条 3 秒；恢复回到原分组
- 完成某清单最后一项：3 秒内撤销 → 清单不关；不动 → 3.1 秒后关闭并 prune
- 离开页面：待关闭清单立即关闭
- 点击行无跳转
- 页面可纵向滚动，左滑不与滚动打架

---

## 6. Stage D — 气泡模式

### D1. 结构

```
固定 100vh flex column：
  header（返回 + 标题 + 切视图）
  进度条（今日进度 + {done}/{total} 已完成）
  4 段 tab（今天/明天/更晚/随时）
  bubble-grid（host flex:1；layout=f5，maxVisible=6）
  已完成折叠区（展开时锁主体高度 + 页面滚动）
```

页面 class 按模式切换：列表模式普通文档流；气泡模式 `page-fixed`（`height:100vh; overflow:hidden`）；气泡模式展开已完成时追加 `page-scroll`（`height:auto; min-height:100vh; overflow:visible`）+ `bodyLockHeight`。

- 默认 tab：第一个非空组；切换 tab 自增 `bubbleVersion`
- `bubble-grid` 用法：`items="{{activeItems}}" layout="f5" max-visible="6" version="{{bubbleVersion}}"`，监听 `complete` / `overflowtap`
- 进度：该组 `done`（今天完成且 remind 归该组）/ `total`（pending + done）
- 空组：「这一组还没有待办」，不自动跳组
- 点「+N」→ 切列表模式
- 模式偏好 `jott:f5:mode`；切回气泡时重新测量

### D2. 气泡完成后的槽位回收

- `bubble-grid` 用 `recycle:true`：可见集合为前 6 项；完成一项后第 7 项提升，占用被释放的槽
- 幸存气泡不移动；`+N` 固定在槽位 7
- 恢复时若目标槽已被提升项占用，按自由槽重新分配（允许位置变化）
- 切 tab / 切模式 / 重新加载：`bubbleVersion++`，重置分配

### D3. 已完成区

- 与列表模式同一份 `done`
- 展开：锁 `.body` 高度 + `page-scroll`（复用 F4 的 `bodyLockHeight` 方案），收起滚回顶部

### Stage D 验证

- 4 段切换、默认第一个非空组
- 进度 `done/total` 正确（done 按其 remind 分组，不按完成时间分组）
- 点气泡完成 → 撤销 → 恢复回原组
- >6 项：6 + 「+N」；完成后第 7 项提升、无重叠
- 空组提示、全部为空状态
- 展开已完成时上方气泡不位移

---

## 7. Stage E — 门禁、测试、文档

### E1. `scripts/check-f5.js`

纯逻辑：

1. `classifyRemind`：过期→today，明天/后天/7 天后/随时/非法
2. `groupPending`：分组顺序、非空过滤、组内排序
3. `filterTodayDone` / `sortDone`：只今天、倒序
4. `formatBadgeTime`：00:00 全天、今天、昨天、周X、M月D日、随时
5. `bubble-layout`：F5 7 槽在界内、两两圆心距 ≥255、920/800/670/560 缩放边界、分配不重复
6. `toggle-queue`：合并 done→pending、并发 `flush()` 返回同一 Promise、失败重试、`whenIdle` 超时、`dispose` drain

页面/关闭逻辑（stub `wx.cloud.callFunction`）：

7. 完成最后一项 → `_armClose`；恢复 → cancel；3.1s → closeList → prune
8. 零散任务（`list_id:null`）永不 arm
9. `hasMore` 时不 arm
10. 关闭失败不 prune

### E2. F4 回归测试

在 `scripts/check-f4.js` 增加：

- 用延迟 Promise 模拟 in-flight flush，调用 `_closeNow`，断言 `closeList` 在 toggle resolve 之后才调用
- 该用例在当前代码上应失败，修复后通过

### E3. manifest / 文档

```json
"unit": "node scripts/check-f4.js && node scripts/check-f5.js",
"designSource": "docs/history/features/f5-all-tasks/design.md"
```

- `docs/README.md` 增加 F5 行
- `app.json` 注册 `task-row`
- 图标新增 `list` / `circle-dot`；切换按钮显示**目标模式**（列表模式显示气泡图标，反之亦然）

---

## 8. 关键数据流

### 完成 → 撤销 → 关闭

```
task-row swipe / bubble tap
  └─ complete { taskId }
        ├─ _rawPending 移除，_rawDone 头部插入
        ├─ _recompute（分组/进度/空状态）
        ├─ showUndo 3s
        ├─ queue.set(taskId,'done')
        └─ 该 list 最后一项？ → _armClose(listId) [3100ms]
              ├─ 期间撤销 → _cancelClose
              └─ 到期 → whenIdle → closeList → _pruneList
```

### 加载更多

```
onLoadMore
  └─ await queue.flush()        // 先让服务端追上乐观状态
        └─ getAllTasks({ skip: _rawFetched })
              └─ 按 _id 去重追加 → _recompute
```

---

## 9. 风险与对策

| 风险 | 对策 |
|---|---|
| F4 刚验收，单元测试覆盖低，共享队列迁移可能回归 | 只换内部、不改 data/事件/WXML；`check-f4` + 一条竞态回归 + F4 真机走查 |
| `_.or` / 复合索引在云环境不可用 | 第一天在控制台验证；失败则回退两段查询再合并（仍保持客户端分组） |
| 左滑与页面纵向滚动冲突 | 复制 `ai-result` 的轴向意图判断；不 `catchtouchmove`；真机验证 |
| 关闭与恢复在 3 秒边界竞争 | 3100ms 缓冲 + `_closing` 防护 + 服务端 pending 校验；关闭失败不 prune |
| `hasMore` 时误判「最后一项」 | `hasMore` 为真不 arm；服务端拒绝关闭作为兜底 |
| 分页与乐观更新冲突 | 加载更多前 flush；按 `_id` 去重 |
| 恢复已关闭清单的行 | 关闭成功后立即 prune；`_closing` 期间禁止恢复 |
| 页面卸载后 `setData` | `_unloaded` 守卫所有异步回调 |
| 时区/跨零点 | 客户端传本地零点 ISO；客户端二次过滤；`onShow` 检测日期变化重载 |
| 气泡槽位复用导致重叠 | `recycle:true` 只对可见 id 分配；`+N` 固定槽 7；几何断言 |

---

## 10. P4 实施顺序（工作单元）

| # | 工作单元 | 产出 | 完成判据 |
|---|---|---|---|
| 1 | 纯工具 | `task-group.js`、`time.js` 增补 | `node --check` + 纯函数测试 |
| 2 | 共享队列 | `toggle-queue.js` | 单飞/重试/超时测试通过 |
| 3 | F4 迁移 | 队列接入 + `_closeNow` 等 in-flight | `check-f4` 绿 + 竞态用例通过 |
| 4 | 气泡布局 | `bubble-layout.js` + `bubble-grid` 扩展 | F4 默认行为不变；F5 几何测试通过 |
| 5 | 云函数 | `getAllTasks` + 索引 | 控制台 5 条验证用例通过 |
| 6 | `task-row` + 页面壳 | 列表加载/分组/空状态 | 真机：分组与滚动正确 |
| 7 | 完成/撤销/关闭 | 队列 + 计时 + prune | 真机：最后一项 3.1s 关闭、撤销取消 |
| 8 | 气泡模式 | tab/进度/6+N/锁高展开 | 真机：恢复/提升/空组 |
| 9 | 分页与收尾 | load more + manifest + docs | `check-f4` + `check-f5` + typecheck 全绿 |

---

## 11. P3 验收（请确认）

- [ ] 文件改动清单与实际工程结构一致（无 `bubble-group`/`undo-bar` 新组件）
- [ ] `getAllTasks` 契约、分页、`todayStart` 语义符合 `design.md` §5
- [ ] F4 只换内部，data/事件/WXML 结构不变
- [ ] 关闭计时按 `listId` 独立，撤销可取消，关闭失败不 prune
- [ ] 气泡 7 槽位与回收规则可以直接照写
- [ ] 实施顺序每一步都能独立验证

确认后 `state.sh advance f5-all-tasks P3`，进入 P4 实施。
