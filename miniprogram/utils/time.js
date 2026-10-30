/**
 * 时间工具 — 首页胶囊 / 清单页共用
 */

/**
 * 转时间戳，用于排序
 * 非法或空值返回 Infinity（配合升序排序时自然排到最后）
 *
 * @param {string|Date|null} value
 * @returns {number}
 */
function timestamp(value) {
  if (!value) return Infinity;
  const t = new Date(value).getTime();
  return isNaN(t) ? Infinity : t;
}

/**
 * 格式化为展示用短文本
 *
 * @param {string|Date|null} remindAt
 * @returns {string|null} 如 "今天 15:00"、"明天"、"8月3日"
 */
function formatRemindTime(remindAt) {
  if (!remindAt) return null;

  const d = new Date(remindAt);
  if (isNaN(d.getTime())) return null;

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today.getTime() + 86400000);
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());

  const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const dateStr = `${d.getMonth() + 1}月${d.getDate()}日`;

  if (target.getTime() === today.getTime()) {
    return `今天 ${timeStr}`;
  }
  if (target.getTime() === tomorrow.getTime()) {
    return d.getHours() ? `明天 ${timeStr}` : '明天';
  }
  return dateStr;
}

module.exports = { timestamp, formatRemindTime };
