'use strict';

const { ERROR_CODES, DomainError } = require('./errors');

const UTC8_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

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

module.exports = {
  UTC8_MS,
  DAY_MS,
  toDate,
  requireDate,
  assertDateKey,
  utc8DateKey,
  addUtc8Days,
  utc8DayStart,
  utc8Clock
};
