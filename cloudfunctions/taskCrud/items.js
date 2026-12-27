'use strict';

const { ERROR_CODES, DomainError } = require('./errors');
const { toDate, requireDate, utc8DateKey, utc8Clock } = require('./utc8');
const { checkSnapshot, requireCurrent } = require('./task-guards');
const { findSceneOrThrow } = require('./scenes');
const { plannedAtForDate } = require('./routines');
const { normalizeExactPlan, normalizePlannedDate, normalizeTimeText } = require('./task-time');

const UNDO_WINDOW_MS = 3000;
const MAX_CONTENT_CHARS = 500;

function normalizeContent(value) {
  if (typeof value !== 'string') {
    throw new DomainError(ERROR_CODES.INVALID_CONTENT, '内容不能为空');
  }
  const text = value.trim();
  const length = Array.from(text).length;
  if (length < 1 || length > MAX_CONTENT_CHARS) {
    throw new DomainError(
      ERROR_CODES.INVALID_CONTENT,
      `内容需为 1–${MAX_CONTENT_CHARS} 个 Unicode 字符`
    );
  }
  return text;
}

function updateItem(input) {
  const payload = input || {};
  const task = payload.task;
  checkSnapshot(payload);
  requireCurrent(task, payload.now || new Date());
  const routine = payload.routine || null;
  const patch = payload.patch || {};
  const scenes = Array.isArray(payload.scenes) ? payload.scenes : [];
  if (!task || task.status !== 'pending') {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '只有未完成事项可以编辑');
  }
  const allowedKeys = new Set(['content', 'planned_at', 'planned_date', 'time_text', 'scene_id']);
  Object.keys(patch).forEach((key) => {
    if (!allowedKeys.has(key)) {
      throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, `不支持编辑字段: ${key}`);
    }
  });
  const isRoutine = task.kind === 'routine';
  if (isRoutine && (!routine || !routine.active || routine._id !== task.routine_id)) {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '日常事项缺少对应模板');
  }
  const now = requireDate(payload.now || new Date(), 'now');
  let nextTask = { ...task };
  let nextRoutine = routine ? { ...routine } : null;
  let routineChanged = false;

  if (Object.prototype.hasOwnProperty.call(patch, 'content')) {
    const content = normalizeContent(patch.content);
    nextTask.content = content;
    if (nextRoutine) {
      nextRoutine.content = content;
      routineChanged = true;
    }
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'scene_id')) {
    let sceneId = patch.scene_id;
    if (sceneId === undefined) sceneId = null;
    if (sceneId !== null && (typeof sceneId !== 'string' || !sceneId)) {
      throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, 'scene_id 非法');
    }
    let label = null;
    if (sceneId !== null) {
      label = findSceneOrThrow(scenes, sceneId).name;
    }
    nextTask.scene_id = sceneId;
    nextTask.scene_label_snapshot = label;
    if (nextRoutine) {
      nextRoutine.scene_id = sceneId;
      nextRoutine.scene_label_snapshot = label;
      routineChanged = true;
    }
  }

  const hasAt = Object.prototype.hasOwnProperty.call(patch, 'planned_at');
  const hasDate = Object.prototype.hasOwnProperty.call(patch, 'planned_date');
  const hasText = Object.prototype.hasOwnProperty.call(patch, 'time_text');
  if (hasAt || hasDate || hasText) {
    let plannedAt = hasAt ? normalizeExactPlan(patch.planned_at) : toDate(nextTask.planned_at);
    let plannedDate = hasDate ? normalizePlannedDate(patch.planned_date) : (nextTask.planned_date || null);
    let timeText = hasText ? normalizeTimeText(patch.time_text) : (nextTask.time_text || null);
    if (hasAt && plannedAt) { plannedDate = null; timeText = null; }
    if (hasAt && !plannedAt && !hasDate && !hasText) { plannedDate = null; timeText = null; }
    if (hasDate && plannedDate) { plannedAt = null; timeText = null; }
    if (hasText && timeText) { plannedAt = null; plannedDate = null; }
    if ([plannedAt, plannedDate, timeText].filter(Boolean).length > 1) {
      throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '计划时间只能有一种精度');
    }
    if (isRoutine) {
      const plannedTime = plannedAt ? utc8Clock(plannedAt) : null;
      nextRoutine.planned_time = plannedTime;
      nextTask.planned_at = plannedTime
        ? plannedAtForDate(task.occurrence_date || utc8DateKey(now), plannedTime)
        : null;
      nextTask.planned_date = null;
      nextTask.time_text = null;
      routineChanged = true;
    } else {
      nextTask.planned_at = plannedAt;
      nextTask.planned_date = plannedDate;
      nextTask.time_text = timeText;
    }
  }

  if (nextRoutine && routineChanged) nextRoutine.updated_at = now;
  return { task: nextTask, routine: isRoutine ? nextRoutine : null };
}

