'use strict';
const assert = require('assert/strict');
const { setup, UID_A, UID_B } = require('./fixtures/interaction');
const views = require('../cloudfunctions/taskCrud/task-views');
const { parseLimits } = require('../cloudfunctions/parseUserInput/policy');

const NOW = new Date('2026-12-22T04:00:00.000Z');
let passed = 0;
function ok(name, fn) { fn(); passed += 1; console.log('  ✓ ' + name); }
async function okAsync(name, fn) { await fn(); passed += 1; console.log('  ✓ ' + name); }
const t = (id, extra = {}) => ({ _id: id, uid: UID_A, content: id, kind: 'oneoff', status: 'pending', planned_at: null, planned_date: null, time_text: null, created_at: NOW, completed_at: null, routine_id: null, occurrence_date: null, ...extra });

function main() {
  console.log('[check-interaction-v2] domain views');
  ok('时间分组：明确时刻/仅日期按日期，模糊与空归随时', () => {
    const rows = [
      { ...t('past', { planned_at: new Date('2026-12-21T02:00:00Z') }), uid: UID_A },
      { ...t('today', { planned_at: new Date('2026-12-22T02:00:00Z') }), uid: UID_A },
      { ...t('tomorrow-date', { planned_date: '2026-12-23' }), uid: UID_A },
      { ...t('later', { planned_at: new Date('2026-12-24T02:00:00Z') }), uid: UID_A },
      { ...t('vague', { time_text: '周末' }), uid: UID_A },
      { ...t('none'), uid: UID_A }
    ];
    assert.equal(views.classifyTaskGroup(rows[0], NOW), 'past');
    assert.equal(views.classifyTaskGroup(rows[1], NOW), 'today');
    assert.equal(views.classifyTaskGroup(rows[2], NOW), 'tomorrow');
    assert.equal(views.classifyTaskGroup(rows[3], NOW), 'later');
    assert.equal(views.classifyTaskGroup(rows[4], NOW), 'anytime');
    assert.equal(views.classifyTaskGroup(rows[5], NOW), 'anytime');
  });

  ok('组内按计划发生时间升序：仅日期以UTC+8零点参与，无计划时间排最后', () => {
    const created = (offset) => new Date(NOW.getTime() + offset);
    const rows = [
      { ...t('dec24-9am', { planned_at: new Date('2026-12-24T01:00:00Z'), created_at: created(3000) }), uid: UID_A },
      { ...t('tomorrow-date', { planned_date: '2026-12-23', created_at: created(2000) }), uid: UID_A },
      { ...t('dec24-date', { planned_date: '2026-12-24', created_at: created(1000) }), uid: UID_A },
      { ...t('tomorrow-10am', { planned_at: new Date('2026-12-23T02:00:00Z'), created_at: created(5000) }), uid: UID_A },
      { ...t('no-plan', { created_at: created(-1000) }), uid: UID_A }
    ];
    assert.deepEqual(
      views.sortGroupItems(rows).map((row) => row._id),
      ['tomorrow-date', 'tomorrow-10am', 'dec24-date', 'dec24-9am', 'no-plan']
    );
  });

  ok('当前池只含 pending 一次性 + 今天日常；历史只含 done 一次性且无场景', () => {
    const tasks = [
      { ...t('one'), uid: UID_A },
      { ...t('oldDone', { status: 'done', planned_at: new Date('2026-12-22T02:00:00Z'), completed_at: new Date('2026-12-22T03:00:00Z') }), uid: UID_A },
      { ...t('rToday', { kind: 'routine', routine_id: 'r', occurrence_date: '2026-12-22' }), uid: UID_A },
      { ...t('rOld', { kind: 'routine', routine_id: 'r', occurrence_date: '2026-12-21' }), uid: UID_A }
    ];
    const current = views.getCurrentTasks(tasks, NOW);
    assert.deepEqual(current.map((x) => x._id).sort(), ['one', 'rToday']);
    const all = views.getAllView(tasks, NOW).groups;
    assert.equal(all.find((g) => g.key === 'today').stats.done, 1);
    const hist = views.getHistoryView(tasks, NOW);
    assert.deepEqual(hist.records.map((x) => x._id), ['oldDone']);
    assert.equal(Object.hasOwn(hist.records[0], 'sceneLabel'), false);
  });

  ok('首页默认返回完整当前池；显式 limit 仍能截取', () => {
    const tasks = Array.from({ length: 7 }, (_, index) => ({ ...t('home-' + index), uid: UID_A }));
    const home = views.getHomeView(tasks, NOW);
    assert.equal(home.total, 7); assert.equal(home.items.length, 7); assert.equal(home.limit, 7);
    const limited = views.getHomeView(tasks, NOW, 5);
    assert.equal(limited.total, 7); assert.equal(limited.items.length, 5); assert.equal(limited.limit, 5);
  });

  return runApi();
}

