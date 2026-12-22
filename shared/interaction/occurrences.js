'use strict';

const { ERROR_CODES, DomainError } = require('./errors');
const { requireDate, assertDateKey, utc8DateKey, utc8DayStart, utc8Clock } = require('./utc8');
const { checkSnapshot } = require('./task-guards');

function routineOccurrenceId(routineId, dateKey) {
  if (typeof routineId !== 'string' || !routineId) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, 'routineId 不能为空');
  }
  assertDateKey(dateKey);
  return `routine_${routineId}_${dateKey}`;
}

function plannedAtForDate(dateKey, plannedTime) {
  assertDateKey(dateKey);
  if (plannedTime === null || plannedTime === undefined || plannedTime === '') return null;
  if (typeof plannedTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(plannedTime)) {
    throw new DomainError(ERROR_CODES.INVALID_ROUTINE_TIME, '日常计划时间格式应为 HH:MM');
  }
  const [hours, minutes] = plannedTime.split(':').map(Number);
  return new Date(
    utc8DayStart(dateKey).getTime() + (hours * 60 + minutes) * 60 * 1000
  );
}

function materializeRoutineOccurrences(input) {
  const payload = input || {};
  checkSnapshot(payload);
  const routines = Array.isArray(payload.routines) ? payload.routines : [];
  const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
  const dateKey = assertDateKey(payload.dateKey);
  const now = requireDate(payload.now || new Date(), 'now');
  const existingKeys = new Set(
    tasks
      .filter((task) => (
        task
        && task.kind === 'routine'
        && task.routine_id
        && task.occurrence_date
      ))
      .map((task) => `${task.routine_id}|${task.occurrence_date}`)
  );
  const created = [];

  routines.forEach((routine) => {
    if (!routine || routine.active !== true || typeof routine._id !== 'string') return;
    const key = `${routine._id}|${dateKey}`;
    if (existingKeys.has(key)) return;
    existingKeys.add(key);
    created.push({
      _id: routineOccurrenceId(routine._id, dateKey),
      uid: routine.uid,
      content: routine.content,
      icon_name: routine.icon_name || null,
      emoji: routine.emoji || null,
      scene_id: routine.scene_id || null,
      scene_label_snapshot: routine.scene_label_snapshot || null,
      planned_at: plannedAtForDate(dateKey, routine.planned_time),
      status: 'pending',
      created_by: 'routine',
      created_at: now,
      completed_at: null,
      kind: 'routine',
      routine_id: routine._id,
      occurrence_date: dateKey
    });
  });

  return { created, tasks: tasks.concat(created) };
}


const { write, check } = require('./operations');
async function ensureToday(options, uid) {
  const today = utc8DateKey(options.now());
  return write(options,uid,null,[['routines',{active:true}],['tasks',{kind:'routine',occurrence_date:today}]],
    (state, now) => {
      check(today === utc8DateKey(now),'CONFLICT');
      const {created,tasks} = materializeRoutineOccurrences({...state,dateKey:today,now});
      return {changes:{tasks},skip:!created.length,data:{dateKey:today,created:created.map(t=>t._id)}};
    });
}
module.exports = { routineOccurrenceId, plannedAtForDate, materializeRoutineOccurrences, ensureToday };
