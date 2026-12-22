'use strict';

/**
 * Jott 交互重构 v2 — 任务/场景/日常领域纯逻辑
 *
 * 不依赖 wx-server-sdk / 数据库；Slice 02 的云函数 action 调用这里，
 * 页面只消费这里产出的读模型。
 */

const UTC8_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNDO_WINDOW_MS = 3000;
const MAX_CONTENT_CHARS = 500;

const GROUP_ORDER = Object.freeze(['past', 'today', 'tomorrow', 'later', 'anytime']);
const GROUP_LABELS = Object.freeze({
  past: '以往',
  today: '今天',
  tomorrow: '明天',
  later: '更晚',
  anytime: '随时'
});

const ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  INVALID_DATE_KEY: 'INVALID_DATE_KEY',
  INVALID_PLANNED_AT: 'INVALID_PLANNED_AT',
  INVALID_CONTENT: 'INVALID_CONTENT',
  INVALID_SCENE_NAME: 'INVALID_SCENE_NAME',
  INVALID_ROUTINE_TIME: 'INVALID_ROUTINE_TIME',
  INVALID_STATE: 'INVALID_STATE',
  UNDO_WINDOW_EXPIRED: 'UNDO_WINDOW_EXPIRED',
  NOT_FOUND: 'NOT_FOUND',
  INVALID_REORDER: 'INVALID_REORDER',
  INVALID_MERGE_TARGET: 'INVALID_MERGE_TARGET'
});

class DomainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}

// 云函数按可信 uid 查询，领域层拒绝混合所有者的快照。
function assertOwner(uid, ...collections) {
  if (!uid || collections.some(rows => rows.some(row => !row || row.uid !== uid))) {
    throw new DomainError(ERROR_CODES.NOT_FOUND, '记录不存在');
  }
}

function checkSnapshot(input) {
  const { task, routine, scenes = [], tasks = [], routines = [] } = input;
  const rows = [task, routine].filter(Boolean);
  const first = rows[0] || scenes[0] || tasks[0] || routines[0];
  if (first) assertOwner(first.uid, rows, scenes, tasks, routines);
}

function requireCurrent(task, now) {
  if (!task || (task.kind !== 'oneoff' && !(task.kind === 'routine'
    && task.routine_id && task.occurrence_date === utc8DateKey(now)))) {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '事项已失效，请刷新');
  }
}

function toDate(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function requireDate(value, label) {
  const date = toDate(value);
  if (!date) {
    throw new DomainError(
      ERROR_CODES.INVALID_ARGUMENT,
      `${label || '时间'}非法`
    );
  }
  return date;
}

function assertDateKey(dateKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ''))) {
    throw new DomainError(ERROR_CODES.INVALID_DATE_KEY, '日期键非法');
  }
  const parts = dateKey.split('-').map(Number);
  const check = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (
    check.getUTCFullYear() !== parts[0]
    || check.getUTCMonth() !== parts[1] - 1
    || check.getUTCDate() !== parts[2]
  ) {
    throw new DomainError(ERROR_CODES.INVALID_DATE_KEY, '日期键非法');
  }
  return dateKey;
}

function utc8DateKey(value) {
  const date = toDate(value);
  if (!date) return null;
  const shifted = new Date(date.getTime() + UTC8_MS);
  return [
    shifted.getUTCFullYear(),
    String(shifted.getUTCMonth() + 1).padStart(2, '0'),
    String(shifted.getUTCDate()).padStart(2, '0')
  ].join('-');
}

function addUtc8Days(dateKey, days) {
  assertDateKey(dateKey);
  if (!Number.isInteger(days)) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '天数必须为整数');
  }
  const parts = dateKey.split('-').map(Number);
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days))
    .toISOString()
    .slice(0, 10);
}

function utc8DayStart(dateKey) {
  assertDateKey(dateKey);
  const parts = dateKey.split('-').map(Number);
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]) - UTC8_MS);
}

function utc8Clock(value) {
  const date = toDate(value);
  if (!date) return null;
  const shifted = new Date(date.getTime() + UTC8_MS);
  return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
}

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

function normalizeSceneName(value) {
  if (
    typeof value !== 'string'
    || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)
  ) {
    throw new DomainError(
      ERROR_CODES.INVALID_SCENE_NAME,
      '场景名需为 1–10 个 Unicode 字符，且不能含换行或控制字符'
    );
  }
  const text = value.trim();
  const length = Array.from(text).length;
  if (length < 1 || length > 10) {
    throw new DomainError(
      ERROR_CODES.INVALID_SCENE_NAME,
      '场景名需为 1–10 个 Unicode 字符'
    );
  }
  return text;
}

function normalizeOptionalText(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '可选文本字段类型非法');
  }
  const text = value.trim();
  return text || null;
}

