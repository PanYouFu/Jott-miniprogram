/**
 * Jott — F8 历史记录纯逻辑
 *
 * 历史窗口固定按 UTC+8 自然日计算：
 * - 完成日 <= 今天往前 7 天，才进入历史。
 * - 分组只使用稳定的自然月边界。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const UTC8_MS = 8 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 50;

function toDate(value) {
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

/**
 * 计算当前 UTC+8 自然日下的历史边界。
 *
 * @param {Date|string|number} now
 * @returns {{cutoff: Date, currentMonthStart: Date, previousMonthStart: Date}}
 */
function historyWindow(now = new Date()) {
  const current = toDate(now);
  if (!current) throw new TypeError('now 非法');

  const shifted = new Date(current.getTime() + UTC8_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();

  const todayStart = Date.UTC(year, month, day) - UTC8_MS;
  const currentMonthStart = Date.UTC(year, month, 1) - UTC8_MS;
  const previousMonthStart = Date.UTC(year, month - 1, 1) - UTC8_MS;

  return {
    cutoff: new Date(todayStart - 7 * DAY_MS),
    currentMonthStart: new Date(currentMonthStart),
    previousMonthStart: new Date(previousMonthStart),
  };
}

/**
 * @param {string|Date|number|null} completedAt
 * @param {Date|string|number} now
 * @returns {boolean}
 */
function isHistoryEligible(completedAt, now = new Date()) {
  const completed = toDate(completedAt);
  if (!completed) return false;
  return completed.getTime() <= historyWindow(now).cutoff.getTime();
}

/**
 * 分页参数只接受 1–50 条和 0 以上 skip。
 *
 * @param {{limit?: number, skip?: number}} input
 * @returns {{limit: number, skip: number}}
 */
function safePagination(input = {}) {
  const rawLimit = Number(input && input.limit);
  const rawSkip = Number(input && input.skip);

  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(Math.floor(rawLimit), MAX_LIMIT)
    : DEFAULT_LIMIT;
  const skip = Number.isFinite(rawSkip) && rawSkip > 0
    ? Math.floor(rawSkip)
    : 0;

  return { limit, skip };
}

/**
 * 裁剪返回字段，避免把 _openid、日志等无关数据发给客户端。
 *
 * @param {object} record
 * @returns {object|null}
 */
function projectRecord(record) {
  if (!record || !record._id) return null;

  const completedAt = toDate(record.completed_at);
  if (!completedAt) return null;

  return {
    _id: record._id,
    content: String(record.content || ''),
    scene_id: record.scene_id || null,
    completed_at: completedAt,
    list_id: record.list_id || null,
  };
}

module.exports = {
  DAY_MS,
  UTC8_MS,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  toDate,
  historyWindow,
  isHistoryEligible,
  safePagination,
  projectRecord,
};
