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

function utc8DayStart(dateKey) {
  const parts = String(dateKey || '').split('-').map(Number);
  if (
    parts.length !== 3
    || parts.some((n) => !Number.isInteger(n))
  ) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '日期键非法');
  }
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]) - UTC8_MS);
}

module.exports = {
  UTC8_MS,
  DAY_MS,
  toDate,
  requireDate,
  utc8DateKey,
  utc8DayStart
};
