'use strict';
const assert = require('assert/strict');
const c = require('../cloudfunctions/taskCrud/checklists');
const { describeCalendar, calendarCandidates } = require('../cloudfunctions/taskCrud/calendar-capability');

let seq = 0;
const ids = (prefix) => prefix + '_' + (++seq).toString(36);
const NOW = new Date('2026-12-27T04:00:00.000Z');
const uid = 'u1';

function make() {
  seq = 0;
  return c.createChecklist({ uid, name: ' 露营 ', items: [{ content: '帐篷' }, { content: '充电宝' }], source: 'ai', now: NOW, idFactory: ids });
}
let passed = 0;
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (error) { console.error('  ✗ ' + name); throw error; }
}

ok('创建模板只保留名称/条目，无时间/日历字段', () => {
  const list = make();
  assert.equal(list.name, '露营');
  assert.equal(list.items.length, 2);
  assert.equal(list.activeRunId, null);
  assert.equal(Object.hasOwn(list.items[0], 'planned_at'), false);
  assert.equal(Object.hasOwn(list.items[0], 'time_text'), false);
  assert.deepEqual(list.items.map((item) => item.order), [0, 1]);
  assert.throws(() => c.createChecklist({ uid, name: '', items: [{ content: 'a' }], now: NOW }), { code: 'INVALID_CHECKLIST_NAME' });
  assert.throws(() => c.createChecklist({ uid, name: 'ok', items: [], now: NOW }), { code: 'INVALID_CONTENT' });
  assert.throws(() => c.createChecklist({ uid, name: '超'.repeat(21), items: [{ content: 'a' }], now: NOW }), { code: 'INVALID_CHECKLIST_NAME' });
});

ok('开始创建独立未勾选轮；重复开始恢复且不清空进度', () => {
  let list = make();
  const first = c.startChecklistRun({ checklist: list, activeRun: null, now: NOW, idFactory: ids });
  assert.equal(first.created, true);
  assert.equal(first.run.items.every((item) => !item.checked), true);
  assert.notEqual(first.run.items[0].runItemId, first.run.items[0].templateItemId);
  list = first.checklist;
  const changed = c.setChecklistRunItemChecked({ checklist: list, run: first.run, runItemId: first.run.items[0].runItemId, checked: true, now: NOW });
  const repeated = c.startChecklistRun({ checklist: list, activeRun: changed.run, now: NOW, idFactory: ids });
  assert.equal(repeated.created, false);
  assert.equal(repeated.run._id, first.run._id);
  assert.equal(repeated.run.items[0].checked, true);
  assert.equal(list.items[0].checked, undefined);
});

