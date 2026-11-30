/**
 * Jott — 云端时间解析
 *
 * 小程序端可能传来：
 * - 绝对 ISO：`2026-11-27T12:00:00.000Z` / `2026-11-27T20:00:00+08:00`
 * - 本地 naive：`2026-11-27T20:00:00`（旧客户端 / AI 原始字符串）
 *
 * 无时区的字符串按 UTC+8 解释，避免云函数（UTC）把它当成 20:00 UTC，
 * 结果在手机上显示成次日 04:00。
 */

const UTC8_OFFSET = '+08:00';

function parseRemindAt(value) {
  if (value === null || value === undefined || value === '') return null;

  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }

  if (typeof value === 'number') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }

  let str = String(value).trim();
  if (!str) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    str += 'T00:00:00';
  }
  str = str.replace(' ', 'T');

  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(str);
  const normalized = hasZone ? str : `${str}${UTC8_OFFSET}`;
  const d = new Date(normalized);
  return isNaN(d.getTime()) ? null : d;
}

module.exports = { parseRemindAt };
