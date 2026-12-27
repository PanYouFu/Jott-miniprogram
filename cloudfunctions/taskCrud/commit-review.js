'use strict';
const { id, check, fields } = require('./vendor/interaction/operations');
const { normalizeContent } = require('./items');
const { enableRoutineForTask } = require('./routines');
const { normalizeScheduleFields, normalizeExactPlan } = require('./task-time');
const { calendarCandidates } = require('./calendar-capability');

const planned = normalizeExactPlan;

function commitReview(e, uid, state, now) {
  check(['text', 'voice'].includes(e.source) && Array.isArray(e.items) && e.items.length);
  const seen = new Set();
  const tasks = [];
  const routines = [];
  for (const row of e.items) {
    fields(row, ['clientItemId','content','planned_at','planned_date','time_text','routine','created_by','icon_name','emoji']);
    check(typeof row.clientItemId === 'string' && row.clientItemId.trim() && !seen.has(row.clientItemId));
    seen.add(row.clientItemId);
    check(row.created_by === undefined || ['manual', 'ai'].includes(row.created_by));
    check(typeof row.routine === 'boolean');
    check(row.icon_name == null || (typeof row.icon_name === 'string' && /^[a-z0-9-]{1,40}$/.test(row.icon_name)));
    check(row.emoji == null || (typeof row.emoji === 'string' && Array.from(row.emoji).length <= 8));
    const schedule = normalizeScheduleFields(row, { routine: row.routine });
    const task = {
      _id: id(), uid,
      content: normalizeContent(row.content),
      planned_at: schedule.planned_at,
      planned_date: schedule.planned_date,
      time_text: schedule.time_text,
      kind: 'oneoff', status: 'pending',
      created_by: row.created_by || 'manual', created_at: now, completed_at: null,
      icon_name: row.icon_name || null, emoji: row.emoji || null,
      routine_id: null, occurrence_date: null
    };
    if (row.routine) {
      const enabled = enableRoutineForTask({ task, routineId: id(), now });
      routines.push(enabled.routine);
      tasks.push(enabled.task);
    } else tasks.push(task);
  }
  return {
    changes: { tasks, routines },
    data: {
      taskIds: tasks.map((task) => task._id),
      calendarCandidates: calendarCandidates({ tasks, routines, now }),
      idempotent: false
    }
  };
}

module.exports = { commitReview, planned };
