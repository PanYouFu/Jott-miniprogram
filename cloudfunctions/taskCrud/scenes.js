'use strict';

const { ERROR_CODES, DomainError } = require('./errors');
const { requireDate } = require('./utc8');
const { assertOwner, checkSnapshot } = require('./task-guards');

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
  const scene = { ...current, name, icon: payload.icon === undefined ? current.icon : normalizeOptionalText(payload.icon), updated_at: now };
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

module.exports = {
  normalizeSceneName,
  findSceneOrThrow,
  createScene,
  renameScene,
  mergeScenes,
  deleteScene,
  reorderScenes,
  resolveSceneLabel
};
