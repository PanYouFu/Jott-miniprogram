/**
 * Jott Interaction v2 — 领域纯逻辑无头检查
 *
 * Slice 01：验证不依赖数据库的 v2 状态转换、读模型、场景、日常与每日回看语义。
 * 运行：node scripts/check-interaction-v2.js
 */
const assert = require('assert');
const taskTime = require('../cloudfunctions/taskCrud/utc8');
const scenesApi = require('../cloudfunctions/taskCrud/scenes');
const routinesApi = require('../cloudfunctions/taskCrud/routines');
const itemsApi = require('../cloudfunctions/taskCrud/items');
const taskViews = require('../cloudfunctions/taskCrud/task-views');
const reviewSettings = require('../cloudfunctions/remind/review-settings');
const dailyReview = require('../cloudfunctions/remind/daily-review');

let passed = 0;

function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

ok('UTC+8 自然日键', () => {
  assert.strictEqual(
    taskTime.utc8DateKey(new Date('2026-12-22T16:30:00.000Z')),
    '2026-12-23'
  );
});

const DUE = new Date('2026-12-22T12:30:00.000Z');
ok('UTC+8 加减日与零点', () => {
  assert.strictEqual(taskTime.addUtc8Days('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(
    taskTime.utc8DayStart('2026-12-22').toISOString(),
    '2026-12-21T16:00:00.000Z'
  );
  assert.strictEqual(taskTime.utc8Clock(new Date('2026-12-22T09:05:00.000Z')), '17:05');
});

ok('场景名校验 1–10 Unicode 字符并拒绝控制字符', () => {
  assert.strictEqual(scenesApi.normalizeSceneName('  出差  '), '出差');
  assert.strictEqual(scenesApi.normalizeSceneName('😀'.repeat(10)), '😀'.repeat(10));
  assert.throws(() => scenesApi.normalizeSceneName('😀'.repeat(11)), /场景名/);
  assert.throws(() => scenesApi.normalizeSceneName('出差\n清单'), /场景名/);
  assert.throws(() => scenesApi.normalizeSceneName('   '), /场景名/);
});

const NOW = new Date('2026-12-22T04:00:00.000Z'); // 2026-12-22 12:00 UTC+8
const scene0 = scenesApi.createScene({
  id: 's1', uid: 'u1', name: '出差', icon: 'briefcase', scenes: [], now: NOW
});
assert.strictEqual(scene0.scene.order, 0);
const scene2 = scenesApi.createScene({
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

const renamed = scenesApi.renameScene({
  sceneId: 's1', name: '旅行', scenes: scene2.scenes,
  tasks: baseTasks, routines: baseRoutines, now: NOW
});
assert.strictEqual(renamed.scene.name, '旅行');
assert.ok(renamed.tasks.every((t) => t.scene_label_snapshot === '旅行'));
assert.strictEqual(renamed.routines[0].scene_label_snapshot, '旅行');

const merged = scenesApi.mergeScenes({
  sourceId: 's1', targetId: 's2', scenes: scene2.scenes,
  tasks: baseTasks, routines: baseRoutines, now: NOW
});
assert.strictEqual(merged.scenes.length, 1);
assert.ok(merged.tasks.every((t) => t.scene_id === 's2' && t.scene_label_snapshot === '家里'));
assert.strictEqual(merged.routines[0].scene_id, 's2');

const deletedToTarget = scenesApi.deleteScene({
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

const deletedToNone = scenesApi.deleteScene({
  sceneId: 's1', scenes: scene2.scenes, tasks: baseTasks, routines: baseRoutines, now: NOW
});
assert.strictEqual(deletedToNone.tasks[0].scene_id, null);
assert.strictEqual(deletedToNone.tasks[0].scene_label_snapshot, null);
assert.strictEqual(deletedToNone.routines[0].scene_id, null);

const reordered = scenesApi.reorderScenes({
  scenes: scene2.scenes, orderedIds: ['s2', 's1'], now: NOW
});
assert.deepStrictEqual(reordered.scenes.map((s) => [s._id, s.order]), [['s2', 0], ['s1', 1]]);
assert.throws(() => scenesApi.reorderScenes({
  scenes: scene2.scenes, orderedIds: ['s2'], now: NOW
}), /排序/);

ok('日常按 UTC+8 自然日幂等物化', () => {
  const routine = {
    _id: 'r1', uid: 'u1', content: '吃维生素', icon_name: 'pill', emoji: '💊',
    scene_id: 's1', scene_label_snapshot: '出差', planned_time: null, active: true
  };
  const first = routinesApi.materializeRoutineOccurrences({
    routines: [routine], tasks: [], dateKey: '2026-12-22', now: NOW
  });
  assert.strictEqual(first.created.length, 1);
  assert.strictEqual(first.created[0]._id, 'routine_r1_2026-12-22');
  assert.strictEqual(first.created[0].planned_at, null);
  assert.strictEqual(first.created[0].occurrence_date, '2026-12-22');
  const second = routinesApi.materializeRoutineOccurrences({
    routines: [routine], tasks: first.tasks, dateKey: '2026-12-22', now: NOW
  });
  assert.strictEqual(second.created.length, 0);
  assert.strictEqual(second.tasks.length, 1);
  const inactive = routinesApi.materializeRoutineOccurrences({
    routines: [{ ...routine, active: false }], tasks: [], dateKey: '2026-12-23', now: NOW
  });
  assert.strictEqual(inactive.created.length, 0);
});

ok('日常完成只结束当天，次日生成新实例', () => {
  const routine = {
    _id: 'r1', uid: 'u1', content: '吃维生素', planned_time: '08:00', active: true,
    scene_id: null, scene_label_snapshot: null
  };
  const day1 = routinesApi.materializeRoutineOccurrences({
    routines: [routine], tasks: [], dateKey: '2026-12-22', now: NOW
  }).tasks;
  const done = itemsApi.completeItem({ task: day1[0], now: NOW });
  assert.strictEqual(done.status, 'done');
  assert.strictEqual(done.kind, 'routine');
  assert.strictEqual(
    taskViews.isHistoryVisible({ task: done, now: new Date(NOW.getTime() + 4000) }),
    false
  );
  const day2 = routinesApi.materializeRoutineOccurrences({
    routines: [routine], tasks: [done], dateKey: '2026-12-23',
    now: new Date('2026-12-22T16:01:00.000Z')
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
  const enabled = routinesApi.enableRoutineForTask({
    task: oneoff, routineId: 'r9', now: NOW
  });
  assert.strictEqual(enabled.routine.planned_time, '17:00');
  assert.strictEqual(enabled.task.kind, 'routine');
  assert.strictEqual(enabled.task.routine_id, 'r9');
  assert.strictEqual(enabled.task.occurrence_date, '2026-12-22');

  const edited = itemsApi.updateItem({
    task: enabled.task, routine: enabled.routine,
    patch: {
      content: '  倒湿垃圾  ',
      planned_at: new Date('2026-12-22T10:30:00.000Z'),
      scene_id: 's2'
    },
    scenes: [{ _id: 's1', uid: 'u1', name: '出差' }, { _id: 's2', uid: 'u1', name: '家里' }],
    now: NOW
  });
  assert.strictEqual(edited.routine.content, '倒湿垃圾');
  assert.strictEqual(edited.routine.planned_time, '18:30');
  assert.strictEqual(edited.routine.scene_id, 's2');
  assert.strictEqual(edited.routine.scene_label_snapshot, '家里');
  assert.strictEqual(edited.task.content, '倒湿垃圾');
  assert.strictEqual(edited.task.scene_label_snapshot, '家里');

  const disabled = routinesApi.disableRoutineForTask({
    task: edited.task, routine: edited.routine, now: NOW
  });
  assert.strictEqual(disabled.routine.active, false);
  assert.strictEqual(disabled.task.kind, 'oneoff');
  assert.strictEqual(disabled.task.routine_id, null);
  assert.strictEqual(disabled.task.occurrence_date, null);

  const deleted = itemsApi.deleteItem({
    task: enabled.task, now: NOW,
    tasks: [
      enabled.task,
      { ...enabled.task, _id: 'older', occurrence_date: '2026-12-21', status: 'done' }
    ],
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
  const aDone = itemsApi.completeItem({ task: tasks[0], now: NOW });
  tasks = [aDone, tasks[1]];
  let history = taskViews.getHistoryView(tasks, [], NOW, { undoTaskId: 'a' });
  assert.deepStrictEqual(history.records, []);
  const bDone = itemsApi.completeItem({
    task: tasks[1], now: new Date(NOW.getTime() + 1000)
  });
  tasks = [aDone, bDone];
  history = taskViews.getHistoryView(
    tasks, [], new Date(NOW.getTime() + 1500), { undoTaskId: 'b' }
  );
  assert.deepStrictEqual(history.records.map((r) => r._id), ['a']);
  const restored = itemsApi.restoreLatestCompletion({
    tasks, undoTaskId: 'b', now: new Date(NOW.getTime() + 2000)
  });
  assert.strictEqual(restored.task._id, 'b');
  assert.strictEqual(restored.undoTaskId, null);
  assert.throws(() => itemsApi.restoreLatestCompletion({ ...restored, now: new Date(+NOW + 2100) }),
    { code: 'UNDO_WINDOW_EXPIRED' });
  assert.throws(() => itemsApi.restoreLatestCompletion({ tasks, undoTaskId: null, now: new Date(+NOW + 1500) }),
    { code: 'UNDO_WINDOW_EXPIRED' });
  assert.strictEqual(restored.tasks.find((t) => t._id === 'b').status, 'pending');
  assert.throws(() => itemsApi.restoreLatestCompletion({
    tasks: [aDone], undoTaskId: 'a', now: new Date(NOW.getTime() + 3000)
  }), /3 秒|撤销/);
  const lateHistory = taskViews.getHistoryView(
    [aDone], [], new Date(NOW.getTime() + 3000), { undoTaskId: 'a' }
  );
  assert.deepStrictEqual(lateHistory.records.map((r) => r._id), ['a']);
});

ok('全部只返回 pending，固定五组并正确计算 x/y', () => {
  const t = (id, extra) => ({
    _id: id, uid: 'u1', status: 'pending', kind: 'oneoff', ...extra
  });
  const tasks = [
    t('past', { planned_at: new Date('2026-12-21T02:00:00.000Z') }),
    t('today', { planned_at: new Date('2026-12-22T02:00:00.000Z') }),
    t('routineToday', {
      kind: 'routine', routine_id: 'r1', occurrence_date: '2026-12-22', planned_at: null
    }),
    t('routineOld', {
      kind: 'routine', routine_id: 'r1', occurrence_date: '2026-12-21', planned_at: null
    }),
    t('tomorrow', { planned_at: new Date('2026-12-23T02:00:00.000Z') }),
    t('later', { planned_at: new Date('2026-12-24T02:00:00.000Z') }),
    t('anytime', { planned_at: null }),
    {
      ...t('donePast'), status: 'done',
      planned_at: new Date('2026-12-21T02:00:00.000Z'), completed_at: NOW
    },
    {
      ...t('doneToday'), status: 'done',
      planned_at: new Date('2026-12-22T02:00:00.000Z'), completed_at: NOW
    },
    {
      ...t('doneRoutine'), status: 'done', kind: 'routine', routine_id: 'r1',
      occurrence_date: '2026-12-22', planned_at: null, completed_at: NOW
    },
    {
      ...t('doneOldRoutine'), status: 'done', kind: 'routine', routine_id: 'r1',
      occurrence_date: '2026-12-21', planned_at: null, completed_at: NOW
    },
    {
      ...t('doneTomorrow'), status: 'done',
      planned_at: new Date('2026-12-23T02:00:00.000Z'), completed_at: NOW
    },
    { ...t('doneAnytime'), status: 'done', planned_at: null, completed_at: NOW },
    {
      ...t('oldHistory'), status: 'done',
      planned_at: new Date('2026-12-20T02:00:00.000Z'),
      completed_at: new Date('2026-12-21T02:00:00.000Z')
    }
  ];
  const view = taskViews.getAllView(tasks, NOW);
  assert.deepStrictEqual(
    view.groups.map((g) => g.key),
    ['past', 'today', 'tomorrow', 'later', 'anytime']
  );
  assert.deepStrictEqual(
    view.groups[1].items.map((i) => i._id),
    ['today', 'routineToday']
  );
  assert.ok(view.groups.every((g) => g.items.every((i) => i.status === 'pending')));
  const stats = Object.fromEntries(
    view.groups.map((g) => [g.key, [g.stats.done, g.stats.total, g.stats.text]])
  );
  assert.deepStrictEqual(stats, {
    past: [1, 2, '1/2'],
    today: [2, 4, '2/4'],
    tomorrow: [1, 2, '1/2'],
    later: [0, 1, '0/1'],
    anytime: [1, 2, '1/2']
  });
  const current = taskViews.getCurrentTasks(tasks, NOW);
  assert.ok(current.every((item) => item.status === 'pending'));
  assert.ok(!current.some((item) => item._id === 'routineOld'));
});

ok('首页取最近 5 条，场景完整，历史只读倒序', () => {
  const tasks = Array.from({ length: 6 }, (_, i) => ({
    _id: `t${i}`, uid: 'u1', content: `T${i}`, scene_id: i === 5 ? 's1' : null,
    status: 'pending', kind: 'oneoff', planned_at: null,
    created_at: new Date(NOW.getTime() + i * 1000)
  }));
  tasks.push({
    _id: 'oldDone', uid: 'u1', content: '旧完成', scene_id: null, status: 'done',
    kind: 'oneoff', planned_at: null, completed_at: new Date(NOW.getTime() - 10000)
  });
  tasks.push({
    _id: 'newDone', uid: 'u1', content: '新完成', scene_id: null, status: 'done',
    kind: 'oneoff', planned_at: null, completed_at: new Date(NOW.getTime() - 5000)
  });
  const scenes = [{ _id: 's1', uid: 'u1', name: '出差' }];
  const home = taskViews.getHomeView(tasks, scenes, NOW, 5);
  assert.strictEqual(home.items.length, 5);
  assert.strictEqual(home.total, 6);
  assert.strictEqual(home.items[0]._id, 't5');
  assert.deepStrictEqual(home.sceneCounts, { s1: 1 });
  const sceneView = taskViews.getSceneView(tasks, 's1', scenes, NOW);
  assert.strictEqual(sceneView.items.length, 1);
  assert.strictEqual(sceneView.items[0].sceneLabel, '出差');
  assert.deepStrictEqual(sceneView.sceneCounts, { s1: 1 });
  const history = taskViews.getHistoryView(tasks, scenes, NOW);
  assert.deepStrictEqual(history.records.map((r) => r._id), ['newDone', 'oldDone']);
});

ok('跨日的旧实例不能修改或删除仍生效的模板', () => {
  const routine = { uid: 'u1', _id: 'r', active: true };
  const task = { uid: 'u1', _id: 't', status: 'pending', kind: 'routine',
    routine_id: 'r', occurrence_date: '2026-12-21' };
  const input = { task, routine, tasks: [task], routines: [routine], now: NOW };
  for (const fn of [itemsApi.updateItem, routinesApi.disableRoutineForTask,
    itemsApi.completeItem, itemsApi.deleteItem]) {
    assert.throws(() => fn(input), { code: 'INVALID_STATE' });
  }
});

ok('拒绝混入其他用户的数据及重复回写', () => {
  const foreign = { ...baseTasks[0], uid: 'u2', kind: 'oneoff', planned_at: NOW };
  assert.throws(() => scenesApi.mergeScenes({ sourceId: 's1', targetId: 's2',
    scenes: scene2.scenes, tasks: [foreign] }), { code: 'NOT_FOUND' });
  assert.throws(() => taskViews.getAllView([baseTasks[0], foreign], NOW), { code: 'NOT_FOUND' });
  const settings = reviewSettings.reserveDailyReview({ uid: 'u1', now: NOW });
  assert.throws(() => dailyReview.prepareDailyReview({ settings, tasks: [foreign], now: DUE }),
    { code: 'INVALID_ARGUMENT' });
  assert.throws(() => dailyReview.markReviewFailed({ settings: reviewSettings.defaultReviewSettings('u1') }),
    { code: 'INVALID_ARGUMENT' });
  assert.throws(() => dailyReview.markReviewSent({ settings, selection: { totalCount: 0 }, now: DUE }),
    { code: 'INVALID_ARGUMENT' });
});

ok('每日回看默认 20:30、预约与改时', () => {
  const initial = reviewSettings.defaultReviewSettings('u1');
  assert.strictEqual(initial.time, '20:30');
  assert.strictEqual(initial.timezone, 'UTC+8');
  assert.strictEqual(initial.reserved, false);
  const reserved = reviewSettings.reserveDailyReview({
    uid: 'u1', settings: initial, now: NOW
  });
  assert.strictEqual(reserved.reserved, true);
  assert.strictEqual(reserved.next_at.toISOString(), DUE.toISOString());
  assert.strictEqual(reviewSettings.getReviewState(reserved), 'reserved');
  assert.throws(() => reviewSettings.reserveDailyReview({
    uid: 'u1', settings: reserved, now: NOW
  }), /已预约|重复/);

  const changed = reviewSettings.changeDailyReviewTime({
    settings: reserved, time: '21:15', now: NOW
  });
  assert.strictEqual(changed.time, '21:15');
  assert.strictEqual(changed.reserved, true);
  assert.strictEqual(changed.next_at.toISOString(), '2026-12-22T13:15:00.000Z');
  assert.strictEqual(changed.reserved_at.toISOString(), reserved.reserved_at.toISOString());

  const idleChanged = reviewSettings.changeDailyReviewTime({
    settings: initial, time: '19:00', now: NOW
  });
  assert.strictEqual(idleChanged.reserved, false);
  assert.strictEqual(idleChanged.next_at, null);
  assert.strictEqual(reviewSettings.getReviewState(idleChanged), 'idle');
});

const TOMORROW_DUE = new Date('2026-12-23T12:30:00.000Z');
ok('回看内容：今天含以往，明天只计有计划的一次性事项，排除随时与更晚', () => {
  const pending = (id, extra) => ({
    _id: id, uid: 'u1', status: 'pending', kind: 'oneoff', ...extra
  });
  const tasks = [
    pending('past', { planned_at: new Date('2026-12-21T02:00:00.000Z') }),
    pending('today', { planned_at: new Date('2026-12-22T02:00:00.000Z') }),
    pending('routineToday', {
      kind: 'routine', routine_id: 'rToday', occurrence_date: '2026-12-22', planned_at: null
    }),
    pending('tomorrow', { planned_at: new Date('2026-12-23T02:00:00.000Z') }),
    pending('routineTom', {
      kind: 'routine', routine_id: 'r3', occurrence_date: '2026-12-23', planned_at: null
    }),
    pending('later', { planned_at: new Date('2026-12-24T02:00:00.000Z') }),
    pending('anytime', { planned_at: null }),
    {
      ...pending('doneToday'), status: 'done',
      planned_at: new Date('2026-12-22T02:00:00.000Z'), completed_at: NOW
    }
  ];
  const routines = [
    { _id: 'r1', uid: 'u1', content: '吃维生素', active: true },
    { _id: 'r2', uid: 'u1', content: '停用', active: false },
    { _id: 'r3', uid: 'u1', content: '已有明日实例', active: true },
    { _id: 'rToday', uid: 'u1', content: '今天日常', active: true }
  ];
  const selected = dailyReview.selectDailyReviewContent({
    tasks, routines, now: DUE
  });
  assert.strictEqual(selected.todayCount, 3);
  assert.strictEqual(selected.tomorrowCount, 1);
  assert.strictEqual(selected.totalCount, 4);
  assert.strictEqual(selected.summary, '今天 3 件，明天 1 件');
  assert.deepStrictEqual(selected.tomorrowItems.map(item => item._id), ['tomorrow']);
  assert.strictEqual(dailyReview.selectDailyReviewContent({ routines, tasks: [], now: DUE }).totalCount, 0);
});

ok('空数据保留授权并顺延，一次授权只发送一次', () => {
  let settings = reviewSettings.reserveDailyReview({
    uid: 'u1', settings: reviewSettings.defaultReviewSettings('u1'), now: NOW
  });
  const empty = dailyReview.prepareDailyReview({
    attemptId: 'empty-attempt',
    settings, tasks: [], routines: [], now: DUE
  });
  assert.strictEqual(empty.action, 'empty');
  assert.strictEqual(empty.settings.reserved, true);
  assert.strictEqual(empty.settings.next_at.toISOString(), TOMORROW_DUE.toISOString());
  assert.strictEqual(empty.log.status, 'empty');
  assert.strictEqual(empty.log._id, 'empty-attempt');
  const tooEarly = dailyReview.prepareDailyReview({
    settings: empty.settings, tasks: [], routines: [],
    now: new Date(DUE.getTime() + 60000)
  });
  assert.strictEqual(tooEarly.action, 'skip');
  assert.strictEqual(tooEarly.reason, 'not_due');

  const content = [{
    _id: 'today', uid: 'u1', content: '带钥匙', status: 'pending', kind: 'oneoff',
    planned_at: new Date('2026-12-23T02:00:00.000Z')
  }];
  const ready = dailyReview.prepareDailyReview({
    settings: empty.settings, tasks: content, routines: [], now: TOMORROW_DUE
  });
  assert.strictEqual(ready.action, 'send');
  assert.strictEqual(ready.selection.totalCount, 1);
  assert.strictEqual(dailyReview.prepareDailyReview({
    settings: ready.settings, tasks: content, now: TOMORROW_DUE
  }).reason, 'in_flight');
  assert.throws(() => reviewSettings.changeDailyReviewTime({
    settings: ready.settings, time: '21:00', now: TOMORROW_DUE
  }), { code: 'IN_FLIGHT' });
  const sent = dailyReview.markReviewSent({
    settings: ready.settings, selection: ready.selection, now: TOMORROW_DUE
  });
  assert.strictEqual(sent.settings.reserved, false);
  assert.strictEqual(sent.settings.next_at, null);
  assert.strictEqual(sent.settings.last_sent_at.toISOString(), TOMORROW_DUE.toISOString());
  assert.strictEqual(reviewSettings.getReviewState(sent.settings), 'sent');
  assert.strictEqual(sent.log.status, 'sent');
  assert.strictEqual(sent.log.task_count, 1);
  const second = dailyReview.prepareDailyReview({
    settings: sent.settings, tasks: content, routines: [],
    now: new Date(TOMORROW_DUE.getTime() + 1000)
  });
  assert.strictEqual(second.action, 'skip');
  assert.strictEqual(second.reason, 'not_reserved');

  const failed = dailyReview.markReviewFailed({
    settings: ready.settings, selection: ready.selection,
    errorCode: '43101', error: '用户拒绝接收', now: TOMORROW_DUE
  });
  assert.strictEqual(failed.settings.reserved, false);
  assert.strictEqual(failed.settings.next_at, null);
  assert.strictEqual(reviewSettings.getReviewState(failed.settings), 'failed');
  assert.deepStrictEqual(failed.settings.last_error, {
    code: '43101', message: '用户拒绝接收', at: TOMORROW_DUE
  });
  const retryReserved = reviewSettings.reserveDailyReview({
    uid: 'u1', settings: failed.settings,
    now: new Date('2026-12-23T13:00:00.000Z')
  });
  assert.strictEqual(retryReserved.reserved, true);
  assert.strictEqual(retryReserved.last_error, null);
  assert.strictEqual(reviewSettings.getReviewState(retryReserved), 'reserved');
  const unknown = dailyReview.markReviewUnknown({
    settings: ready.settings, selection: ready.selection, now: TOMORROW_DUE
  });
  assert.strictEqual(unknown.settings.reserved, false);
  assert.strictEqual(unknown.settings.delivery_unknown_at.toISOString(), TOMORROW_DUE.toISOString());
  assert.strictEqual(reviewSettings.getReviewState(unknown.settings), 'unknown');
  assert.strictEqual(unknown.log.status, 'unknown');
  assert.throws(() => reviewSettings.reserveDailyReview({
    uid: 'u1', settings: unknown.settings, now: TOMORROW_DUE
  }), { code: 'REVIEW_UNKNOWN' });
  assert.throws(() => reviewSettings.changeDailyReviewTime({
    settings: unknown.settings, time: '21:00', now: TOMORROW_DUE
  }), { code: 'REVIEW_UNKNOWN' });
  assert.throws(() => reviewSettings.resolveReviewUnknown({
    settings: unknown.settings, received: 'yes', now: TOMORROW_DUE
  }), { code: 'INVALID_ARGUMENT' });
  const confirmed = reviewSettings.resolveReviewUnknown({
    settings: unknown.settings, received: true, now: new Date(TOMORROW_DUE.getTime() + 1000)
  });
  assert.strictEqual(reviewSettings.getReviewState(confirmed), 'sent');
  assert.strictEqual(confirmed.last_sent_at.toISOString(), TOMORROW_DUE.toISOString());
  const missed = reviewSettings.resolveReviewUnknown({
    settings: unknown.settings, received: false, now: new Date(TOMORROW_DUE.getTime() + 1000)
  });
  assert.strictEqual(reviewSettings.getReviewState(missed), 'failed');
  assert.strictEqual(dailyReview.isDevSendAllowed('develop'), true);
  assert.strictEqual(dailyReview.isDevSendAllowed('release'), false);
});

console.log(`[check-interaction-v2] ${passed} passed`);
