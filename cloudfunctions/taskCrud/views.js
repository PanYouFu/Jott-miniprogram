'use strict';
const { snapshot, head, check, scan } = require('./vendor/interaction/operations');
const { utc8DateKey, utc8DayStart } = require('./utc8');
const views = require('./task-views');
const checklists = require('./checklists');
const { describeCalendar } = require('./calendar-capability');

function readLimit(value, fallback) {
  if (value === undefined) return fallback;
  check(Number.isSafeInteger(value) && value > 0 && value <= 50);
  return value;
}

// 在数据库排除仍可撤销的一条，再分页；清单记录只读已完成运行，不 join 模板。
async function historyPage(db, uid, e, at) {
  const category = e.category === undefined ? 'items' : e.category;
  check(category === 'items' || category === 'checklists');
  const limit = readLimit(e.limit, 30);
  const skip = e.skip === undefined ? 0 : e.skip;
  check(Number.isSafeInteger(skip) && skip >= 0);
  const before = await head(db, uid);
  if (category === 'checklists') {
    const page = await db.collection('checklist_runs')
      .where({ uid, status: 'completed' })
      .orderBy('completed_at', 'desc').orderBy('_id', 'desc')
      .skip(skip).limit(limit + 1).get();
    check((await head(db, uid)).revision === before.revision, 'CONFLICT');
    const rows = page.data.slice(0, limit);
    return {
      records: rows.map(checklists.historySummary),
      hasMore: page.data.length > limit,
      nextSkip: skip + rows.length,
      revision: before.revision
    };
  }
  const filter = { uid, kind: 'oneoff', status: 'done' };
  const undo = before.undo;
  if (undo && +undo.expiresAt > +at) filter._id = db.command.neq(undo.taskId);
  const page = await db.collection('tasks').where(filter)
    .orderBy('completed_at', 'desc').orderBy('_id', 'desc')
    .skip(skip).limit(limit + 1).get();
  check((await head(db, uid)).revision === before.revision, 'CONFLICT');
  const result = views.getHistoryView(page.data, at, { limit });
  return { ...result, nextSkip: skip + result.records.length, revision: before.revision };
}

