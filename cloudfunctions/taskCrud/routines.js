'use strict';

const { ERROR_CODES, DomainError } = require('./errors');
const { requireDate, utc8DateKey, utc8Clock } = require('./utc8');
const { checkSnapshot, requireCurrent } = require('./task-guards');

const { routineOccurrenceId, plannedAtForDate, materializeRoutineOccurrences } = require('./vendor/interaction/occurrences');

function enableRoutineForTask(input) {
  const payload = input || {};
  const task = payload.task;
  checkSnapshot(payload);
  requireCurrent(task, payload.now || new Date());
  if (!task || task.status !== 'pending') {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '只有未完成事项可以开启每天重复');
  }
  if (task.kind === 'routine' && task.routine_id) {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '事项已经在每天重复中');
  }
  if (typeof payload.routineId !== 'string' || !payload.routineId.trim()) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '开启每天重复缺少 routineId');
  }
  const now = requireDate(payload.now || new Date(), 'now');
  const occurrenceDate = utc8DateKey(now);
  const plannedTime = utc8Clock(task.planned_at);
  const routine = {
    _id: payload.routineId,
    uid: task.uid,
    content: task.content,
    icon_name: task.icon_name || null,
    emoji: task.emoji || null,
    scene_id: task.scene_id || null,
    scene_label_snapshot: task.scene_label_snapshot || null,
    planned_time: plannedTime,
    active: true,
    created_at: now,
    updated_at: now
  };
  const nextTask = {
    ...task,
    planned_at: plannedTime ? plannedAtForDate(occurrenceDate, plannedTime) : null,
    planned_date: null,
    time_text: null,
    kind: 'routine',
    routine_id: routine._id,
    occurrence_date: occurrenceDate
  };
  return { routine, task: nextTask };
}

function disableRoutineForTask(input) {
  const payload = input || {};
  const task = payload.task;
  checkSnapshot(payload);
  requireCurrent(task, payload.now || new Date());
  const routine = payload.routine;
  if (task.kind !== 'routine' || !routine || task.routine_id !== routine._id) {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '日常事项与模板不匹配');
  }
  const now = requireDate(payload.now || new Date(), 'now');
  const nextRoutine = { ...routine, active: false, updated_at: now };
  let nextTask = { ...task };
  if (
    task.status === 'pending'
    && task.kind === 'routine'
    && task.occurrence_date === utc8DateKey(now)
  ) {
    nextTask = {
      ...nextTask,
      kind: 'oneoff',
      routine_id: null,
      occurrence_date: null
    };
  }
  return { routine: nextRoutine, task: nextTask };
}

module.exports = {
  routineOccurrenceId,
  plannedAtForDate,
  materializeRoutineOccurrences,
  enableRoutineForTask,
  disableRoutineForTask
};