async function runApi() {
  console.log('[check-interaction-v2] taskCrud API');

  await okAsync('commitReview 写三时间字段并返回普通/日常日历候选，不读写场景', async () => {
    const { task, request, db } = setup(); const call = task();
    const future = new Date(NOW.getTime() + 3600000).toISOString();
    const past = new Date(NOW.getTime() - 3600000).toISOString();
    const r = await call(request('commitReview', { source: 'text', items: [
      { clientItemId: 'a', content: '交电费', planned_at: future, planned_date: null, time_text: null, routine: false, icon_name: 'droplet', emoji: '💡' },
      { clientItemId: 'b', content: '周末露营', planned_at: null, planned_date: null, time_text: '周末', routine: false },
      { clientItemId: 'c', content: '明天开会', planned_at: null, planned_date: '2026-12-23', time_text: null, routine: false },
      { clientItemId: 'd', content: '吃维生素', planned_at: future, planned_date: null, time_text: null, routine: true },
      { clientItemId: 'e', content: '已过去', planned_at: past, planned_date: null, time_text: null, routine: false }
    ] }));
    assert.equal(r.success, true);
    assert.equal(r.data.taskIds.length, 5);
    assert.deepEqual(r.data.calendarCandidates.map((x) => x.title), ['交电费', '吃维生素']);
    assert.equal(r.data.calendarCandidates[0].mode, 'once');
    assert.equal(r.data.calendarCandidates[1].mode, 'daily');
    const stored = db.getCollection('tasks');
    assert.equal(stored.some((x) => Object.hasOwn(x, 'scene_id')), false);
    assert.equal(stored.find((x) => x.content === '周末露营').time_text, '周末');
    assert.equal(stored.find((x) => x.content === '明天开会').planned_date, '2026-12-23');
    assert.equal(db.getCollection('scenes').length, 0);
  });

  await okAsync('场景接口下线；历史事项不投影旧场景字段', async () => {
    const { task, request, db } = setup(); const call = task();
    db.setDocument('tasks', 'legacy', { uid: UID_A, content: '旧事项', kind: 'oneoff', status: 'done', planned_at: null, completed_at: NOW, created_at: NOW, scene_id: 'old', scene_label_snapshot: '出差' });
    for (const action of ['getScenes', 'getSceneView', 'createScene', 'deleteScene']) {
      const r = await call(action.startsWith('get') ? { action } : request(action, {}));
      assert.equal(r.success, false);
    }
    const history = await call({ action: 'getHistory', category: 'items' });
    assert.equal(history.success, true);
    assert.equal(history.data.records[0].content, '旧事项');
    assert.equal(Object.hasOwn(history.data.records[0], 'scene_id'), false);
    assert.equal(Object.hasOwn(history.data.records[0], 'sceneLabel'), false);
    const home = await call({ action: 'getHomeView' });
    assert.equal(Object.hasOwn(home.data, 'scenes'), false);
    assert.equal(typeof home.data.hasActiveChecklist, 'boolean');
  });

  await okAsync('事项详情/编辑：日期-only 和模糊时间无日历；明确未来有；日常重复有', async () => {
    const { task, request } = setup(); const call = task();
    const future = new Date(NOW.getTime() + 3600000).toISOString();
    const saved = await call(request('commitReview', { source: 'text', items: [ { clientItemId: 'a', content: '交电费', planned_at: null, planned_date: '2026-12-22', time_text: null, routine: false } ] }));
    const taskId = saved.data.taskIds[0];
    let item = await call({ action: 'getItem', taskId });
    assert.equal(item.data.calendar, null);
    const fuzzy = await call(request('updateItem', { taskId, revision: item.data.revision, patch: { planned_at: null, planned_date: null, time_text: '今晚' } }));
    assert.equal(fuzzy.success, true); assert.equal(fuzzy.data.calendar, null); assert.equal(fuzzy.data.task.time_text, '今晚');
    const exact = await call(request('updateItem', { taskId, revision: fuzzy.data.revision, patch: { planned_at: future } }));
    assert.equal(exact.data.calendar.mode, 'once'); assert.equal(exact.data.task.planned_at, future); assert.equal(exact.data.task.time_text, null);
    const routine = await call(request('toggleRoutine', { taskId, enabled: true, revision: exact.data.revision }));
    assert.equal(routine.success, true); assert.equal(routine.data.calendar.mode, 'daily');
  });

  await okAsync('清单完整生命周期：保存→开始恢复→勾选→补充→部分完成→历史快照，删除模板后快照仍在', async () => {
    const { task, request } = setup(); const call = task();
    const created = await call(request('createChecklist', { name: ' 露营 ', items: [{ content: '帐篷' }, { content: '充电宝' }], source: 'ai' }));
    assert.equal(created.success, true);
    const listId = created.data.checklist._id;
    let overview = await call({ action: 'getChecklists' });
    assert.equal(overview.data.checklists[0].itemCount, 2); assert.equal(overview.data.checklists[0].activeRun, null);
    const started = await call(request('startChecklistRun', { checklistId: listId, revision: overview.data.revision }));
    assert.equal(started.data.created, true); const run = started.data.run;
    assert.equal(run.items.every((i) => i.checked === false), true);
    const checked = await call(request('setChecklistRunItemChecked', { checklistId: listId, runId: run._id, runItemId: run.items[0].runItemId, checked: true, revision: started.data.revision }));
    assert.equal(checked.data.run.checked, undefined);
    assert.equal(checked.data.run.items[0].checked, true);
    const resumed = await call(request('startChecklistRun', { checklistId: listId, revision: checked.data.revision }));
    assert.equal(resumed.data.created, false); assert.equal(resumed.data.run._id, run._id); assert.equal(resumed.data.run.items[0].checked, true);
    const supplemented = await call(request('supplementChecklistRun', { checklistId: listId, runId: run._id, items: [{ content: '折叠椅' }, { content: '手电筒' }], revision: resumed.data.revision }));
    assert.equal(supplemented.data.added, 2); assert.equal(supplemented.data.run.items.length, 4); assert.equal(supplemented.data.checklist.items.length, 4);
    const renamed = await call(request('renameChecklist', { checklistId: listId, name: '周末露营', revision: supplemented.data.revision }));
    assert.equal(renamed.success, true);
    const completed = await call(request('completeChecklistRun', { checklistId: listId, runId: run._id, revision: renamed.data.revision }));
    assert.equal(completed.data.record.status, 'completed'); assert.equal(completed.data.record.items.filter((i) => i.checked).length, 1); assert.equal(completed.data.checklist.activeRunId, null);
    const history = await call({ action: 'getHistory', category: 'checklists' });
    assert.equal(history.data.records.length, 1); assert.equal(history.data.records[0].checked, 1); assert.equal(history.data.records[0].total, 4); assert.equal(history.data.records[0].checklistName, '周末露营');
    const deleteR = await call(request('deleteChecklist', { checklistId: listId, revision: completed.data.revision }));
    assert.equal(deleteR.success, true);
    assert.equal((await call({ action: 'getChecklists' })).data.checklists.length, 0);
    const record = await call({ action: 'getChecklistRecord', runId: run._id });
    assert.equal(record.success, true); assert.equal(record.data.record.checklistName, '周末露营'); assert.equal(record.data.record.items.length, 4);
    assert.equal((await call({ action: 'getHistory', category: 'checklists' })).data.records.length, 1);
  });

  await okAsync('批量勾选一次写入多项；非法条目与旧 revision 整批拒绝', async () => {
    const { task, request } = setup(); const call = task();
    let r = await call(request('createChecklist', { name: '出门', items: [{ content: '钥匙' }, { content: '手机' }, { content: '钱包' }], source: 'ai' }));
    const id = r.data.checklist._id;
    r = await call(request('startChecklistRun', { checklistId: id, revision: r.data.revision }));
    const run = r.data.run; const rev = r.data.revision;
    const batchRequest = request('setChecklistRunItemsChecked', {
      checklistId: id, runId: run._id, revision: rev,
      updates: [{ runItemId: run.items[0].runItemId, checked: true }, { runItemId: run.items[2].runItemId, checked: true }]
    });
    const batch = await call(batchRequest);
    assert.equal(batch.success, true); assert.equal(batch.data.run.items.filter((i) => i.checked).length, 2);
    const replay = await call(batchRequest);
    assert.equal(replay.success, true); assert.equal(replay.data.revision, batch.data.revision); assert.deepEqual(replay.data.run.items, batch.data.run.items);
    const invalid = await call(request('setChecklistRunItemsChecked', {
      checklistId: id, runId: run._id, revision: batch.data.revision,
      updates: [{ runItemId: run.items[0].runItemId, checked: false }, { runItemId: 'missing', checked: true }]
    }));
    assert.equal(invalid.success, false); assert.equal(invalid.code, 'NOT_FOUND');
    const afterInvalid = await call({ action: 'getChecklistRun', checklistId: id });
    assert.equal(afterInvalid.data.run.items.filter((i) => i.checked).length, 2);
    const conflict = await call(request('setChecklistRunItemsChecked', {
      checklistId: id, runId: run._id, revision: rev,
      updates: [{ runItemId: run.items[1].runItemId, checked: true }]
    }));
    assert.equal(conflict.success, false); assert.equal(conflict.code, 'CONFLICT');
  });

  await okAsync('清单列表按进行中→未开始→已完成排序，并返回最近一次完成轮', async () => {
    const { task, request, advance } = setup(); const call = task();
    let r = await call(request('createChecklist', { name: '进行中', items: [{ content: '钥匙' }, { content: '手机' }], source: 'ai' }));
    const activeId = r.data.checklist._id;
    r = await call(request('startChecklistRun', { checklistId: activeId, revision: r.data.revision }));
    const activeRun = r.data.run;
    const early = await call(request('createChecklist', { name: '已完成早', items: [{ content: '帐篷' }, { content: '睡袋' }], source: 'ai' }));
    const earlyId = early.data.checklist._id;
    r = await call(request('startChecklistRun', { checklistId: earlyId, revision: early.data.revision }));
    const earlyRun = r.data.run;
    r = await call(request('completeChecklistRun', { checklistId: earlyId, runId: earlyRun._id, revision: r.data.revision }));
    assert.equal(r.success, true);
    const never = await call(request('createChecklist', { name: '未开始', items: [{ content: '身份证' }], source: 'ai' }));
    assert.equal(never.success, true);
    advance(1000);
    const late = await call(request('createChecklist', { name: '已完成晚', items: [{ content: '牛奶' }], source: 'ai' }));
    const lateId = late.data.checklist._id;
    r = await call(request('startChecklistRun', { checklistId: lateId, revision: late.data.revision }));
    const lateRun = r.data.run;
    r = await call(request('completeChecklistRun', { checklistId: lateId, runId: lateRun._id, revision: r.data.revision }));
    assert.equal(r.success, true);
    let overview = await call({ action: 'getChecklists' });
    assert.deepEqual(overview.data.checklists.map((row) => row.name), ['进行中', '未开始', '已完成晚', '已完成早']);
    const byName = Object.fromEntries(overview.data.checklists.map((row) => [row.name, row]));
    assert.equal(byName['进行中'].activeRun.runId, activeRun._id); assert.equal(byName['进行中'].lastCompletedRun, null);
    assert.equal(byName['未开始'].lastCompletedRun, null);
    assert.equal(byName['已完成早'].activeRun, null); assert.equal(byName['已完成早'].lastCompletedRun.runId, earlyRun._id); assert.equal(byName['已完成早'].lastCompletedRun.total, 2);
    assert.equal(byName['已完成晚'].lastCompletedRun.runId, lateRun._id);
    advance(1000);
    const activeState = await call({ action: 'getChecklistRun', checklistId: activeId });
    r = await call(request('completeChecklistRun', { checklistId: activeId, runId: activeRun._id, revision: activeState.data.revision }));
    assert.equal(r.success, true);
    overview = await call({ action: 'getChecklists' });
    assert.deepEqual(overview.data.checklists.map((row) => row.name), ['未开始', '进行中', '已完成晚', '已完成早']);
    assert.equal(overview.data.checklists[1].lastCompletedRun.runId, activeRun._id);
  });

  await okAsync('下一轮从未勾选开始并包含补充项；模板改名/增删同步活动轮', async () => {
    const { task, request } = setup(); const call = task();
    let r = await call(request('createChecklist', { name: '露营', items: [{ content: '帐篷' }, { content: '充电宝' }], source: 'ai' }));
    const id = r.data.checklist._id;
    r = await call(request('startChecklistRun', { checklistId: id, revision: r.data.revision }));
    let rev = r.data.revision, oldRun = r.data.run;
    r = await call(request('setChecklistRunItemChecked', { checklistId: id, runId: oldRun._id, runItemId: oldRun.items[0].runItemId, checked: true, revision: rev })); rev = r.data.revision;
    r = await call(request('supplementChecklistRun', { checklistId: id, runId: oldRun._id, items: [{ content: '折叠椅' }], revision: rev })); rev = r.data.revision;
    r = await call(request('completeChecklistRun', { checklistId: id, runId: oldRun._id, revision: rev })); rev = r.data.revision;
    r = await call(request('startChecklistRun', { checklistId: id, revision: rev })); rev = r.data.revision;
    assert.equal(r.data.created, true); assert.notEqual(r.data.run._id, oldRun._id);
    assert.equal(r.data.run.items.length, 3); assert.equal(r.data.run.items.every((i) => !i.checked), true);
    const active = r.data.run;
    r = await call(request('addChecklistTemplateItems', { checklistId: id, items: [{ content: '驱蚊液' }], revision: rev })); rev = r.data.revision;
    assert.equal(r.data.run.items.length, 4);
    const addedItem = r.data.checklist.items.find((i) => i.content === '驱蚊液');
    r = await call(request('deleteChecklistTemplateItem', { checklistId: id, itemId: addedItem.itemId, revision: rev })); rev = r.data.revision;
    assert.equal(r.data.run.items.length, 3); assert.equal(r.data.run.items.some((i) => i.content === '驱蚊液'), false);
    assert.equal((await call({ action: 'getChecklistRecord', runId: oldRun._id })).data.record.items.length, 3);
    assert.equal((await call({ action: 'getChecklistRun', checklistId: id })).data.run._id, active._id);
  });

  await okAsync('删除活动清单会停止当前轮，但保留已完成记录', async () => {
    const { task, request } = setup(); const call = task();
    let r = await call(request('createChecklist', { name: '采购', items: [{ content: '牛奶' }], source: 'ai' })); const id = r.data.checklist._id;
    let rev = r.data.revision;
    r = await call(request('startChecklistRun', { checklistId: id, revision: rev })); rev = r.data.revision; const run1 = r.data.run;
    r = await call(request('completeChecklistRun', { checklistId: id, runId: run1._id, revision: rev })); rev = r.data.revision;
    r = await call(request('startChecklistRun', { checklistId: id, revision: rev })); rev = r.data.revision; const run2 = r.data.run;
    r = await call(request('deleteChecklist', { checklistId: id, revision: rev }));
    assert.equal(r.success, true); assert.equal(r.data.deletedActiveRunId, run2._id);
    assert.equal((await call({ action: 'getHistory', category: 'checklists' })).data.records.length, 1);
    assert.equal((await call({ action: 'getChecklistRecord', runId: run2._id })).success, false);
    assert.equal((await call({ action: 'getChecklists' })).data.checklists.length, 0);
  });

  await okAsync('写请求幂等重放；并发版本冲突拒绝旧 revision；跨用户不可见', async () => {
    const { task, request } = setup(); const call = task();
    const req = request('createChecklist', { name: '露营', items: [{ content: '帐篷' }], source: 'ai' });
    const first = await call(req); const replay = await call(req);
    assert.equal(first.success, true); assert.equal(replay.success, true); assert.equal(replay.data.idempotent, true); assert.equal(replay.data.checklist._id, first.data.checklist._id);
    const id = first.data.checklist._id; const startReq = request('startChecklistRun', { checklistId: id, revision: first.data.revision });
    const started = await call(startReq); const replayStart = await call(startReq);
    assert.equal(replayStart.data.run._id, started.data.run._id); assert.equal(replayStart.data.idempotent, true);
    const stale = await call(request('renameChecklist', { checklistId: id, name: '新名', revision: first.data.revision }));
    assert.equal(stale.success, false); assert.equal(stale.code, 'CONFLICT');
    const other = task('openid-b');
    assert.equal((await other({ action: 'getChecklistRun', checklistId: id })).success, false);
    assert.equal((await other({ action: 'getChecklistRecord', runId: started.data.run._id })).success, false);
  });

  await okAsync('名称/条目/上限校验不部分写入；旧 scene 字段请求被拒', async () => {
    const { task, request } = setup(); const call = task();
    const badName = await call(request('createChecklist', { name: '名'.repeat(21), items: [{ content: 'a' }] }));
    assert.equal(badName.code, 'INVALID_CHECKLIST_NAME');
    const badItem = await call(request('createChecklist', { name: 'ok', items: [{ content: 'a' }, { content: ' ' }] }));
    assert.equal(badItem.code, 'INVALID_CONTENT');
    const tooMany = await call(request('createChecklist', { name: 'ok', items: Array.from({ length: 101 }, (_, i) => ({ content: '项' + i })) }));
    assert.equal(tooMany.code, 'CHECKLIST_FULL');
    assert.equal((await call({ action: 'getChecklists' })).data.checklists.length, 0);
    const withScene = await call(request('commitReview', { source: 'text', items: [{ clientItemId: 'a', content: 'x', planned_at: null, planned_date: null, time_text: null, routine: false, scene: null }] }));
    assert.equal(withScene.success, false); assert.equal(withScene.code, 'INVALID_ARGUMENT');
  });

  console.log('[check-interaction-v2] ' + passed + ' passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
