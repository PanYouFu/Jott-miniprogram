'use strict';

const { toDate, utc8DateKey, utc8DayStart, addUtc8Days } = require('./utc8');

const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function atClock(dateKey, clock) {
  if (!CLOCK_RE.test(String(clock || ''))) return null;
  const parts = clock.split(':').map(Number);
  return new Date(utc8DayStart(dateKey).getTime() + (parts[0] * 60 + parts[1]) * 60 * 1000);
}

/**
 * 只由服务端状态与可信 now 派生手机日历能力；不读写任何云端日历标记。
 * once 仅用于明确未来日期+时刻的一次性事项；daily 仅用于今天待完成且有明确钟点的日常。
 */
function describeCalendar(input) {
  const payload = input || {};
  const task = payload.task;
  const routine = payload.routine || null;
  const now = toDate(payload.now || new Date());
  if (!task || task.status !== 'pending' || !now) return null;
  const title = String(task.content || '').trim();
  if (!title) return null;

  if (task.kind === 'oneoff') {
    const planned = toDate(task.planned_at);
    if (!planned || planned.getTime() <= now.getTime()) return null;
    return {
      mode: 'once',
      title,
      startAt: planned.toISOString(),
      clock: null
    };
  }

  if (task.kind === 'routine') {
    const today = utc8DateKey(now);
    const clock = routine && typeof routine.planned_time === 'string' ? routine.planned_time : '';
    if (!routine || routine.uid !== task.uid || routine._id !== task.routine_id || routine.active !== true) return null;
    if (task.occurrence_date !== today || !CLOCK_RE.test(clock)) return null;
    let start = atClock(today, clock);
    if (!start) return null;
    if (start.getTime() <= now.getTime()) start = atClock(addUtc8Days(today, 1), clock);
    return {
      mode: 'daily',
      title,
      startAt: start.toISOString(),
      clock,
      routineId: routine._id
    };
  }

  return null;
}

function calendarCandidates(input) {
  const rows = Array.isArray(input && input.tasks) ? input.tasks : [];
  const routines = Array.isArray(input && input.routines) ? input.routines : [];
  const now = input && input.now ? input.now : new Date();
  const candidates = [];
  for (const task of rows) {
    const routine = task && task.kind === 'routine'
      ? routines.find((item) => item && item._id === task.routine_id) || null
      : null;
    const descriptor = describeCalendar({ task, routine, now });
    if (descriptor) candidates.push(Object.assign({ taskId: task._id }, descriptor));
  }
  return candidates;
}

module.exports = { CLOCK_RE, atClock, describeCalendar, calendarCandidates };