ok('批量勾选一次更新多项；任一条非法整批拒绝', () => {
  let list = make();
  const started = c.startChecklistRun({ checklist: list, activeRun: null, now: NOW, idFactory: ids });
  list = started.checklist;
  const [first, second] = started.run.items;
  const changed = c.setChecklistRunItemsChecked({
    checklist: list,
    run: started.run,
    updates: [
      { runItemId: first.runItemId, checked: true },
      { runItemId: second.runItemId, checked: true }
    ],
    now: NOW
  });
  assert.equal(c.countChecked(changed.run), 2);
  assert.equal(started.run.items.every((item) => !item.checked), true);
  assert.throws(() => c.setChecklistRunItemsChecked({
    checklist: list,
    run: started.run,
    updates: [
      { runItemId: first.runItemId, checked: true },
      { runItemId: 'missing', checked: true }
    ],
    now: NOW
  }), { code: 'NOT_FOUND' });
  assert.throws(() => c.setChecklistRunItemsChecked({
    checklist: list,
    run: started.run,
    updates: [
      { runItemId: first.runItemId, checked: true },
      { runItemId: first.runItemId, checked: false }
    ],
    now: NOW
  }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => c.setChecklistRunItemsChecked({
    checklist: list,
    run: started.run,
    updates: [{ runItemId: first.runItemId, checked: 'yes' }],
    now: NOW
  }), { code: 'INVALID_ARGUMENT' });
});

ok('清单摘要带最近完成轮信息，供列表标记已完成与重新开始', () => {
  let list = make();
  const started = c.startChecklistRun({ checklist: list, activeRun: null, now: NOW, idFactory: ids });
  list = started.checklist;
  const done = c.completeChecklistRun({ checklist: list, run: started.run, now: NOW });
  const summary = c.summarizeChecklist(done.checklist, null, done.record);
  assert.equal(summary.activeRun, null);
  assert.equal(summary.lastCompletedRun.runId, done.record._id);
  assert.equal(summary.lastCompletedRun.checked, 0);
  assert.equal(summary.lastCompletedRun.total, 2);
  assert.equal(summary.lastCompletedRun.completed_at, NOW);
});

ok('补充原子加入本轮与模板；下一轮恢复未勾选且包含新增项', () => {
  let list = make();
  let started = c.startChecklistRun({ checklist: list, activeRun: null, now: NOW, idFactory: ids });
  list = started.checklist;
  let run = c.setChecklistRunItemChecked({ checklist: list, run: started.run, runItemId: started.run.items[0].runItemId, checked: true, now: NOW }).run;
  const added = c.supplementChecklistRun({ checklist: list, run, items: [{ content: '折叠椅' }, { content: '手电筒' }], now: NOW, idFactory: ids });
  assert.equal(added.added, 2);
  assert.equal(added.checklist.items.length, 4);
  assert.equal(added.run.items.length, 4);
  assert.equal(added.run.items.slice(2).every((item) => !item.checked), true);
  assert.deepEqual(added.checklist.items.slice(2).map((item) => item.content), ['折叠椅', '手电筒']);
  assert.equal(added.run.items[2].templateItemId, added.checklist.items[2].itemId);
  const done = c.completeChecklistRun({ checklist: added.checklist, run: added.run, now: NOW });
  assert.equal(done.checklist.activeRunId, null);
  assert.equal(done.record.status, 'completed');
  assert.equal(c.countChecked(done.record), 1);
  const second = c.startChecklistRun({ checklist: done.checklist, activeRun: null, now: NOW, idFactory: ids });
  assert.equal(second.created, true);
  assert.equal(second.run.items.length, 4);
  assert.equal(second.run.items.every((item) => !item.checked), true);
  assert.deepEqual(second.run.items.map((item) => item.content), ['帐篷', '充电宝', '折叠椅', '手电筒']);
  assert.notEqual(second.run._id, done.record._id);
});

ok('模板改名/增删同步活动轮，但不影响已完成快照', () => {
  let list = make();
  const doneStart = c.startChecklistRun({ checklist: list, activeRun: null, now: NOW, idFactory: ids });
  const completed = c.completeChecklistRun({ checklist: doneStart.checklist, run: doneStart.run, now: NOW }).record;
  const activeStart = c.startChecklistRun({ checklist: list, activeRun: null, now: NOW, idFactory: ids });
  list = activeStart.checklist;
  const renamed = c.renameChecklist({ checklist: list, activeRun: activeStart.run, name: '新露营', now: NOW });
  list = renamed.checklist;
  assert.equal(renamed.run.checklistName, '新露营');
  assert.equal(completed.checklistName, '露营');
  const added = c.addChecklistTemplateItems({ checklist: list, activeRun: renamed.run, items: [{ content: '睡袋' }], now: NOW, idFactory: ids });
  list = added.checklist;
  assert.equal(added.run.items.length, 3);
  assert.equal(added.run.items[2].checked, false);
  const removed = c.deleteChecklistTemplateItem({ checklist: list, activeRun: added.run, itemId: list.items[0].itemId, now: NOW });
  assert.equal(removed.checklist.items.length, 2);
  assert.equal(removed.run.items.length, 2);
  assert.equal(removed.run.items.some((item) => item.content === '帐篷'), false);
  assert.equal(c.recordView(completed).items.length, 2);
  assert.deepEqual(c.recordView(completed).items.map((item) => item.content), ['帐篷', '充电宝']);
  const oneLeft = c.deleteChecklistTemplateItem({ checklist: removed.checklist, activeRun: removed.run, itemId: removed.checklist.items[0].itemId, now: NOW });
  assert.equal(oneLeft.checklist.items.length, 1);
  assert.throws(() => c.deleteChecklistTemplateItem({ checklist: oneLeft.checklist, activeRun: oneLeft.run, itemId: oneLeft.checklist.items[0].itemId, now: NOW }), { code: 'CHECKLIST_EMPTY' });
});

ok('完成后拒绝勾选/补充/再次完成，重复读取保持只读', () => {
  const list = make();
  const started = c.startChecklistRun({ checklist: list, activeRun: null, now: NOW, idFactory: ids });
  const done = c.completeChecklistRun({ checklist: started.checklist, run: started.run, now: NOW });
  assert.throws(() => c.setChecklistRunItemChecked({ checklist: done.checklist, run: done.record, runItemId: done.record.items[0].runItemId, checked: true, now: NOW }), { code: 'INVALID_STATE' });
  assert.throws(() => c.setChecklistRunItemsChecked({ checklist: done.checklist, run: done.record, updates: [{ runItemId: done.record.items[0].runItemId, checked: true }], now: NOW }), { code: 'INVALID_STATE' });
  assert.throws(() => c.supplementChecklistRun({ checklist: done.checklist, run: done.record, items: [{ content: 'x' }], now: NOW }), { code: 'INVALID_STATE' });
  assert.equal(c.recordView(done.record).checked, 0);
});

ok('条目上限整批拒绝，不产生部分写入', () => {
  const many = Array.from({ length: 99 }, (_, i) => ({ content: '项' + i }));
  let list = c.createChecklist({ uid, name: '很多', items: many, now: NOW, idFactory: ids });
  const started = c.startChecklistRun({ checklist: list, activeRun: null, now: NOW, idFactory: ids });
  assert.throws(() => c.supplementChecklistRun({ checklist: started.checklist, run: started.run, items: [{ content: 'a' }, { content: 'b' }], now: NOW, idFactory: ids }), { code: 'CHECKLIST_FULL' });
});

ok('日历能力：一次性仅明确未来；仅日期/模糊/过去均不可用', () => {
  const base = { _id: 't', uid, status: 'pending', kind: 'oneoff', content: '交电费' };
  assert.equal(describeCalendar({ task: { ...base, planned_at: '2026-12-27T05:00:00Z', planned_date: null, time_text: null }, now: NOW }).mode, 'once');
  assert.equal(describeCalendar({ task: { ...base, planned_at: '2026-12-27T03:00:00Z' }, now: NOW }), null);
  assert.equal(describeCalendar({ task: { ...base, planned_at: null, planned_date: '2026-12-28', time_text: null }, now: NOW }), null);
  assert.equal(describeCalendar({ task: { ...base, planned_at: null, planned_date: null, time_text: '周末' }, now: NOW }), null);
  assert.equal(describeCalendar({ task: { ...base, planned_at: null, planned_date: null, time_text: null }, now: NOW }), null);
});

ok('日历能力：日常有明确钟点按天重复，下一个今天/明天时刻正确', () => {
  const routine = { _id: 'r1', uid, content: '吃维生素', active: true, planned_time: '09:00' };
  const task = { _id: 'routine_r1_2026-12-27', uid, kind: 'routine', status: 'pending', content: '吃维生素', routine_id: 'r1', occurrence_date: '2026-12-27' };
  const before = describeCalendar({ task, routine, now: new Date('2026-12-27T00:30:00Z') }); // 08:30 UTC+8
  assert.equal(before.mode, 'daily');
  assert.equal(before.startAt, new Date('2026-12-27T01:00:00Z').toISOString());
  const after = describeCalendar({ task, routine, now: new Date('2026-12-27T02:00:00Z') }); // 10:00 UTC+8
  assert.equal(after.startAt, new Date('2026-12-28T01:00:00Z').toISOString());
  assert.equal(describeCalendar({ task, routine: { ...routine, planned_time: null }, now: NOW }), null);
  assert.equal(describeCalendar({ task, routine: { ...routine, active: false }, now: NOW }), null);
});

ok('提交后候选只含符合条件的事项', () => {
  const t = (id, planned_at) => ({ _id: id, uid, kind: 'oneoff', status: 'pending', content: id, planned_at });
  const list = calendarCandidates({ tasks: [t('future', '2026-12-28T01:00:00Z'), t('past', '2026-12-27T03:00:00Z')], routines: [], now: NOW });
  assert.deepEqual(list.map((item) => item.taskId), ['future']);
});

console.log('[check-checklist-domain] ' + passed + ' passed');
