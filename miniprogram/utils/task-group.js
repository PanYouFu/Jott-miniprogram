/**
 * 全部待办的纯逻辑：日期分组、排序、展示字段
 *
 * 不依赖 wx / getApp，页面与无头测试共用。
 */
const {
  timestamp,
  startOfLocalDay,
  formatClock,
  formatBadgeTime,
  formatBubbleTime,
} = require('./time');

const GROUP_ORDER = ['overdue', 'today', 'tomorrow', 'later', 'anytime'];

const GROUP_LABELS = {
  overdue: '已过期',
  today: '今天',
  tomorrow: '明天',
  later: '更晚',
  anytime: '随时',
};

// 气泡 tab 用更短的字，避免 5 个 tab 显得臃肿
const GROUP_TAB_LABELS = {
  overdue: '过期',
  today: '今天',
  tomorrow: '明天',
  later: '更晚',
  anytime: '随时',
};

/** 与本地今天的日期差（天）；空/非法返回 null */
function dayDiff(remindAt, now = new Date()) {
  if (!remindAt) return null;

  const target = new Date(remindAt);
  if (isNaN(target.getTime())) return null;

  const from = startOfLocalDay(now);
  const to = startOfLocalDay(target);
  if (!from || !to) return null;

  return Math.round((to.getTime() - from.getTime()) / 86400000);
}

/**
 * 归属分组
 * 过期单独一组；无时间/非法归「随时」
 */
function classifyRemind(remindAt, now = new Date()) {
  const diff = dayDiff(remindAt, now);
  if (diff === null) return 'anytime';
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  return 'later';
}

/** 推送排序：提醒时间升序（无时间最后）→ 创建时间升序 */
function sortPending(tasks, now = new Date()) {
  return (tasks || [])
    .map((task) => ({ ...task, _ts: timestamp(task.remind_at) }))
    .sort((a, b) => {
      if (a._ts !== b._ts) return a._ts - b._ts;
      return timestamp(a.created_at) - timestamp(b.created_at);
    });
}

/** 返回固定顺序的五个分组（含空组） */
function groupPending(tasks, now = new Date()) {
  const sorted = sortPending(tasks, now);
  const buckets = {
    overdue: [],
    today: [],
    tomorrow: [],
    later: [],
    anytime: [],
  };

  sorted.forEach((task) => {
    buckets[classifyRemind(task.remind_at, now)].push(task);
  });

  return GROUP_ORDER.map((key) => ({
    key,
    label: GROUP_LABELS[key],
    tabLabel: GROUP_TAB_LABELS[key] || GROUP_LABELS[key],
    items: buckets[key],
  }));
}

/** 只保留「本地今天完成」的项 */
function filterTodayDone(tasks, now = new Date()) {
  const today = startOfLocalDay(now);
  if (!today) return [];

  return (tasks || []).filter((task) => {
    if (!task || task.status !== 'done' || !task.completed_at) return false;
    const doneDay = startOfLocalDay(task.completed_at);
    return !!doneDay && doneDay.getTime() === today.getTime();
  });
}

/** 完成时间倒序；非法时间排最后 */
function sortDone(tasks) {
  return (tasks || []).slice().sort((a, b) => {
    const ta = timestamp(a.completed_at);
    const tb = timestamp(b.completed_at);
    if (ta === Infinity && tb === Infinity) return 0;
    if (ta === Infinity) return 1;
    if (tb === Infinity) return -1;
    return tb - ta;
  });
}

/** list_id → pending 数量；零散任务（null）跳过 */
function countPendingByList(pending) {
  const counts = new Map();

  (pending || []).forEach((task) => {
    if (!task || !task.list_id) return;
    counts.set(task.list_id, (counts.get(task.list_id) || 0) + 1);
  });

  return counts;
}

/** 场景标签：`{icon} {name}`；零散/未知 → 随记 */
function sceneLabelOf(sceneId, scenes) {
  if (!sceneId) return '随记';

  const meta = (scenes || []).find((scene) => scene.id === sceneId);
  if (!meta) return '随记';

  return meta.icon ? `${meta.icon} ${meta.name}` : meta.name;
}

/**
 * 补齐展示字段
 *
 * @param {object} task
 * @param {{ scenes?: Array, now?: Date }} options
 * @returns {object}
 */
function enrichTask(task, { scenes = [], now = new Date() } = {}) {
  const isDone = task.status === 'done';
  const remindGroup = classifyRemind(task.remind_at, now);

  return {
    ...task,
    iconName: task.icon_name || null,
    iconEmoji: task.emoji || '📋',
    sceneLabel: sceneLabelOf(task.scene_id, scenes),
    groupKey: remindGroup,
    isDone,
    badgeText: isDone
      ? formatClock(task.completed_at)
      : formatBadgeTime(task.remind_at, now),
    bubbleText: formatBubbleTime(task.remind_at, now),
    badgeToday: !isDone && remindGroup === 'today',
    doneTimeLabel: isDone ? formatClock(task.completed_at) : '',
  };
}

module.exports = {
  GROUP_ORDER,
  GROUP_LABELS,
  dayDiff,
  classifyRemind,
  sortPending,
  groupPending,
  filterTodayDone,
  sortDone,
  countPendingByList,
  sceneLabelOf,
  enrichTask,
};