function findSceneOrThrow(scenes, sceneId) {
  const scene = (scenes || []).find((item) => item && item._id === sceneId);
  if (!scene) throw new DomainError(ERROR_CODES.NOT_FOUND, '场景不存在');
  return scene;
}

function createScene(input) {
  const payload = input || {};
  const { id, uid } = payload;
  if (typeof id !== 'string' || !id.trim() || typeof uid !== 'string' || !uid.trim()) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '创建场景缺少 id 或 uid');
  }
  const scenes = Array.isArray(payload.scenes) ? payload.scenes : [];
  assertOwner(uid, scenes);
  const origin = payload.origin === undefined ? 'manual' : payload.origin;
  if (origin !== 'manual' && origin !== 'ai') {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '场景来源非法');
  }
  const now = requireDate(payload.now || new Date(), 'now');
  const orders = scenes
    .map((scene) => Number(scene && scene.order))
    .filter(Number.isFinite);
  const order = orders.length ? Math.max(...orders) + 1 : 0;
  const scene = {
    _id: id,
    uid,
    name: normalizeSceneName(payload.name),
    icon: normalizeOptionalText(payload.icon),
    order,
    origin,
    created_at: now,
    updated_at: now
  };
  return { scene, scenes: scenes.concat(scene) };
}

function renameScene(input) {
  const payload = input || {};
  checkSnapshot(payload);
  const scenes = Array.isArray(payload.scenes) ? payload.scenes : [];
  const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
  const routines = Array.isArray(payload.routines) ? payload.routines : [];
  const now = requireDate(payload.now || new Date(), 'now');
  const name = normalizeSceneName(payload.name);
  const current = findSceneOrThrow(scenes, payload.sceneId);
  const scene = { ...current, name, updated_at: now };
  return {
    scene,
    scenes: scenes.map((item) => (item && item._id === scene._id ? scene : item)),
    tasks: tasks.map((task) => (
      task && task.scene_id === scene._id
        ? { ...task, scene_label_snapshot: name }
        : task
    )),
    routines: routines.map((routine) => (
      routine && routine.scene_id === scene._id
        ? { ...routine, scene_label_snapshot: name, updated_at: now }
        : routine
    ))
  };
}

function mergeScenes(input) {
  const payload = input || {};
  checkSnapshot(payload);
  const scenes = Array.isArray(payload.scenes) ? payload.scenes : [];
  const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
  const routines = Array.isArray(payload.routines) ? payload.routines : [];
  const now = requireDate(payload.now || new Date(), 'now');
  if (!payload.sourceId || !payload.targetId || payload.sourceId === payload.targetId) {
    throw new DomainError(
      ERROR_CODES.INVALID_MERGE_TARGET,
      '合并来源与目标场景非法'
    );
  }
  const source = findSceneOrThrow(scenes, payload.sourceId);
  const targetCurrent = findSceneOrThrow(scenes, payload.targetId);
  const target = { ...targetCurrent, updated_at: now };
  return {
    target,
    scenes: scenes
      .filter((item) => item && item._id !== source._id)
      .map((item) => (item && item._id === target._id ? target : item)),
    tasks: tasks.map((task) => (
      task && task.scene_id === source._id
        ? { ...task, scene_id: target._id, scene_label_snapshot: target.name }
        : task
    )),
    routines: routines.map((routine) => (
      routine && routine.scene_id === source._id
        ? {
          ...routine,
          scene_id: target._id,
          scene_label_snapshot: target.name,
          updated_at: now
        }
        : routine
    ))
  };
}

function deleteScene(input) {
  const payload = input || {};
  checkSnapshot(payload);
  const scenes = Array.isArray(payload.scenes) ? payload.scenes : [];
  const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
  const routines = Array.isArray(payload.routines) ? payload.routines : [];
  const now = requireDate(payload.now || new Date(), 'now');
  const source = findSceneOrThrow(scenes, payload.sceneId);
  let target = null;
  if (payload.targetSceneId !== null && payload.targetSceneId !== undefined) {
    if (payload.targetSceneId === source._id) {
      throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '删除场景的目标不能是自身');
    }
    target = findSceneOrThrow(scenes, payload.targetSceneId);
  }

  return {
    scenes: scenes.filter((item) => item && item._id !== source._id),
    tasks: tasks.map((task) => {
      if (!task || task.scene_id !== source._id) return task;
      if (task.status === 'done') {
        return {
          ...task,
          scene_id: null,
          scene_label_snapshot: source.name
        };
      }
      return {
        ...task,
        scene_id: target ? target._id : null,
        scene_label_snapshot: target ? target.name : null
      };
    }),
    routines: routines.map((routine) => {
      if (!routine || routine.scene_id !== source._id) return routine;
      return {
        ...routine,
        scene_id: target ? target._id : null,
        scene_label_snapshot: target ? target.name : null,
        updated_at: now
      };
    })
  };
}

