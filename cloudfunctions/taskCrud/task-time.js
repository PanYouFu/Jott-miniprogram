'use strict';
const { DomainError, ERROR_CODES } = require('./errors');

const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

function normalizeExactPlan(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !ISO_RE.test(value)) {
    throw new DomainError(ERROR_CODES.INVALID_PLANNED_AT, '计划时间无效');
  }
  const parsed = new Date(value);
  const day = value.slice(0, 10);
  const validDay = new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) === day;
  if (!Number.isFinite(parsed.getTime()) || !validDay || Number(value.slice(11, 13)) >= 24
    || Number(value.slice(14, 16)) >= 60) {
    throw new DomainError(ERROR_CODES.INVALID_PLANNED_AT, '计划时间无效');
  }
  return parsed;
}

function normalizePlannedDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !DATE_RE.test(value)) {
    throw new DomainError(ERROR_CODES.INVALID_PLANNED_AT, '计划日期无效');
  }
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new DomainError(ERROR_CODES.INVALID_PLANNED_AT, '计划日期无效');
  }
  return value;
}

function normalizeTimeText(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '模糊时间无效');
  const text = value.trim();
  if (!text || Array.from(text).length > 30 || CONTROL_RE.test(text)) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '模糊时间无效');
  }
  return text;
}

/** 校验三个时间字段互斥，返回标准空值/值。 */
function normalizeScheduleFields(input, options = {}) {
  const plannedAt = normalizeExactPlan(input.planned_at);
  const plannedDate = normalizePlannedDate(input.planned_date);
  const timeText = normalizeTimeText(input.time_text);
  const count = [plannedAt, plannedDate, timeText].filter((value) => value !== null).length;
  if (count > 1) throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '计划时间只能有一种精度');
  if (options.routine && plannedDate) {
    return { planned_at: plannedAt || null, planned_date: null, time_text: timeText && !plannedAt ? null : null };
  }
  return { planned_at: plannedAt || null, planned_date: plannedDate, time_text: plannedAt || plannedDate ? null : timeText };
}

module.exports = { normalizeExactPlan, normalizePlannedDate, normalizeTimeText, normalizeScheduleFields };
