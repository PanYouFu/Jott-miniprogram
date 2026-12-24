# Jott Interaction v2 — Slice 01 逐任务执行计划

> 本文记录首轮执行过程，以下旧路径和代码片段仅用于追溯。后续开发请使用[当前业务模块表](../../phase1/features/07-交互v2数据契约.md#1-边界声明)和 `scripts/check-interaction-v2.js` 中的实际导入方式。

> **For agentic workers:** 按本文任务顺序内联执行；每个任务先让测试失败，再实现最小领域逻辑并复跑。每完成一项勾选对应步骤。

**Goal:** 用纯函数、无头测试和一份冻结的数据契约锁定 Jott 交互重构 v2 的领域规则，为 Slice 02 云函数实现提供唯一语义来源。

**Architecture:** `cloudfunctions/taskCrud/domain-v2.js` 负责场景、一次性事项、日常物化/转换、完成撤销、历史与全部读模型；`cloudfunctions/remind/domain-v2.js` 独立负责 UTC+8 单次日回看预约、空数据保留、一次授权一次发送与日志；两者不依赖云数据库且不互相 `require`，保证各云函数可独立部署。`scripts/check-interaction-v2.js` 是统一无头检查入口，并接入 `.claude/workflow/manifest.json` 的 `unit` 门禁。

**Tech Stack:** Node.js 原生 `assert` / `path`、CommonJS、Jott 云函数纯逻辑模块、Markdown 数据合同、现有 `gates.sh` 工作流。

---

## 范围预算

**允许修改/新增：**
- 新增：`docs/phase1/features/07-交互v2数据契约.md`
- 修改：`docs/phase1/features/06-数据模型与横切逻辑.md`（仅增加 v2 合同入口与新旧边界说明）
- 新增：`cloudfunctions/taskCrud/domain-v2.js`
- 新增：`cloudfunctions/remind/domain-v2.js`
- 新增：`scripts/check-interaction-v2.js`
- 修改：`.claude/workflow/manifest.json`（仅把新检查脚本加入 `unit`）

**明确不做：**
- 不改任何 `miniprogram/pages/`、组件、`runtime.js`、`index.js`、旧 prompt 或旧提醒实现。
- 不创建/修改云端集合、规则文件、索引或数据，不部署、不迁移。
- 不在 Slice 01 实现 `commitReview` 的持久化；只冻结它的接口合同，具体实现留给 Slice 02。
- 不做旧 `list_id/list_closed_at`、固定场景、7 天历史、三档提醒的兼容层。

**停止并询问条件：**
- 需要改变已冻结的产品语义、手势、权限、数据保留或部署顺序。
- 需要新增依赖、云资源、页面或超出上述文件集的改动。

---

### Task 1: 冻结 v2 数据合同并建立失败测试入口

**Files:**
- Create: `docs/phase1/features/07-交互v2数据契约.md`
- Modify: `docs/phase1/features/06-数据模型与横切逻辑.md`
- Create: `scripts/check-interaction-v2.js`

- [x] **Step 1: 写 v2 数据合同**

`07-交互v2数据契约.md` 必须包含以下确定内容：

1. 状态声明：本文是 Slice 01 冻结的 v2 目标合同；旧数据不兼容，旧代码在 Slice 02–06 逐个替换。
2. 五集合字段表：
   - `scenes`: `_id, uid, name, icon, order, origin:'manual'|'ai', created_at, updated_at`
   - `tasks`: `_id, uid, content, icon_name, emoji, scene_id, scene_label_snapshot, planned_at, status:'pending'|'done', created_by:'manual'|'ai'|'routine', created_at, completed_at, kind:'oneoff'|'routine', routine_id, occurrence_date`
   - `routines`: `_id, uid, content, icon_name, emoji, scene_id, scene_label_snapshot, planned_time:'HH:MM'|null, active, created_at, updated_at`
   - `daily_review_settings`: `_id=uid, uid, time:'HH:MM', timezone:'UTC+8', reserved, reserved_at, next_at, last_sent_at, last_error, updated_at`
   - `daily_review_logs`: `_id=YYYY-MM-DD_uid, uid, date, status:'sent'|'empty'|'failed', task_count, summary, sent_at, error_code, error, created_at, updated_at`
3. 时间合同：业务自然日固定 UTC+8；`planned_at/next_at/completed_at` 存绝对时间；`planned_time` 为 UTC+8 墙上时间；日常实例 `_id` 确定性等于 `routine_<routine_id>_<occurrence_date>`。
4. 权限与索引声明：五集合客户端均不可直接读写，仅云函数管理权限；列出查询索引建议，但不宣称已创建。日常去重依赖确定性 `_id`，`(uid, routine_id, occurrence_date)` 唯一/稀疏索引作为 Slice 02 控制台确认项。
5. 领域规则：
   - 完成只写 `status:'done'` 与 `completed_at`；历史视图以 `undoTaskId` 排除当前仍在 3 秒窗口内的最近一条，不引入第二套完成状态。
   - 3 秒边界：`elapsed < 3000` 可撤销且隐藏于历史；`elapsed >= 3000` 不可撤销且进入历史；撤销栈换到新事项时，前一条立即历史可见。
   - 日常：只生成 active 模板的当天实例；完成只结束当天；次日只生成新实例；关闭重复只把今天 pending 实例转 `oneoff`；删除删除模板与当前实例；编辑内容/计划时间/场景同步模板与今天未完成实例。
   - 场景：改名更新所有引用；合并迁移引用到目标；删除时 pending 迁移到目标或 `null`，历史保留原 `scene_label_snapshot`；排序必须是完整且不重复的当前场景集合。
   - 全部视图：只展示 pending；分组 `以往 / 今天 / 明天 / 更晚 / 随时`；无时间归随时；日常当前实例即使无计划时间也归今天；旧自然日遗留日常 pending 不进入当前池。
   - `x/y`：每组 `x = 当前 UTC+8 自然日已完成的同组事项数`，`y = x + 当前该组 pending 数`；完成一次性事项即使已进入历史仍计入当天 `x`，撤销则减一；旧日完成不计入今天 `x`。
   - 每日回看：默认 `20:30`；今天含以往 + 明天；无时间/更晚不计；明天只计有计划的一次性未完成事项；今天/明天都空时不发送、保留 `reserved:true` 并推进 `next_at` 到次日；发送成功或失败后都清空本次预约，失败写 `last_error` 并可重新预约；修改时间只重算未发送的 `next_at`。
6. 接口合同表：列出路线图中 任务类 action 与 4 个回看 action 的 request/response/error；明确新 v2 action 统一返回 `{success:true,data}` 或 `{success:false,code,error,retryable}`；`sendDailyReviewNow` 仅 `envVersion==='develop'`。
7. 明确列出 Slice 01 未落库、未部署、未迁移。

- [x] **Step 2: 在 06 增加入口和边界**

在 `06-数据模型与横切逻辑.md` 顶部说明：旧表仍是当前已部署实现；交互重构目标合同见 [07-交互v2数据契约](07-交互v2数据契约.md)，Slice 02–06 完成前不得把两者混用。

- [x] **Step 3: 写最初失败测试**

创建 `scripts/check-interaction-v2.js`，先包含统一 `ok(name, fn)` 计数器和以下首个断言：

```js
const assert = require('assert');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
let passed = 0;
function ok(name, fn) { fn(); passed += 1; console.log(`  ✓ ${name}`); }

const taskDomain = require(path.join(ROOT, 'cloudfunctions/taskCrud/domain-v2.js'));
ok('UTC+8 自然日键', () => {
  assert.strictEqual(
    taskDomain.utc8DateKey(new Date('2026-12-22T16:30:00.000Z')),
    '2026-12-23'
  );
});
console.log(`[check-interaction-v2] ${passed} passed`);
```

- [x] **Step 4: 运行测试确认失败**

Run: `node scripts/check-interaction-v2.js`
Expected: `Cannot find module .../cloudfunctions/taskCrud/domain-v2.js`，退出码非 0。

- [x] **Step 5: 勾选 Task 1**

将本任务已执行步骤改为 `[x]`。

---

### Task 2: 时间、校验与场景纯逻辑

**Files:**
- Modify: `cloudfunctions/taskCrud/domain-v2.js`
- Modify: `scripts/check-interaction-v2.js`

- [x] **Step 1: 追加日期与场景失败断言**

在计数输出前追加：

```js
ok('UTC+8 加减日与零点', () => {
  assert.strictEqual(taskDomain.addUtc8Days('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(taskDomain.utc8DayStart('2026-12-22').toISOString(), '2026-12-21T16:00:00.000Z');
  assert.strictEqual(taskDomain.utc8Clock(new Date('2026-12-22T09:05:00.000Z')), '17:05');
});

ok('场景名校验 1–10 Unicode 字符并拒绝控制字符', () => {
  assert.strictEqual(taskDomain.normalizeSceneName('  出差  '), '出差');
  assert.strictEqual(taskDomain.normalizeSceneName('😀'.repeat(10)), '😀'.repeat(10));
  assert.throws(() => taskDomain.normalizeSceneName('😀'.repeat(11)), /场景名/);
  assert.throws(() => taskDomain.normalizeSceneName('出差\n清单'), /场景名/);
  assert.throws(() => taskDomain.normalizeSceneName('   '), /场景名/);
});

const NOW = new Date('2026-12-22T04:00:00.000Z'); // 2026-12-22 12:00 UTC+8
const scene0 = taskDomain.createScene({
  id: 's1', uid: 'u1', name: '出差', icon: 'briefcase', scenes: [], now: NOW
});
assert.strictEqual(scene0.scene.order, 0);
const scene2 = taskDomain.createScene({
  id: 's2', uid: 'u1', name: '家里', origin: 'ai', scenes: scene0.scenes, now: NOW
});
assert.strictEqual(scene2.scene.order, 1);

const baseTasks = [
  { _id: 'pending', uid: 'u1', scene_id: 's1', scene_label_snapshot: '出差', status: 'pending' },
  { _id: 'done', uid: 'u1', scene_id: 's1', scene_label_snapshot: '出差', status: 'done' },
];
const baseRoutines = [
  { _id: 'r1', uid: 'u1', scene_id: 's1', scene_label_snapshot: '出差' },
];

const renamed = taskDomain.renameScene({
  sceneId: 's1', name: '旅行', scenes: scene2.scenes,
  tasks: baseTasks, routines: baseRoutines, now: NOW
});
assert.strictEqual(renamed.scene.name, '旅行');
assert.ok(renamed.tasks.every((t) => t.scene_label_snapshot === '旅行'));
assert.strictEqual(renamed.routines[0].scene_label_snapshot, '旅行');

const merged = taskDomain.mergeScenes({
  sourceId: 's1', targetId: 's2', scenes: scene2.scenes,
  tasks: baseTasks, routines: baseRoutines, now: NOW
});
assert.strictEqual(merged.scenes.length, 1);
assert.ok(merged.tasks.every((t) => t.scene_id === 's2' && t.scene_label_snapshot === '家里'));
assert.strictEqual(merged.routines[0].scene_id, 's2');

const deletedToTarget = taskDomain.deleteScene({
  sceneId: 's1', targetSceneId: 's2', scenes: scene2.scenes,
  tasks: baseTasks, routines: baseRoutines, now: NOW
});
const movedPending = deletedToTarget.tasks.find((t) => t._id === 'pending');
const keptHistory = deletedToTarget.tasks.find((t) => t._id === 'done');
assert.strictEqual(movedPending.scene_id, 's2');
assert.strictEqual(movedPending.scene_label_snapshot, '家里');
assert.strictEqual(keptHistory.scene_id, null);
assert.strictEqual(keptHistory.scene_label_snapshot, '出差');
assert.strictEqual(deletedToTarget.routines[0].scene_id, 's2');

const deletedToNone = taskDomain.deleteScene({
  sceneId: 's1', scenes: scene2.scenes, tasks: baseTasks, routines: baseRoutines, now: NOW
});
assert.strictEqual(deletedToNone.tasks[0].scene_id, null);
assert.strictEqual(deletedToNone.tasks[0].scene_label_snapshot, null);
assert.strictEqual(deletedToNone.routines[0].scene_id, null);

const reordered = taskDomain.reorderScenes({
  scenes: scene2.scenes, orderedIds: ['s2', 's1'], now: NOW
});
assert.deepStrictEqual(reordered.scenes.map((s) => [s._id, s.order]), [['s2', 0], ['s1', 1]]);
assert.throws(() => taskDomain.reorderScenes({
  scenes: scene2.scenes, orderedIds: ['s2'], now: NOW
}), /排序/);
```

- [x] **Step 2: 运行确认失败**

Run: `node scripts/check-interaction-v2.js`
Expected: `normalizeSceneName is not a function`（或 `module` 缺少导出）。

- [x] **Step 3: 实现时间、校验与场景**

`domain-v2.js` 导出并在实现中使用：

```js
const UTC8_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNDO_WINDOW_MS = 3000;
const GROUP_ORDER = Object.freeze(['past', 'today', 'tomorrow', 'later', 'anytime']);
const GROUP_LABELS = Object.freeze({
  past: '以往', today: '今天', tomorrow: '明天', later: '更晚', anytime: '随时'
});

class DomainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}

function toDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function utc8DateKey(value) {
  const date = toDate(value);
  if (!date) return null;
  const shifted = new Date(date.getTime() + UTC8_MS);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

function addUtc8Days(dateKey, days) {
  const parts = String(dateKey || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n))) throw new DomainError('INVALID_DATE_KEY', '日期键非法');
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days)).toISOString().slice(0, 10);
}

function utc8DayStart(dateKey) {
  const parts = String(dateKey || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n))) throw new DomainError('INVALID_DATE_KEY', '日期键非法');
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]) - UTC8_MS);
}

function utc8Clock(value) {
  const date = toDate(value);
  if (!date) return null;
  const d = new Date(date.getTime() + UTC8_MS);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function normalizeSceneName(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)) {
    throw new DomainError('INVALID_SCENE_NAME', '场景名需为 1–10 个 Unicode 字符，且不能含换行或控制字符');
  }
  const text = value.trim();
  const length = Array.from(text).length;
  if (length < 1 || length > 10) throw new DomainError('INVALID_SCENE_NAME', '场景名需为 1–10 个 Unicode 字符');
  return text;
}
```

场景函数按以下签名实现并全部返回新对象，不原地修改入参：

```js
createScene({id, uid, name, icon = null, origin = 'manual', scenes = [], now = new Date()})
  // => {scene, scenes}；新场景 order = 现有最大 order + 1，无现有时为 0

renameScene({sceneId, name, scenes = [], tasks = [], routines = [], now = new Date()})
  // => {scene, scenes, tasks, routines}；所有匹配 scene_id 的 tasks/routines 更新 scene_label_snapshot

mergeScenes({sourceId, targetId, scenes = [], tasks = [], routines = [], now = new Date()})
  // => {target, scenes, tasks, routines}；source===target 抛 INVALID_MERGE_TARGET

deleteScene({sceneId, targetSceneId = null, scenes = [], tasks = [], routines = [], now = new Date()})
  // => {scenes, tasks, routines}
  // pending task / routine -> target 或 null；done task -> scene_id:null 且保留/补齐原场景名 snapshot

reorderScenes({scenes = [], orderedIds = [], now = new Date()})
  // => {scenes}；orderedIds 必须无重复且覆盖全部当前场景，否则 INVALID_REORDER

resolveSceneLabel(task, scenes = [])
  // 优先返回仍存在场景的当前 name；否则返回 task.scene_label_snapshot || null
```

- [x] **Step 4: 复跑并通过 Task 2**

Run: `node scripts/check-interaction-v2.js`
Expected: 以上全部断言通过。

- [x] **Step 5: 勾选 Task 2**

---

### Task 3: 日常物化、转换、编辑、完成撤销与删除

**Files:**
- Modify: `cloudfunctions/taskCrud/domain-v2.js`
- Modify: `scripts/check-interaction-v2.js`

- [x] **Step 1: 追加失败断言**

追加以下断言（放在最终 `console.log` 前）：

```js
ok('日常按 UTC+8 自然日幂等物化', () => {
  const routine = {
    _id: 'r1', uid: 'u1', content: '吃维生素', icon_name: 'pill', emoji: '💊',
    scene_id: 's1', scene_label_snapshot: '出差', planned_time: null, active: true
  };
  const first = taskDomain.materializeRoutineOccurrences({
    routines: [routine], tasks: [], dateKey: '2026-12-22', now: NOW
  });
  assert.strictEqual(first.created.length, 1);
  assert.strictEqual(first.created[0]._id, 'routine_r1_2026-12-22');
  assert.strictEqual(first.created[0].planned_at, null);
  assert.strictEqual(first.created[0].occurrence_date, '2026-12-22');
  const second = taskDomain.materializeRoutineOccurrences({
    routines: [routine], tasks: first.tasks, dateKey: '2026-12-22', now: NOW
  });
  assert.strictEqual(second.created.length, 0);
  assert.strictEqual(second.tasks.length, 1);
  const inactive = taskDomain.materializeRoutineOccurrences({
    routines: [{ ...routine, active: false }], tasks: [], dateKey: '2026-12-23', now: NOW
  });
  assert.strictEqual(inactive.created.length, 0);
});

ok('日常完成只结束当天，次日生成新实例', () => {
  const routine = {
    _id: 'r1', uid: 'u1', content: '吃维生素', planned_time: '08:00', active: true,
    scene_id: null, scene_label_snapshot: null
  };
  const day1 = taskDomain.materializeRoutineOccurrences({
    routines: [routine], tasks: [], dateKey: '2026-12-22', now: NOW
  }).tasks;
  const done = taskDomain.completeItem({ task: day1[0], now: NOW });
  assert.strictEqual(done.status, 'done');
  assert.strictEqual(done.kind, 'routine');
  assert.strictEqual(taskDomain.isHistoryVisible({ task: done, now: new Date(NOW.getTime() + 4000) }), false);
  const day2 = taskDomain.materializeRoutineOccurrences({
    routines: [routine], tasks: [done], dateKey: '2026-12-23', now: new Date('2026-12-22T16:01:00.000Z')
  });
  assert.strictEqual(day2.created.length, 1);
  assert.strictEqual(day2.created[0].status, 'pending');
  assert.strictEqual(day2.created[0].planned_at.toISOString(), '2026-12-23T00:00:00.000Z');
});

ok('打开与关闭每天重复、编辑同步与删除语义', () => {
  const oneoff = {
    _id: 't1', uid: 'u1', content: '倒垃圾', icon_name: null, emoji: null,
    scene_id: 's1', scene_label_snapshot: '出差',
    planned_at: new Date('2026-12-22T09:00:00.000Z'), status: 'pending',
    created_at: NOW, kind: 'oneoff', routine_id: null, occurrence_date: null
  };
  const enabled = taskDomain.enableRoutineForTask({ task: oneoff, routineId: 'r9', now: NOW });
  assert.strictEqual(enabled.routine.planned_time, '17:00');
  assert.strictEqual(enabled.task.kind, 'routine');
  assert.strictEqual(enabled.task.routine_id, 'r9');
  assert.strictEqual(enabled.task.occurrence_date, '2026-12-22');

  const edited = taskDomain.updateItem({
    task: enabled.task, routine: enabled.routine,
    patch: {
      content: '  倒湿垃圾  ',
      planned_at: new Date('2026-12-22T10:30:00.000Z'),
      scene_id: 's2'
    },
    scenes: [{ _id: 's1', name: '出差' }, { _id: 's2', name: '家里' }],
    now: NOW
  });
  assert.strictEqual(edited.routine.content, '倒湿垃圾');
  assert.strictEqual(edited.routine.planned_time, '18:30');
  assert.strictEqual(edited.routine.scene_id, 's2');
  assert.strictEqual(edited.routine.scene_label_snapshot, '家里');
  assert.strictEqual(edited.task.content, '倒湿垃圾');
  assert.strictEqual(edited.task.scene_label_snapshot, '家里');

  const disabled = taskDomain.disableRoutineForTask({
    task: edited.task, routine: edited.routine, now: NOW
  });
  assert.strictEqual(disabled.routine.active, false);
  assert.strictEqual(disabled.task.kind, 'oneoff');
  assert.strictEqual(disabled.task.routine_id, null);
  assert.strictEqual(disabled.task.occurrence_date, null);

  const deleted = taskDomain.deleteItem({
    task: enabled.task,
    tasks: [enabled.task, { ...enabled.task, _id: 'older', occurrence_date: '2026-12-21', status: 'done' }],
    routines: [enabled.routine]
  });
  assert.deepStrictEqual(deleted.deleted_routine_ids, ['r9']);
  assert.ok(deleted.tasks.every((t) => t._id !== enabled.task._id));
  assert.ok(deleted.routines.every((r) => r._id !== 'r9'));
});

ok('3 秒撤销只作用于最近一条，前一条立即进入历史', () => {
  const mk = (id) => ({
    _id: id, uid: 'u1', content: id, status: 'pending', kind: 'oneoff',
    planned_at: null, created_at: NOW, completed_at: null
  });
  let tasks = [mk('a'), mk('b')];
  const aDone = taskDomain.completeItem({ task: tasks[0], now: NOW });
  tasks = [aDone, tasks[1]];
  let history = taskDomain.getHistoryView(tasks, [], NOW, { undoTaskId: 'a' });
  assert.deepStrictEqual(history.records, []);
  const bDone = taskDomain.completeItem({ task: tasks[1], now: new Date(NOW.getTime() + 1000) });
  tasks = [aDone, bDone];
  history = taskDomain.getHistoryView(tasks, [], new Date(NOW.getTime() + 1500), { undoTaskId: 'b' });
  assert.deepStrictEqual(history.records.map((r) => r._id), ['a']);
  const restored = taskDomain.restoreLatestCompletion({ tasks, undoTaskId: 'b', now: new Date(NOW.getTime() + 2000) });
  assert.strictEqual(restored.task._id, 'b');
  assert.strictEqual(restored.tasks.find((t) => t._id === 'b').status, 'pending');
  assert.throws(() => taskDomain.restoreLatestCompletion({
    tasks: [aDone], undoTaskId: 'a', now: new Date(NOW.getTime() + 3000)
  }), /3 秒|撤销/);
  const lateHistory = taskDomain.getHistoryView([aDone], [], new Date(NOW.getTime() + 3000), { undoTaskId: 'a' });
  assert.deepStrictEqual(lateHistory.records.map((r) => r._id), ['a']);
});
```

- [x] **Step 2: 运行确认失败**

Run: `node scripts/check-interaction-v2.js`
Expected: 缺少 `materializeRoutineOccurrences` / `completeItem` 等导出。

- [x] **Step 3: 实现日常与完成生命周期**

按以下精确合同实现并导出：

```js
routineOccurrenceId(routineId, dateKey)
  // => `routine_${routineId}_${dateKey}`

plannedAtForDate(dateKey, plannedTime)
  // plannedTime=null => null；HH:MM => UTC+8 当日该时刻的 Date；非法格式抛 INVALID_ROUTINE_TIME

materializeRoutineOccurrences({routines = [], tasks = [], dateKey, now = new Date()})
  // => {created, tasks}；只处理 active===true；
  // 已存在 kind:'routine' 且 routine_id+occurrence_date 相同的任务则跳过（含 done）

enableRoutineForTask({task, routineId, now = new Date()})
  // => {routine, task}；task 必须 pending oneoff；routine.active=true；
  // 从 task.planned_at 提取 UTC+8 HH:MM，今天实例 planned_at 归到当前 UTC+8 日的该时刻

disableRoutineForTask({task, routine, now = new Date()})
  // => {routine, task}；routine.active=false；
  // 仅当 task pending、kind routine 且 occurrence_date===今天时转 oneoff 并清 routine_id/occurrence_date

updateItem({task, routine = null, patch = {}, scenes = [], now = new Date()})
  // patch 仅允许 content / planned_at / scene_id
  // task 必须 pending；routine 任务同步更新 routine（content/scene/planned_time）与 task；
  // scene_id 非 null 必须在 scenes 中存在，并用 scene.name 写 snapshot

completeItem({task, now = new Date()})
  // pending -> {...task, status:'done', completed_at:now}；非 pending 抛 INVALID_STATE

restoreItem({task, now = new Date(), undoWindowMs = UNDO_WINDOW_MS})
  // done 且 0 <= elapsed < undoWindowMs -> pending/completed_at:null；否则抛 UNDO_WINDOW_EXPIRED

getUndoTarget(tasks, now, undoTaskId)
  // 仅返回当前撤销目标且仍在 3 秒窗口内的 done；没有则 null

restoreLatestCompletion({tasks = [], now = new Date(), undoTaskId})
  // 只撤销 getUndoTarget 返回的那条；返回 {tasks, task}；无目标抛 UNDO_WINDOW_EXPIRED

deleteItem({task, tasks = [], routines = []})
  // task 必须 pending；oneoff 删除自身；routine 删除模板 + 同 routine_id/occurrence_date 的当前实例；
  // => {tasks, routines, deleted_task_ids, deleted_routine_ids}

isHistoryVisible({task, now = new Date(), undoTaskId = null})
  // kind routine 永远 false；oneoff done 且非当前 undoTaskId 窗口项即 true
```

- [x] **Step 4: 复跑并通过 Task 3**

Run: `node scripts/check-interaction-v2.js`
Expected: 全部通过。

- [x] **Step 5: 勾选 Task 3**

---

### Task 4: 当前池、全部分组、`x/y`、首页/场景/历史读模型

**Files:**
- Modify: `cloudfunctions/taskCrud/domain-v2.js`
- Modify: `scripts/check-interaction-v2.js`

- [x] **Step 1: 追加失败断言**

追加：

```js
ok('全部只返回 pending，固定五组并正确计算 x/y', () => {
  const t = (id, extra) => ({ _id: id, uid: 'u1', status: 'pending', kind: 'oneoff', ...extra });
  const tasks = [
    t('past', { planned_at: new Date('2026-12-21T02:00:00.000Z') }),
    t('today', { planned_at: new Date('2026-12-22T02:00:00.000Z') }),
    t('routineToday', { kind: 'routine', routine_id: 'r1', occurrence_date: '2026-12-22', planned_at: null }),
    t('routineOld', { kind: 'routine', routine_id: 'r1', occurrence_date: '2026-12-21', planned_at: null }),
    t('tomorrow', { planned_at: new Date('2026-12-23T02:00:00.000Z') }),
    t('later', { planned_at: new Date('2026-12-24T02:00:00.000Z') }),
    t('anytime', { planned_at: null }),
    { ...t('donePast'), status: 'done', planned_at: new Date('2026-12-21T02:00:00.000Z'), completed_at: NOW },
    { ...t('doneToday'), status: 'done', planned_at: new Date('2026-12-22T02:00:00.000Z'), completed_at: NOW },
    { ...t('doneRoutine'), status: 'done', kind: 'routine', routine_id: 'r1', occurrence_date: '2026-12-22', planned_at: null, completed_at: NOW },
    { ...t('doneOldRoutine'), status: 'done', kind: 'routine', routine_id: 'r1', occurrence_date: '2026-12-21', planned_at: null, completed_at: NOW },
    { ...t('doneTomorrow'), status: 'done', planned_at: new Date('2026-12-23T02:00:00.000Z'), completed_at: NOW },
    { ...t('doneAnytime'), status: 'done', planned_at: null, completed_at: NOW },
    { ...t('oldHistory'), status: 'done', planned_at: new Date('2026-12-20T02:00:00.000Z'), completed_at: new Date('2026-12-21T02:00:00.000Z') },
  ];
  const view = taskDomain.getAllView(tasks, NOW);
  assert.deepStrictEqual(view.groups.map((g) => g.key), ['past', 'today', 'tomorrow', 'later', 'anytime']);
  assert.deepStrictEqual(view.groups[1].items.map((i) => i._id), ['today', 'routineToday']);
  assert.ok(view.groups.every((g) => g.items.every((i) => i.status === 'pending')));
  const stats = Object.fromEntries(view.groups.map((g) => [g.key, [g.stats.done, g.stats.total, g.stats.text]]));
  assert.deepStrictEqual(stats, {
    past: [1, 2, '1/2'],
    today: [2, 4, '2/4'],
    tomorrow: [1, 2, '1/2'],
    later: [0, 1, '0/1'],
    anytime: [1, 2, '1/2']
  });
  const current = taskDomain.getCurrentTasks(tasks, NOW);
  assert.ok(current.every((item) => item.status === 'pending'));
  assert.ok(!current.some((item) => item._id === 'routineOld'));
});

ok('首页取最近 5 条，场景完整，历史只读倒序', () => {
  const tasks = Array.from({ length: 6 }, (_, i) => ({
    _id: `t${i}`, uid: 'u1', content: `T${i}`, scene_id: i === 5 ? 's1' : null,
    status: 'pending', kind: 'oneoff', planned_at: null, created_at: new Date(NOW.getTime() + i * 1000)
  }));
  tasks.push({
    _id: 'oldDone', uid: 'u1', content: '旧完成', scene_id: null, status: 'done',
    kind: 'oneoff', planned_at: null, completed_at: new Date(NOW.getTime() - 10000)
  });
  tasks.push({
    _id: 'newDone', uid: 'u1', content: '新完成', scene_id: null, status: 'done',
    kind: 'oneoff', planned_at: null, completed_at: new Date(NOW.getTime() - 5000)
  });
  const scenes = [{ _id: 's1', name: '出差' }];
  const home = taskDomain.getHomeView(tasks, scenes, NOW, 5);
  assert.strictEqual(home.items.length, 5);
  assert.strictEqual(home.total, 6);
  assert.strictEqual(home.items[0]._id, 't5');
  const sceneView = taskDomain.getSceneView(tasks, 's1', scenes, NOW);
  assert.strictEqual(sceneView.items.length, 1);
  assert.strictEqual(sceneView.items[0].sceneLabel, '出差');
  const history = taskDomain.getHistoryView(tasks, scenes, NOW);
  assert.deepStrictEqual(history.records.map((r) => r._id), ['newDone', 'oldDone']);
});
```

- [x] **Step 2: 运行确认失败**

Run: `node scripts/check-interaction-v2.js`
Expected: 缺少 `getAllView` 等导出。

- [x] **Step 3: 实现读模型**

精确实现：

- `classifyTaskGroup(task, now)`：routine 仅当前 UTC+8 `occurrence_date` 归 `today`，其他日期返回 `null`；oneoff 有合法 `planned_at` 时按 UTC+8 日期与今天比较得到 `past/today/tomorrow/later`，空或非法归 `anytime`。
- `getCurrentTasks(tasks, now)`：只取 pending；routine 仅取 `occurrence_date === utc8DateKey(now)`；按 `created_at` 降序、`_id` 升序稳定排序。
- `getAllView(tasks, now)`：固定返回 `{groups:[{key,label,items,stats:{done,total,text}}]}`，顺序恒为 `past/today/tomorrow/later/anytime`。组内 pending 按 `planned_at` 升序（空/非法排后）→ `created_at` 升序 → `_id`；`stats.done` 只统计 `completed_at` 落在当前 UTC+8 日的同组 done：routine 仅当前 occurrence 计 today，oneoff 按原 `planned_at` 归组，旧完成不计。
- `getHomeView(tasks, scenes, now, limit = 5)`：`getCurrentTasks` 前 `limit` 条，返回 `{items, total, limit}`；每条附加 `sceneLabel = resolveSceneLabel`。
- `getSceneView(tasks, sceneId, scenes, now)`：从当前池按 `scene_id===sceneId` 过滤，返回完整列表（不截 5 条），附 `sceneLabel`。
- `getHistoryView(tasks, scenes, now, {undoTaskId = null, limit = 30, skip = 0})`：只含 `isHistoryVisible` 为 true 的 oneoff，按 `completed_at` 降序，解析当前场景名或 snapshot，返回 `{records, hasMore, nextSkip}`；不提供任何写入口。

- [x] **Step 4: 复跑并通过 Task 4**

Run: `node scripts/check-interaction-v2.js`
Expected: 全部通过。

- [x] **Step 5: 勾选 Task 4**

---

### Task 5: 每日回看预约、时间修改与状态

**Files:**
- Create: `cloudfunctions/remind/domain-v2.js`
- Modify: `scripts/check-interaction-v2.js`

- [x] **Step 1: 追加失败断言**

在测试文件顶部加入 `const remindDomain = require(path.join(ROOT, 'cloudfunctions/remind/domain-v2.js'));`，并追加：

```js
const DUE = new Date('2026-12-22T12:30:00.000Z'); // 2026-12-22 20:30 UTC+8
ok('每日回看默认 20:30、预约与改时', () => {
  const initial = remindDomain.defaultReviewSettings('u1');
  assert.strictEqual(initial.time, '20:30');
  assert.strictEqual(initial.timezone, 'UTC+8');
  assert.strictEqual(initial.reserved, false);
  const reserved = remindDomain.reserveDailyReview({
    uid: 'u1', settings: initial, now: NOW
  });
  assert.strictEqual(reserved.reserved, true);
  assert.strictEqual(reserved.next_at.toISOString(), DUE.toISOString());
  assert.strictEqual(remindDomain.getReviewState(reserved), 'reserved');
  assert.throws(() => remindDomain.reserveDailyReview({
    uid: 'u1', settings: reserved, now: NOW
  }), /已预约|重复/);

  const changed = remindDomain.changeDailyReviewTime({
    settings: reserved, time: '21:15', now: NOW
  });
  assert.strictEqual(changed.time, '21:15');
  assert.strictEqual(changed.reserved, true);
  assert.strictEqual(changed.next_at.toISOString(), '2026-12-22T13:15:00.000Z');
  assert.strictEqual(changed.reserved_at.toISOString(), reserved.reserved_at.toISOString());

  const idleChanged = remindDomain.changeDailyReviewTime({
    settings: initial, time: '19:00', now: NOW
  });
  assert.strictEqual(idleChanged.reserved, false);
  assert.strictEqual(idleChanged.next_at, null);
  assert.strictEqual(remindDomain.getReviewState(idleChanged), 'idle');
});
```

- [x] **Step 2: 运行确认失败**

Run: `node scripts/check-interaction-v2.js`
Expected: `Cannot find module .../cloudfunctions/remind/domain-v2.js`。

- [x] **Step 3: 实现提醒排期与状态**

`remind/domain-v2.js` 独立实现 UTC+8 时间助手，导出：

```js
const DEFAULT_REVIEW_TIME = '20:30';
const TIMEZONE = 'UTC+8';
const REVIEW_STATES = Object.freeze({ idle: 'idle', reserved: 'reserved', sent: 'sent', failed: 'failed' });

defaultReviewSettings(uid)
  // => {_id:uid, uid, time:'20:30', timezone:'UTC+8', reserved:false,
  //     reserved_at:null, next_at:null, last_sent_at:null, last_error:null, updated_at:null}

normalizeReviewSettings(uid, raw)
  // 对缺省/非法字段回落到默认值，不改变语义

nextReviewAt(time, now)
  // 返回严格晚于 now 的最近一次 UTC+8 HH:MM Date；时间非法抛 INVALID_REVIEW_TIME

reserveDailyReview({uid, settings, time, now = new Date()})
  // reserved===true 时抛 ALREADY_RESERVED，避免重复消耗授权；
  // => reserved:true, reserved_at:now, next_at:nextReviewAt(time,now), last_error:null

changeDailyReviewTime({settings, time, now = new Date()})
  // 非法 HH:MM 抛 INVALID_REVIEW_TIME；reserved 时只重算 next_at，不修改 reserved_at/不额外占授权

getReviewState(settings)
  // reserved -> 'reserved'；否则 last_error -> 'failed'；
  // 否则 last_sent_at -> 'sent'；否则 'idle'
```

- [x] **Step 4: 复跑并通过 Task 5**

Run: `node scripts/check-interaction-v2.js`
Expected: 全部通过。

- [x] **Step 5: 勾选 Task 5**

---

### Task 6: 回看内容口径、空数据不消耗、一次授权一次发送

**Files:**
- Modify: `cloudfunctions/remind/domain-v2.js`
- Modify: `scripts/check-interaction-v2.js`

- [x] **Step 1: 追加失败断言**

追加：

```js
const TOMORROW_DUE = new Date('2026-12-23T12:30:00.000Z');
ok('回看内容：今天含以往，明天只计有计划的一次性事项，排除随时与更晚', () => {
  const pending = (id, extra) => ({
    _id: id, uid: 'u1', status: 'pending', kind: 'oneoff', ...extra
  });
  const tasks = [
    pending('past', { planned_at: new Date('2026-12-21T02:00:00.000Z') }),
    pending('today', { planned_at: new Date('2026-12-22T02:00:00.000Z') }),
    pending('routineToday', { kind: 'routine', routine_id: 'rToday', occurrence_date: '2026-12-22', planned_at: null }),
    pending('tomorrow', { planned_at: new Date('2026-12-23T02:00:00.000Z') }),
    pending('routineTom', { kind: 'routine', routine_id: 'r3', occurrence_date: '2026-12-23', planned_at: null }),
    pending('later', { planned_at: new Date('2026-12-24T02:00:00.000Z') }),
    pending('anytime', { planned_at: null }),
    { ...pending('doneToday'), status: 'done', planned_at: new Date('2026-12-22T02:00:00.000Z'), completed_at: NOW }
  ];
  const routines = [
    { _id: 'r1', uid: 'u1', content: '吃维生素', active: true },
    { _id: 'r2', uid: 'u1', content: '停用', active: false },
    { _id: 'r3', uid: 'u1', content: '已有明日实例', active: true },
    { _id: 'rToday', uid: 'u1', content: '今天日常', active: true }
  ];
  const selected = remindDomain.selectDailyReviewContent({ tasks, routines, now: DUE });
  assert.strictEqual(selected.todayCount, 3);
  assert.strictEqual(selected.tomorrowCount, 1);
  assert.strictEqual(selected.totalCount, 4);
  assert.strictEqual(selected.summary, '今天 3 件，明天 1 件');
  assert.deepStrictEqual(selected.tomorrowItems.map(item => item._id), ['tomorrow']);
  assert.strictEqual(remindDomain.selectDailyReviewContent({ routines, tasks: [], now: DUE }).totalCount, 0);
});

ok('空数据保留授权并顺延，一次授权只发送一次', () => {
  let settings = remindDomain.reserveDailyReview({
    uid: 'u1', settings: remindDomain.defaultReviewSettings('u1'), now: NOW
  });
  const empty = remindDomain.prepareDailyReview({
    settings, tasks: [], routines: [], now: DUE
  });
  assert.strictEqual(empty.action, 'empty');
  assert.strictEqual(empty.settings.reserved, true);
  assert.strictEqual(empty.settings.next_at.toISOString(), TOMORROW_DUE.toISOString());
  assert.strictEqual(empty.log.status, 'empty');
  assert.strictEqual(empty.log._id, '2026-12-22_u1');
  const tooEarly = remindDomain.prepareDailyReview({
    settings: empty.settings, tasks: [], routines: [], now: new Date(DUE.getTime() + 60000)
  });
  assert.strictEqual(tooEarly.action, 'skip');
  assert.strictEqual(tooEarly.reason, 'not_due');

  const content = [{
    _id: 'today', uid: 'u1', content: '带钥匙', status: 'pending', kind: 'oneoff',
    planned_at: new Date('2026-12-23T02:00:00.000Z')
  }];
  const ready = remindDomain.prepareDailyReview({
    settings: empty.settings, tasks: content, routines: [], now: TOMORROW_DUE
  });
  assert.strictEqual(ready.action, 'send');
  assert.strictEqual(ready.selection.totalCount, 1);
  const sent = remindDomain.markReviewSent({
    settings: ready.settings, selection: ready.selection, now: TOMORROW_DUE
  });
  assert.strictEqual(sent.settings.reserved, false);
  assert.strictEqual(sent.settings.next_at, null);
  assert.strictEqual(sent.settings.last_sent_at.toISOString(), TOMORROW_DUE.toISOString());
  assert.strictEqual(remindDomain.getReviewState(sent.settings), 'sent');
  assert.strictEqual(sent.log.status, 'sent');
  assert.strictEqual(sent.log.task_count, 1);
  const second = remindDomain.prepareDailyReview({
    settings: sent.settings, tasks: content, routines: [], now: new Date(TOMORROW_DUE.getTime() + 1000)
  });
  assert.strictEqual(second.action, 'skip');
  assert.strictEqual(second.reason, 'not_reserved');

  const failed = remindDomain.markReviewFailed({
    settings: ready.settings, selection: ready.selection,
    errorCode: '43101', error: '用户拒绝接收', now: TOMORROW_DUE
  });
  assert.strictEqual(failed.settings.reserved, false);
  assert.strictEqual(failed.settings.next_at, null);
  assert.strictEqual(remindDomain.getReviewState(failed.settings), 'failed');
  assert.deepStrictEqual(failed.settings.last_error, {
    code: '43101', message: '用户拒绝接收', at: TOMORROW_DUE
  });
  const retryReserved = remindDomain.reserveDailyReview({
    uid: 'u1', settings: failed.settings, now: new Date('2026-12-23T13:00:00.000Z')
  });
  assert.strictEqual(retryReserved.reserved, true);
  assert.strictEqual(retryReserved.last_error, null);
  assert.strictEqual(remindDomain.getReviewState(retryReserved), 'reserved');
  assert.strictEqual(remindDomain.isDevSendAllowed('develop'), true);
  assert.strictEqual(remindDomain.isDevSendAllowed('release'), false);
});
```

- [x] **Step 2: 运行确认失败**

Run: `node scripts/check-interaction-v2.js`
Expected: 缺少 `selectDailyReviewContent` 等导出。

- [x] **Step 3: 实现回看选择与发送状态机**

精确实现：

```js
selectDailyReviewContent({tasks = [], routines = [], now = new Date()})
  // today：pending oneoff 的 planned_at UTC+8 日期 <= 今天，或 pending routine occurrence_date===今天
  // tomorrow 只计计划日期为明天的 pending oneoff
  // 排除 anytime/later/done/旧日常遗留
  // => {todayItems, tomorrowItems, todayCount, tomorrowCount, totalCount,
  //     summary: `今天 X 件，明天 Y 件`（只有一侧时只写该侧）}

prepareDailyReview({settings, tasks = [], routines = [], now = new Date()})
  // 未预约 => {action:'skip', reason:'not_reserved'}
  // 未到 next_at => {action:'skip', reason:'not_due'}
  // 有内容 => {action:'send', settings, selection, payload:{summary,todayCount,tomorrowCount,totalCount}}
  // 空内容 => {action:'empty', settings:{...reserved:true, next_at:nextReviewAt(time,now)},
  //           selection, log:{status:'empty', task_count:0, summary:''}}

markReviewSent({settings, selection, now = new Date()})
  // => {settings:{...reserved:false,next_at:null,last_sent_at:now,last_error:null}, log:{status:'sent'}}

markReviewFailed({settings, selection, errorCode, error, now = new Date()})
  // => {settings:{...reserved:false,next_at:null,last_error:{code,message,at}}, log:{status:'failed'}}

dailyReviewLogId(dateOrNow, uid)
  // => `${utc8DateKey(dateOrNow)}_${uid}`

isDevSendAllowed(envVersion)
  // 仅 envVersion === 'develop' 返回 true
```

所有日志对象固定字段：`_id, uid, date, status, task_count, summary, sent_at, error_code, error, created_at, updated_at`。

- [x] **Step 4: 复跑并通过 Task 6**

Run: `node scripts/check-interaction-v2.js`
Expected: 全部通过。

- [x] **Step 5: 勾选 Task 6**

---

### Task 7: 接入统一门禁、核对文件集并收口

**Files:**
- Modify: `.claude/workflow/manifest.json`
- Verify: all files in scope budget

- [x] **Step 1: 把新检查接入 unit**

在 `.claude/workflow/manifest.json` 的 `commands.unit` 末尾追加：

```bash
 && node scripts/check-interaction-v2.js
```

- [x] **Step 2: 运行专项检查**

Run: `node scripts/check-interaction-v2.js`
Expected: 所有 `✓` 输出，最后 `[check-interaction-v2] N passed`，退出码 0。

- [x] **Step 3: 运行 v2 代码边界扫描**

Run:
```bash
rg -n "list_id|list_closed_at|remind_at|reminder_settings|reminder_logs|goout|work|shop" \
  cloudfunctions/taskCrud/domain-v2.js cloudfunctions/remind/domain-v2.js scripts/check-interaction-v2.js
```
Expected: 无输出。

- [x] **Step 4: 运行仓库门禁**

Run: `"$HOME/.agents/skills/frontend-workflow/harness/gates.sh" --phase p4`
Expected: typecheck 通过。

Run: `"$HOME/.agents/skills/frontend-workflow/harness/gates.sh" --phase p5 --tail 60`
Expected: typecheck + 全部 unit 检查通过。

- [x] **Step 5: 核对 diff 与文档一致性**

Run: `git diff --stat` / `git status --short`
确认仅有范围预算内文件被本切片新增/修改；原有 `docs/README.md` 和 `docs/review/*` 的未提交内容保持不动。

- [x] **Step 6: 勾选 Task 7 并交付**

汇报实现、验证通过项、未运行项（云环境/真机，Slice 01 无需执行）与 Slice 02 入口。

---

## 计划自检

- **规范覆盖：** 五集合合同（Task 1）、一次性完成/3 秒撤销/删除与历史（Task 3–4）、日常物化与关闭/删除/编辑（Task 3）、场景新建/改名/合并/删除/排序及历史语境（Task 2）、今日/以往/明日/随时口径（Task 4、6）、每日回看一次授权一次发送与空数据不消耗（Task 5–6）、`x/y`（Task 4）、无头测试与门禁（Task 7）。
- **占位符扫描：** 计划中无 TBD、TODO、待补或“适当处理”等不可执行描述。
- **类型/命名一致性：** `planned_at`、`planned_time`、`routine_id`、`occurrence_date`、`scene_label_snapshot`、`reserved/next_at/last_error` 在所有任务、测试与文档中使用同一名称。

---

## 首轮执行结果（2026-12-22）

- 专项检查：`node scripts/check-interaction-v2.js` → `12 passed`，退出码 0。
- 边界扫描：v2 新代码/测试中未出现旧 `list_id/list_closed_at/remind_at/reminder_settings/goout/work/shop`。
- `gates.sh --phase p4` → `PASS typecheck (2.9s)`。
- `gates.sh --phase p5 --tail 60` → `PASS typecheck`、`PASS unit`；`lint` 因仓库未配置而跳过。
- 文件集：仅新增/修改本文、v2 数据合同、`06` 入口说明、两个 `domain-v2.js`、`check-interaction-v2.js` 与 `manifest.json`。原工作区已有未提交的 `docs/README.md` 与 `docs/review/*` 未改动。
- 本切片未创建云端资源、未部署、未迁移数据；Slice 02 尚未开始。

## Slice 01 复审

复审后的可执行样例以 scripts/check-interaction-v2.js 为准。上述首轮代码片段保留实现过程。撤销必须传入可信目标，清空后禁止回退。跨日旧实例拒绝写入，混合用户快照拒绝处理。回看只统计当天日常，发送前设置 sending_at。真实鉴权、撤销目标持久化、事务抢占和异常中断恢复由 Slice 02 验证。
