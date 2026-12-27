'use strict';

const { toDate, requireDate, utc8DateKey, addUtc8Days } = require('./utc8');
const { checkSnapshot } = require('./task-guards');
const { resolveSceneLabel } = require('./scenes');
const { UNDO_WINDOW_MS } = require('./items');

const GROUP_ORDER = Object.freeze(['past', 'today', 'tomorrow', 'later', 'anytime']);
const GROUP_LABELS = Object.freeze({
  past: '以往',
  today: '今天',
  tomorrow: '明天',
  later: '更晚',
  anytime: '随时'
});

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
  const planned = toDate(task.planned_at);
  const plannedKey = planned ? utc8DateKey(planned)
    : (typeof task.planned_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(task.planned_date) ? task.planned_date : null);
  if (!plannedKey) return 'anytime';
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

function countCurrentTasksByScene(currentTasks, scenes) {
  const counts = {};
  (Array.isArray(scenes) ? scenes : []).forEach((scene) => {
    if (scene && scene._id) counts[scene._id] = 0;
  });
  (Array.isArray(currentTasks) ? currentTasks : []).forEach((task) => {
    if (task && task.scene_id && Object.prototype.hasOwnProperty.call(counts, task.scene_id)) {
      counts[task.scene_id] += 1;
    }
  });
  return counts;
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
    limit: safeLimit,
    sceneCounts: countCurrentTasksByScene(current, scenes)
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
  return {
    sceneId,
    items,
    total: items.length,
    sceneCounts: countCurrentTasksByScene(current, scenes)
  };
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
  GROUP_ORDER,
  GROUP_LABELS,
  isHistoryVisible,
  classifyTaskGroup,
  getCurrentTasks,
  countCurrentTasksByScene,
  getAllView,
  getHomeView,
  getSceneView,
  getHistoryView
};