async function view({ db, now }, uid, e, dateKey) {
  if (e.limit !== undefined) check(Number.isSafeInteger(e.limit) && e.limit > 0 && e.limit <= 100);
  if (e.action === 'getHistory') return historyPage(db, uid, e, now());
  if (e.action === 'getChecklistRecord') {
    check(typeof e.runId === 'string' && e.runId);
    const state = await snapshot(db, uid, [['checklist_runs', { _id: e.runId }]]);
    const run = state.checklist_runs[0];
    check(run && run.uid === uid && run.status === 'completed', 'NOT_FOUND');
    check((await head(db, uid)).revision === state.head.revision, 'CONFLICT');
    return { record: checklists.recordView(run), revision: state.head.revision };
  }
  if (e.action === 'getChecklists') {
    const state = await snapshot(db, uid, ['checklists', 'checklist_runs']);
    check((await head(db, uid)).revision === state.head.revision, 'CONFLICT');
    const activeById = new Map();
    const latestCompletedByChecklist = new Map();
    for (const run of state.checklist_runs) {
      if (run.status === 'active') {
        activeById.set(run._id, run);
        continue;
      }
      if (run.status !== 'completed' || !run.checklistId) continue;
      const current = latestCompletedByChecklist.get(run.checklistId);
      const at = new Date(run.completed_at || 0).getTime() || 0;
      const currentAt = current ? new Date(current.completed_at || 0).getTime() || 0 : -1;
      if (!current || at > currentAt || (at === currentAt && String(run._id) > String(current._id))) {
        latestCompletedByChecklist.set(run.checklistId, run);
      }
    }
    const entries = state.checklists.map((checklist) => ({
      checklist,
      summary: checklists.summarizeChecklist(
        checklist,
        activeById.get(checklist.activeRunId),
        latestCompletedByChecklist.get(checklist._id)
      )
    }));
    const rank = (entry) => entry.summary.activeRun ? 0 : entry.summary.lastCompletedRun ? 2 : 1;
    entries.sort((a, b) => {
      const group = rank(a) - rank(b);
      if (group) return group;
      if (rank(a) === 2) {
        const at = new Date(a.summary.lastCompletedRun.completed_at || 0).getTime() || 0;
        const bt = new Date(b.summary.lastCompletedRun.completed_at || 0).getTime() || 0;
        if (bt !== at) return bt - at;
      }
      const at = new Date(a.checklist.created_at || 0).getTime();
      const bt = new Date(b.checklist.created_at || 0).getTime();
      return bt - at || String(b.checklist._id).localeCompare(String(a.checklist._id));
    });
    return { checklists: entries.map((entry) => entry.summary), revision: state.head.revision };
  }
  if (e.action === 'getChecklistRun') {
    check(typeof e.checklistId === 'string' && e.checklistId);
    const state = await snapshot(db, uid, [['checklists', { _id: e.checklistId }], ['checklist_runs', { checklistId: e.checklistId, status: 'active' }]]);
    const checklist = state.checklists[0];
    check(checklist && checklist.uid === uid, 'NOT_FOUND');
    check((await head(db, uid)).revision === state.head.revision, 'CONFLICT');
    const active = checklist.activeRunId
      ? state.checklist_runs.find((run) => run._id === checklist.activeRunId && run.status === 'active')
      : null;
    check(!checklist.activeRunId || active, 'CONFLICT');
    return {
      checklist: {
        _id: checklist._id, name: checklist.name, itemCount: checklist.items.length,
        items: checklists.templateView(checklist)
      },
      run: checklists.runView(active),
      revision: state.head.revision
    };
  }

  const at = now();
  check(!dateKey || dateKey === utc8DateKey(at), 'CONFLICT');
  let names;
  if (e.action === 'getItem') {
    check(typeof e.taskId === 'string' && e.taskId);
    names = [['tasks', { _id: e.taskId }], 'routines'];
  } else if (e.action === 'getHomeView') {
    names = [['tasks', { status: 'pending' }], 'checklists'];
  } else if (e.action === 'getAllView') {
    names = [['tasks', { status: 'pending' }]];
  } else {
    check(false, 'INVALID_ARGUMENT');
  }
  const state = await snapshot(db, uid, names);
  const { revision } = state.head;
  if (e.action === 'getAllView') {
    const done = await scan(db, 'tasks', { uid, status: 'done', completed_at: db.command.gte(utc8DayStart(dateKey)) });
    state.tasks.push(...done);
  }
  check((await head(db, uid)).revision === revision, 'CONFLICT');
  const base = { revision };
  if (e.action === 'getItem') {
    const task = state.tasks[0];
    check(task && task.uid === uid, 'NOT_FOUND');
    const routine = state.routines.find((item) => item._id === task.routine_id) || null;
    return {
      ...base, task, routine,
      calendar: describeCalendar({ task, routine, now: at })
    };
  }
  if (e.action === 'getHomeView') {
    return {
      ...base,
      ...views.getHomeView(state.tasks, at, e.limit),
      hasActiveChecklist: (state.checklists || []).some((row) => Boolean(row.activeRunId))
    };
  }
  const prefix = [revision, utc8DateKey(at), e.action].join(':') + ':';
  if (e.cursor != null) check(typeof e.cursor === 'string' && e.cursor.startsWith(prefix), 'CONFLICT');
  const start = e.cursor ? Number(e.cursor.slice(prefix.length)) : 0;
  check(Number.isSafeInteger(start) && start >= 0);
  const end = start + (e.limit || 30);
  const { groups } = views.getAllView(state.tasks, at);
  let offset = 0;
  for (const group of groups) {
    const count = group.items.length;
    group.items = group.items.slice(Math.max(0, start - offset), Math.max(0, end - offset));
    offset += count;
  }
  return { ...base, groups, nextCursor: end < offset ? prefix + end : null };
}
module.exports = { view };
