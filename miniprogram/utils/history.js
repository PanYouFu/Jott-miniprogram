/**
 * Jott — F8 历史记录展示纯逻辑
 *
 * 服务端负责 7 天窗口和分页；客户端负责字段展示、自然月分组和去重合并。
 */

const UTC8_MS = 8 * 60 * 60 * 1000;

const GROUPS = [
  { key: 'current', label: '本月归档', countKey: 'currentMonth' },
  { key: 'previous', label: '上月归档', countKey: 'previousMonth' },
  { key: 'earlier', label: '更早', countKey: 'earlier' },
];

function toDate(value) {
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

function utc8Parts(value) {
  const date = toDate(value);
  if (!date) return null;
  const shifted = new Date(date.getTime() + UTC8_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
  };
}

function groupKeyFor(completedAt, now = new Date()) {
  const target = utc8Parts(completedAt);
  const current = utc8Parts(now);
  if (!target || !current) return 'earlier';

  const currentIndex = current.year * 12 + current.month;
  const targetIndex = target.year * 12 + target.month;

  if (targetIndex === currentIndex) return 'current';
  if (targetIndex === currentIndex - 1) return 'previous';
  return 'earlier';
}

function formatHistoryDate(completedAt) {
  const parts = utc8Parts(completedAt);
  if (!parts) return '';
  return `${parts.month + 1}月${parts.day}日`;
}

function sceneLabel(sceneId, scenes) {
  if (!sceneId || !Array.isArray(scenes)) return '记一下';
  const scene = scenes.find((item) => item && item.id === sceneId);
  return scene ? (scene.name || '记一下') : '记一下';
}

function normalizeHistoryRecord(raw, options = {}) {
  if (!raw || !raw._id) return null;

  const completedAt = toDate(raw.completed_at);
  if (!completedAt) return null;

  return {
    _id: raw._id,
    content: String(raw.content || '').trim(),
    sceneId: raw.scene_id || null,
    sceneLabel: sceneLabel(raw.scene_id, options.scenes),
    completedAt: completedAt.toISOString(),
    dateLabel: formatHistoryDate(completedAt),
    listId: raw.list_id || null,
    completed: true,
  };
}

function mergeHistoryPage(existing, incoming) {
  const byId = new Map();

  (existing || []).forEach((item) => {
    if (item && item._id) byId.set(item._id, item);
  });
  (incoming || []).forEach((item) => {
    if (item && item._id && !byId.has(item._id)) byId.set(item._id, item);
  });

  return [...byId.values()].sort((a, b) => {
    return new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime();
  });
}

function groupHistory(records, counts, now = new Date()) {
  const buckets = new Map(
    GROUPS.map((group) => [group.key, { ...group, count: 0, items: [] }])
  );

  (records || []).forEach((record) => {
    const key = groupKeyFor(record.completedAt, now);
    const bucket = buckets.get(key);
    if (bucket) bucket.items.push(record);
  });

  return GROUPS.map((definition) => {
    const bucket = buckets.get(definition.key);
    const rawCount = counts && Number(counts[definition.countKey]);
    const count = Number.isFinite(rawCount) && rawCount >= 0
      ? Math.max(rawCount, bucket.items.length)
      : bucket.items.length;

    return {
      key: definition.key,
      label: definition.label,
      count,
      items: bucket.items,
    };
  }).filter((group) => group.items.length > 0);
}

module.exports = {
  GROUPS,
  toDate,
  utc8Parts,
  groupKeyFor,
  formatHistoryDate,
  sceneLabel,
  normalizeHistoryRecord,
  mergeHistoryPage,
  groupHistory,
};