function reorderScenes(input) {
  const payload = input || {};
  checkSnapshot(payload);
  const scenes = Array.isArray(payload.scenes) ? payload.scenes : [];
  const orderedIds = Array.isArray(payload.orderedIds) ? payload.orderedIds : [];
  const now = requireDate(payload.now || new Date(), 'now');
  const currentIds = new Set(scenes.map((scene) => scene && scene._id));
  const orderedSet = new Set(orderedIds);
  const valid = orderedIds.length === scenes.length
    && orderedSet.size === orderedIds.length
    && orderedIds.every((id) => currentIds.has(id));
  if (!valid) {
    throw new DomainError(
      ERROR_CODES.INVALID_REORDER,
      '场景排序必须包含全部当前场景且不能重复'
    );
  }
  const byId = new Map(scenes.map((scene) => [scene._id, scene]));
  return {
    scenes: orderedIds.map((id, index) => ({
      ...byId.get(id),
      order: index,
      updated_at: now
    }))
  };
}

function resolveSceneLabel(task, scenes) {
  if (!task) return null;
  if (task.scene_id) {
    const scene = (scenes || []).find((item) => item && item._id === task.scene_id);
    if (scene) return scene.name;
  }
  return task.scene_label_snapshot || null;
}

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
  const allowedKeys = new Set(['content', 'planned_at', 'scene_id']);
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

  if (Object.prototype.hasOwnProperty.call(patch, 'planned_at')) {
    let plannedDate = null;
    if (patch.planned_at !== null && patch.planned_at !== undefined && patch.planned_at !== '') {
      plannedDate = toDate(patch.planned_at);
      if (!plannedDate) {
        throw new DomainError(ERROR_CODES.INVALID_PLANNED_AT, '计划时间非法');
      }
    }
    if (isRoutine) {
      const plannedTime = plannedDate ? utc8Clock(plannedDate) : null;
      nextRoutine.planned_time = plannedTime;
      nextTask.planned_at = plannedTime
        ? plannedAtForDate(task.occurrence_date || utc8DateKey(now), plannedTime)
        : null;
      routineChanged = true;
    } else {
      nextTask.planned_at = plannedDate;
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

function isHistoryVisible(input) {
  const payload = input || {};
  const task = payload.task;
  if (!task || task.kind !== 'oneoff' || task.status !== 'done') return false;
  const completedAt = toDate(task.completed_at);
  if (!completedAt) return false;
  const now = requireDate(payload.now || new Date(), 'now');
  const elapsed = now.getTime() - completedAt.getTime();
  if (elapsed < 0) return false;
  if (payload.undoTaskId && payload.undoTaskId === task._id && elapsed < UNDO_WINDOW_MS) {
    return false;
  }
  return true;
}

function classifyTaskGroup(task, now) {
  if (!task || !['routine', 'oneoff'].includes(task.kind)) return null;
  const nowDate = requireDate(now || new Date(), 'now');
  const today = utc8DateKey(nowDate);
  const tomorrow = addUtc8Days(today, 1);
  if (task.kind === 'routine') {
    return task.occurrence_date === today ? 'today' : null;
  }
  if (!task.planned_at) return 'anytime';
  const planned = toDate(task.planned_at);
  if (!planned) return 'anytime';
  const plannedKey = utc8DateKey(planned);
  if (plannedKey < today) return 'past';
  if (plannedKey === today) return 'today';
  if (plannedKey === tomorrow) return 'tomorrow';
  return 'later';
}

function getCurrentTasks(tasks, now) {
  checkSnapshot({ tasks });
  const nowDate = requireDate(now || new Date(), 'now');
  const today = utc8DateKey(nowDate);
  return (Array.isArray(tasks) ? tasks : [])
    .filter((task) => {
      if (!task || task.status !== 'pending') return false;
      if (task.kind === 'routine') return task.occurrence_date === today;
      return task.kind === 'oneoff';
    })
    .slice()
    .sort((a, b) => {
      const ta = toDate(a.created_at);
      const tb = toDate(b.created_at);
      const diff = (tb ? tb.getTime() : 0) - (ta ? ta.getTime() : 0);
      if (diff !== 0) return diff;
      return String(a._id || '').localeCompare(String(b._id || ''));
    });
}

function sortGroupItems(items) {
  return items.slice().sort((a, b) => {
    const pa = toDate(a && a.planned_at);
    const pb = toDate(b && b.planned_at);
    const ta = pa ? pa.getTime() : Infinity;
    const tb = pb ? pb.getTime() : Infinity;
    if (ta !== tb) return ta - tb;
    const ca = toDate(a && a.created_at);
    const cb = toDate(b && b.created_at);
    const createdDiff = (ca ? ca.getTime() : 0) - (cb ? cb.getTime() : 0);
    if (createdDiff !== 0) return createdDiff;
    return String(a && a._id || '').localeCompare(String(b && b._id || ''));
  });
}

function getAllView(tasks, now, scenes = []) {
  checkSnapshot({ tasks, scenes });
  const nowDate = requireDate(now || new Date(), 'now');
  const today = utc8DateKey(nowDate);
  const buckets = {};
  const doneCounts = {};
  GROUP_ORDER.forEach((key) => {
    buckets[key] = [];
    doneCounts[key] = 0;
  });

  (Array.isArray(tasks) ? tasks : []).forEach((task) => {
    if (!task) return;
    if (task.status === 'pending') {
      if (task.kind === 'routine' && task.occurrence_date !== today) return;
      const group = classifyTaskGroup(task, nowDate);
      if (group && buckets[group]) buckets[group].push({ ...task, sceneLabel: resolveSceneLabel(task, scenes) });
      return;
    }
    if (task.status !== 'done' || utc8DateKey(task.completed_at) !== today) return;
    let group;
    if (task.kind === 'routine') {
      if (task.occurrence_date !== today) return;
      group = 'today';
    } else {
      group = classifyTaskGroup(task, nowDate);
    }
    if (group && Object.prototype.hasOwnProperty.call(doneCounts, group)) {
      doneCounts[group] += 1;
    }
  });

  return {
    groups: GROUP_ORDER.map((key) => {
      const items = sortGroupItems(buckets[key]);
      const done = doneCounts[key];
      const total = done + items.length;
      return {
        key,
        label: GROUP_LABELS[key],
        items,
        stats: { done, total, text: `${done}/${total}` }
      };
    })
  };
}

function getHomeView(tasks, scenes, now, limit) {
  checkSnapshot({ tasks, scenes });
  const current = getCurrentTasks(tasks, now);
  const rawLimit = Number(limit);
  const safeLimit = Number.isFinite(rawLimit) && rawLimit >= 0
    ? Math.floor(rawLimit)
    : 5;
  return {
    items: current.slice(0, safeLimit).map((task) => ({
      ...task,
      sceneLabel: resolveSceneLabel(task, scenes)
    })),
    total: current.length,
    limit: safeLimit
  };
}

function getSceneView(tasks, sceneId, scenes, now) {
  checkSnapshot({ tasks, scenes });
  const current = getCurrentTasks(tasks, now);
  const items = current
    .filter((task) => task.scene_id === sceneId)
    .map((task) => ({
      ...task,
      sceneLabel: resolveSceneLabel(task, scenes)
    }));
  return { sceneId, items, total: items.length };
}

function getHistoryView(tasks, scenes, now, options) {
  checkSnapshot({ tasks, scenes });
  const opts = options || {};
  const nowDate = requireDate(now || new Date(), 'now');
  const undoTaskId = opts.undoTaskId || null;
  const rawLimit = Number(opts.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.max(1, Math.min(Math.floor(rawLimit), 50))
    : 30;
  const rawSkip = Number(opts.skip);
  const skip = Number.isFinite(rawSkip) && rawSkip > 0 ? Math.floor(rawSkip) : 0;
  const all = (Array.isArray(tasks) ? tasks : [])
    .filter((task) => isHistoryVisible({ task, now: nowDate, undoTaskId }))
    .map((task) => ({
      ...task,
      sceneLabel: resolveSceneLabel(task, scenes)
    }))
    .sort((a, b) => {
      const ta = toDate(a.completed_at).getTime();
      const tb = toDate(b.completed_at).getTime();
      if (ta !== tb) return tb - ta;
      return String(b._id || '').localeCompare(String(a._id || ''));
    });
  const records = all.slice(skip, skip + limit);
  return {
    records,
    hasMore: skip + records.length < all.length,
    nextSkip: skip + records.length
  };
}

module.exports = {
  UTC8_MS,
  DAY_MS,
  UNDO_WINDOW_MS,
  MAX_CONTENT_CHARS,
  GROUP_ORDER,
  GROUP_LABELS,
  ERROR_CODES,
  DomainError,
  toDate,
  utc8DateKey,
  addUtc8Days,
  utc8DayStart,
  utc8Clock,
  normalizeContent,
  normalizeSceneName,
  createScene,
  renameScene,
  mergeScenes,
  deleteScene,
  reorderScenes,
  resolveSceneLabel,
  routineOccurrenceId,
  plannedAtForDate,
  materializeRoutineOccurrences,
  enableRoutineForTask,
  disableRoutineForTask,
  updateItem,
  completeItem,
  restoreLatestCompletion,
  deleteItem,
  isHistoryVisible,
  classifyTaskGroup,
  getCurrentTasks,
  getAllView,
  getHomeView,
  getSceneView,
  getHistoryView
};
