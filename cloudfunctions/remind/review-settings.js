'use strict';

const { ERROR_CODES, DomainError } = require('./errors');
const { DAY_MS, toDate, requireDate, utc8DateKey, utc8DayStart } = require('./utc8');

const DEFAULT_REVIEW_TIME = '20:30';
const TIMEZONE = 'UTC+8';
const REVIEW_STATES = Object.freeze({
  idle: 'idle',
  reserved: 'reserved',
  sent: 'sent',
  failed: 'failed',
  unknown: 'unknown'
});

function isValidReviewTime(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function requireReviewTime(value) {
  if (!isValidReviewTime(value)) {
    throw new DomainError(
      ERROR_CODES.INVALID_REVIEW_TIME,
      '每日回看时间格式应为 HH:MM'
    );
  }
  return value;
}

function defaultReviewSettings(uid) {
  if (typeof uid !== 'string' || !uid.trim()) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, 'uid 不能为空');
  }
  return {
    _id: uid,
    uid,
    time: DEFAULT_REVIEW_TIME,
    timezone: TIMEZONE,
    reserved: false,
    sending_at: null,
    reserved_at: null,
    next_at: null,
    last_sent_at: null,
    last_error: null,
    delivery_unknown_at: null,
    updated_at: null
  };
}

function normalizeReviewSettings(uid, raw) {
  if (typeof uid !== 'string' || !uid.trim()) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, 'uid 不能为空');
  }
  const source = raw && typeof raw === 'object' ? raw : {};
  if ((source.uid && source.uid !== uid) || (source._id && source._id !== uid)) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '预约归属不符');
  }
  const reserved = source.reserved === true;
  let lastError = null;
  if (source.last_error && typeof source.last_error === 'object') {
    lastError = {
      code: source.last_error.code || 'SEND_FAILED',
      message: source.last_error.message || '发送失败',
      at: toDate(source.last_error.at)
    };
  }
  return {
    _id: uid,
    uid,
    time: isValidReviewTime(source.time) ? source.time : DEFAULT_REVIEW_TIME,
    timezone: TIMEZONE,
    reserved,
    reservationId: source.reservationId || null,
    attemptId: source.attemptId || null,
    sending_at: reserved ? toDate(source.sending_at) : null,
    reserved_at: toDate(source.reserved_at),
    next_at: reserved ? toDate(source.next_at) : null,
    last_sent_at: toDate(source.last_sent_at),
    last_error: lastError,
    delivery_unknown_at: reserved ? null : toDate(source.delivery_unknown_at),
    updated_at: toDate(source.updated_at)
  };
}

function nextReviewAt(time, now) {
  const reviewTime = requireReviewTime(time);
  const nowDate = requireDate(now || new Date(), 'now');
  const todayKey = utc8DateKey(nowDate);
  const [hours, minutes] = reviewTime.split(':').map(Number);
  let candidate = new Date(
    utc8DayStart(todayKey).getTime() + (hours * 60 + minutes) * 60 * 1000
  );
  if (candidate.getTime() <= nowDate.getTime()) {
    candidate = new Date(candidate.getTime() + DAY_MS);
  }
  return candidate;
}

function reserveDailyReview(input) {
  const payload = input || {};
  const uid = payload.uid || (payload.settings && (payload.settings.uid || payload.settings._id));
  const current = normalizeReviewSettings(uid, payload.settings);
  if (current.delivery_unknown_at) {
    throw new DomainError(
      ERROR_CODES.REVIEW_UNKNOWN,
      '上次回看结果待确认，请先核实是否收到'
    );
  }
  if (current.reserved) {
    throw new DomainError(
      ERROR_CODES.ALREADY_RESERVED,
      '这次回看已预约，请勿重复消耗授权'
    );
  }
  const now = requireDate(payload.now || new Date(), 'now');
  const time = payload.time === undefined || payload.time === null
    ? current.time
    : requireReviewTime(payload.time);
  return {
    ...current,
    time,
    timezone: TIMEZONE,
    reserved: true,
    reserved_at: now,
    next_at: nextReviewAt(time, now),
    last_error: null,
    delivery_unknown_at: null,
    updated_at: now
  };
}

function changeDailyReviewTime(input) {
  const payload = input || {};
  const settings = payload.settings || {};
  const uid = settings.uid || settings._id;
  const current = normalizeReviewSettings(uid, settings);
  if (current.sending_at) throw new DomainError(ERROR_CODES.IN_FLIGHT, '回看正在发送');
  if (current.delivery_unknown_at) {
    throw new DomainError(ERROR_CODES.REVIEW_UNKNOWN, '上次回看结果待确认，请先核实是否收到');
  }
  const time = requireReviewTime(payload.time);
  const now = requireDate(payload.now || new Date(), 'now');
  return {
    ...current,
    time,
    next_at: current.reserved ? nextReviewAt(time, now) : null,
    updated_at: now
  };
}

function resolveReviewUnknown(input) {
  const payload = input || {};
  if (typeof payload.received !== 'boolean') {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, 'received 必须是布尔值');
  }
  const settings = payload.settings || {};
  const uid = settings.uid || settings._id;
  const current = normalizeReviewSettings(uid, settings);
  if (!current.delivery_unknown_at) {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '当前没有待核实的回看');
  }
  const now = requireDate(payload.now || new Date(), 'now');
  if (payload.received === true) {
    return {
      ...current,
      last_sent_at: current.delivery_unknown_at,
      last_error: null,
      delivery_unknown_at: null,
      updated_at: now
    };
  }
  return {
    ...current,
    last_error: { code: 'NOT_RECEIVED', message: '未收到上次回看', at: now },
    delivery_unknown_at: null,
    updated_at: now
  };
}

function getReviewState(settings) {
  const source = settings || {};
  if (source.reserved === true) return REVIEW_STATES.reserved;
  if (source.delivery_unknown_at) return REVIEW_STATES.unknown;
  if (source.last_error) return REVIEW_STATES.failed;
  if (source.last_sent_at) return REVIEW_STATES.sent;
  return REVIEW_STATES.idle;
}

module.exports = {
  DEFAULT_REVIEW_TIME,
  TIMEZONE,
  REVIEW_STATES,
  isValidReviewTime,
  defaultReviewSettings,
  normalizeReviewSettings,
  nextReviewAt,
  reserveDailyReview,
  changeDailyReviewTime,
  resolveReviewUnknown,
  getReviewState
};