function completeItem(input) {
  const payload = input || {};
  const task = payload.task;
  checkSnapshot(payload);
  requireCurrent(task, payload.now || new Date());
  if (!task || task.status !== 'pending') {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '只有未完成事项可以完成');
  }
  const now = requireDate(payload.now || new Date(), 'now');
  return { ...task, status: 'done', completed_at: now };
}

function restoreItem(input) {
  const payload = input || {};
  const task = payload.task;
  const now = requireDate(payload.now || new Date(), 'now');
  const windowMs = UNDO_WINDOW_MS;
  if (!task || task.status !== 'done') {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '只有已完成事项可以撤销');
  }
  const completedAt = toDate(task.completed_at);
  if (!completedAt) {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '完成时间缺失，无法撤销');
  }
  const elapsed = now.getTime() - completedAt.getTime();
  if (elapsed < 0 || elapsed >= windowMs) {
    throw new DomainError(ERROR_CODES.UNDO_WINDOW_EXPIRED, '3 秒撤销窗口已结束');
  }
  return { ...task, status: 'pending', completed_at: null };
}

// undoTaskId 来自服务端当前撤销槽。清空后绝不回退到更早的完成记录。
function getUndoTarget(tasks, now, undoTaskId) {
  if (!undoTaskId) return null;
  const task = tasks.find(row => row._id === undoTaskId && row.status === 'done');
  const completed = task && toDate(task.completed_at);
  if (!completed) return null;
  const elapsed = requireDate(now, 'now') - completed;
  return elapsed >= 0 && elapsed < UNDO_WINDOW_MS ? task : null;
}

function restoreLatestCompletion(input) {
  const payload = input || {};
  checkSnapshot(payload);
  const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
  const now = requireDate(payload.now || new Date(), 'now');
  const target = getUndoTarget(tasks, now, payload.undoTaskId);
  if (!target) {
    throw new DomainError(ERROR_CODES.UNDO_WINDOW_EXPIRED, '3 秒撤销窗口内没有可撤销事项');
  }
  const restored = restoreItem({ task: target, now });
  return {
    undoTaskId: null,
    task: restored,
    tasks: tasks.map((task) => (task && task._id === restored._id ? restored : task))
  };
}

function deleteItem(input) {
  const payload = input || {};
  const task = payload.task;
  checkSnapshot(payload);
  requireCurrent(task, payload.now || new Date());
  const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
  const routines = Array.isArray(payload.routines) ? payload.routines : [];
  if (!task || task.status !== 'pending') {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '只有未完成事项可以删除');
  }
  const isRoutine = task.kind === 'routine' && task.routine_id;
  const deletedTaskIds = [];
  const nextTasks = tasks.filter((item) => {
    if (!item) return false;
    const remove = item._id === task._id || (
      isRoutine
      && item.kind === 'routine'
      && item.routine_id === task.routine_id
      && item.occurrence_date === task.occurrence_date
    );
    if (remove) deletedTaskIds.push(item._id);
    return !remove;
  });
  const deletedRoutineIds = isRoutine ? [task.routine_id] : [];
  const nextRoutines = routines.filter((routine) => (
    !isRoutine || !routine || routine._id !== task.routine_id
  ));
  return {
    tasks: nextTasks,
    routines: nextRoutines,
    deleted_task_ids: deletedTaskIds,
    deleted_routine_ids: deletedRoutineIds
  };
}

module.exports = {
  UNDO_WINDOW_MS,
  MAX_CONTENT_CHARS,
  normalizeContent,
  updateItem,
  completeItem,
  restoreLatestCompletion,
  deleteItem
};
