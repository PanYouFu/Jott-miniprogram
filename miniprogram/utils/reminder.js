/**
 * Jott — F7 提醒共享工具（纯函数，小程序端）
 *
 * 默认三档、时间校验、设置归一化、提示卡可见性、资料卡统计格式化。
 * 云函数侧有一份同口径实现（cloudfunctions/remind/settings.js），因为两边不同包。
 */

const TEMPLATE_ID = 'LPRr2vYacRme6jsQCSItnSSX2D5plRX5zWygsmVNlO8';

const SLOT_ORDER = ['morning', 'noon', 'evening'];

const DEFAULT_TIMES = Object.freeze([
  Object.freeze({ key: 'morning', time: '08:30', enabled: true }),
  Object.freeze({ key: 'noon', time: '13:30', enabled: true }),
  Object.freeze({ key: 'evening', time: '20:30', enabled: true }),
]);

const SLOT_LABELS = Object.freeze({
  morning: '早间提醒',
  noon: '午间提醒',
  evening: '晚间提醒',
});

const SLOT_HINTS = Object.freeze({
  morning: '出门·晨间待办',
  noon: '午休·下午规划',
  evening: '复盘·明日准备',
});

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function isValidTime(value) {
  return typeof value === 'string' && TIME_RE.test(value);
}

function minutesOf(value) {
  if (!isValidTime(value)) return null;
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function cloneTimes(times) {
  return (times || []).map((t) => ({
    key: t.key,
    time: t.time,
    enabled: !!t.enabled,
  }));
}

function defaultSettings() {
  return {
    enabled: false,
    times: DEFAULT_TIMES.map((t) => ({ ...t })),
    prompted_at: null,
  };
}

/** 补全缺失档位、非法时间回默认、保持 morning/noon/evening 顺序 */
function normalizeTimes(times) {
  const source = Array.isArray(times) ? times : [];
  const byKey = {};

  source.forEach((item) => {
    if (item && SLOT_ORDER.includes(item.key)) {
      byKey[item.key] = item;
    }
  });

  return SLOT_ORDER.map((key) => {
    const fallback = DEFAULT_TIMES.find((t) => t.key === key);
    const item = byKey[key] || {};
    return {
      key,
      time: isValidTime(item.time) ? item.time : fallback.time,
      enabled: typeof item.enabled === 'boolean' ? item.enabled : fallback.enabled,
    };
  });
}

/**
 * 校验用户提交的三档。
 * 必须三档齐全、HH:mm、严格递增（早 < 午 < 晚）。
 */
function validateTimes(times) {
  if (!Array.isArray(times) || times.length !== SLOT_ORDER.length) {
    return { ok: false, error: '三档提醒时间不完整' };
  }

  const byKey = {};
  for (const item of times) {
    if (!item || !SLOT_ORDER.includes(item.key)) {
      return { ok: false, error: '提醒档位非法' };
    }
    if (!isValidTime(item.time)) {
      return { ok: false, error: '提醒时间格式应为 HH:mm' };
    }
    if (byKey[item.key]) {
      return { ok: false, error: '提醒档位重复' };
    }
    byKey[item.key] = item;
  }

  const minutes = SLOT_ORDER.map((key) => minutesOf(byKey[key].time));
  for (let i = 1; i < minutes.length; i += 1) {
    if (minutes[i] <= minutes[i - 1]) {
      return { ok: false, error: '时间需按早→午→晚顺序' };
    }
  }

  return { ok: true, error: '' };
}

function hasEnabledSlot(times) {
  return (times || []).some((t) => t && t.enabled);
}

function normalizeSettings(raw) {
  const source = raw || {};
  return {
    enabled: source.enabled === true,
    times: normalizeTimes(source.times),
    prompted_at: source.prompted_at || null,
  };
}

/** 首次提示卡：未开启且从未提示过 */
function isReminderCardVisible(settings) {
  const s = settings || {};
  return s.enabled !== true && !s.prompted_at;
}

function formatTimesSummary(times) {
  return normalizeTimes(times).map((t) => t.time).join(' / ');
}

function startOfLocalDay(value) {
  const d = value ? new Date(value) : new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * 资料卡第二行：
 * - 有任务：`已记录 127 件事 · 使用 34 天`
 * - 无任务：`刚刚开始`
 */
function formatProfileDays(totalCount, firstCreatedAt, now) {
  const count = Number(totalCount) || 0;
  if (!count || !firstCreatedAt) {
    return { totalText: '', daysText: '', line: '刚刚开始' };
  }

  const first = new Date(firstCreatedAt);
  if (isNaN(first.getTime())) {
    return { totalText: `已记录 ${count} 件事`, daysText: '', line: `已记录 ${count} 件事` };
  }

  const today = now ? new Date(now) : new Date();
  const days = Math.max(
    1,
    Math.floor((startOfLocalDay(today) - startOfLocalDay(first)) / 86400000) + 1
  );

  return {
    totalText: `已记录 ${count} 件事`,
    daysText: `使用 ${days} 天`,
    line: `已记录 ${count} 件事 · 使用 ${days} 天`,
  };
}

/** thing2 最多 20 个字符，按 Unicode 码点截断，超出补 … */
function truncateSummary(text, max = 20) {
  const chars = Array.from(String(text || '').trim());
  if (chars.length <= max) return chars.join('');
  if (max <= 1) return '…';
  return chars.slice(0, max - 1).join('') + '…';
}

function cacheSettings(settings) {
  try {
    wx.setStorageSync('reminderSettings', settings);
  } catch (err) {
    // 缓存失败不影响主流程
  }
}

function readCachedSettings() {
  try {
    const cached = wx.getStorageSync('reminderSettings');
    return cached && typeof cached === 'object' ? normalizeSettings(cached) : null;
  } catch (err) {
    return null;
  }
}

module.exports = {
  TEMPLATE_ID,
  SLOT_ORDER,
  DEFAULT_TIMES,
  SLOT_LABELS,
  SLOT_HINTS,
  isValidTime,
  minutesOf,
  defaultSettings,
  normalizeTimes,
  validateTimes,
  hasEnabledSlot,
  normalizeSettings,
  isReminderCardVisible,
  formatTimesSummary,
  formatProfileDays,
  truncateSummary,
  cacheSettings,
  readCachedSettings,
};
