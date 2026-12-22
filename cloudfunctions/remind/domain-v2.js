'use strict';

/**
 * Jott 交互重构 v2 — 每日回看领域纯逻辑
 *
 * 与 taskCrud 保持部署独立：本文件不 require 其他云函数目录。
 */

const UTC8_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_REVIEW_TIME = '20:30';
const TIMEZONE = 'UTC+8';
const REVIEW_STATES = Object.freeze({
  idle: 'idle',
  reserved: 'reserved',
  sent: 'sent',
  failed: 'failed'
});
const ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  INVALID_REVIEW_TIME: 'INVALID_REVIEW_TIME',
  IN_FLIGHT: 'IN_FLIGHT',
  ALREADY_RESERVED: 'ALREADY_RESERVED'
});

class DomainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}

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
    sending_at: reserved ? toDate(source.sending_at) : null,
    reserved_at: toDate(source.reserved_at),
    next_at: reserved ? toDate(source.next_at) : null,
    last_sent_at: toDate(source.last_sent_at),
    last_error: lastError,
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
    updated_at: now
  };
}

function changeDailyReviewTime(input) {
  const payload = input || {};
  const settings = payload.settings || {};
  const uid = settings.uid || settings._id;
  const current = normalizeReviewSettings(uid, settings);
  if (current.sending_at) throw new DomainError(ERROR_CODES.IN_FLIGHT, '回看正在发送');
  const time = requireReviewTime(payload.time);
  const now = requireDate(payload.now || new Date(), 'now');
  return {
    ...current,
    time,
    next_at: current.reserved ? nextReviewAt(time, now) : null,
    updated_at: now
  };
}

function getReviewState(settings) {
  const source = settings || {};
  if (source.reserved === true) return REVIEW_STATES.reserved;
  if (source.last_error) return REVIEW_STATES.failed;
  if (source.last_sent_at) return REVIEW_STATES.sent;
  return REVIEW_STATES.idle;
}

function formatReviewSummary(todayCount, tomorrowCount) {
  const parts = [];
  if (todayCount > 0) parts.push(`今天 ${todayCount} 件`);
  if (tomorrowCount > 0) parts.push(`明天 ${tomorrowCount} 件`);
  return parts.join('，');
}

function selectDailyReviewContent(input) {
  const payload = input || {};
  const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
  const now = requireDate(payload.now || new Date(), 'now');
  const todayKey = utc8DateKey(now);
  const tomorrowKey = utc8DateKey(
    new Date(utc8DayStart(todayKey).getTime() + DAY_MS)
  );
  const todayItems = [];
  const tomorrowItems = [];

  tasks.forEach((task) => {
    if (!task || task.status !== 'pending') return;
    if (task.kind === 'routine') {
      if (task.occurrence_date === todayKey) {
        todayItems.push(task);
      }
      return;
    }
    if (task.kind !== 'oneoff') return;
    const planned = toDate(task.planned_at);
    if (!planned) return;
    const plannedKey = utc8DateKey(planned);
    if (plannedKey <= todayKey) {
      todayItems.push(task);
    } else if (plannedKey === tomorrowKey) {
      tomorrowItems.push(task);
    }
  });

  const todayCount = todayItems.length;
  const tomorrowCount = tomorrowItems.length;
  return {
    todayItems,
    tomorrowItems,
    todayCount,
    tomorrowCount,
    totalCount: todayCount + tomorrowCount,
    summary: formatReviewSummary(todayCount, tomorrowCount)
  };
}

function dailyReviewLogId(dateOrNow, uid) {
  if (typeof uid !== 'string' || !uid.trim()) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, 'uid 不能为空');
  }
  const dateKey = utc8DateKey(dateOrNow);
  if (!dateKey) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '日志日期非法');
  }
  return `${dateKey}_${uid}`;
}

function buildDailyReviewLog(params) {
  const uid = params.uid;
  const now = requireDate(params.now, 'now');
  const attemptAt = params.attemptAt || now;
  const dateKey = utc8DateKey(attemptAt);
  const error = params.error === null || params.error === undefined
    ? null
    : String(params.error);
  return {
    _id: dailyReviewLogId(attemptAt, uid),
    uid,
    date: dateKey,
    status: params.status,
    task_count: params.taskCount || 0,
    summary: params.summary || '',
    sent_at: params.status === 'sent' ? now : null,
    error_code: params.errorCode || null,
    error,
    created_at: now,
    updated_at: now
  };
}

function prepareDailyReview(input) {
  const payload = input || {};
  const settings = payload.settings || {};
  const uid = settings.uid || settings._id;
  const current = normalizeReviewSettings(uid, settings);
  const now = requireDate(payload.now || new Date(), 'now');
  if (!current.reserved) {
    return { action: 'skip', reason: 'not_reserved', settings: current };
  }
  if (current.sending_at) return { action: 'skip', reason: 'in_flight', settings: current };
  if (!current.next_at) {
    return { action: 'skip', reason: 'invalid_schedule', settings: current };
  }
  if (now.getTime() < current.next_at.getTime()) {
    return { action: 'skip', reason: 'not_due', settings: current };
  }

  if ([...(payload.tasks || []), ...(payload.routines || [])].some(row => !row || row.uid !== uid)) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '回看内容归属不符');
  }
  const selection = selectDailyReviewContent({
    tasks: payload.tasks,
    now
  });
  if (selection.totalCount === 0) {
    const nextSettings = {
      ...current,
      reserved: true,
      next_at: nextReviewAt(current.time, now),
      updated_at: now
    };
    const log = buildDailyReviewLog({
      uid,
      now,
      status: 'empty',
      taskCount: 0,
      summary: ''
    });
    return {
      action: 'empty',
      settings: nextSettings,
      selection,
      log
    };
  }

  return {
    action: 'send',
    settings: { ...current, sending_at: now, updated_at: now },
    selection: { ...selection, uid, attempt: now.getTime() },
    payload: {
      summary: selection.summary,
      todayCount: selection.todayCount,
      tomorrowCount: selection.tomorrowCount,
      totalCount: selection.totalCount
    }
  };
}

function validateAttempt(current, selection) {
  if (!current.reserved || !current.sending_at || current.uid !== selection.uid
    || current.sending_at.getTime() !== selection.attempt
    || !Number.isInteger(selection.totalCount) || selection.totalCount <= 0) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '没有匹配的回看发送记录');
  }
}

function markReviewSent(input) {
  const payload = input || {};
  const settings = payload.settings || {};
  const uid = settings.uid || settings._id;
  const current = normalizeReviewSettings(uid, settings);
  if (!current.reserved) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '当前没有待兑现的回看预约');
  }
  const now = requireDate(payload.now || new Date(), 'now');
  const selection = payload.selection || {};
  validateAttempt(current, selection);
  const nextSettings = {
    ...current,
    reserved: false,
    sending_at: null,
    next_at: null,
    last_sent_at: now,
    last_error: null,
    updated_at: now
  };
  const log = buildDailyReviewLog({
    uid,
    now,
    attemptAt: current.sending_at,
    status: 'sent',
    taskCount: selection.totalCount || 0,
    summary: selection.summary || ''
  });
  return { settings: nextSettings, log };
}

function markReviewFailed(input) {
  const payload = input || {};
  const settings = payload.settings || {};
  const uid = settings.uid || settings._id;
  const current = normalizeReviewSettings(uid, settings);
  const now = requireDate(payload.now || new Date(), 'now');
  const selection = payload.selection || {};
  validateAttempt(current, selection);
  const errorCode = /^\d{1,8}$/.test(String(payload.errorCode)) ? String(payload.errorCode) : 'SEND_FAILED';
  const error = errorCode === '43101' ? '用户拒绝接收' : '发送失败';
  const nextSettings = {
    ...current,
    reserved: false,
    sending_at: null,
    next_at: null,
    last_error: { code: errorCode, message: error, at: now },
    updated_at: now
  };
  const log = buildDailyReviewLog({
    uid,
    now,
    attemptAt: current.sending_at,
    status: 'failed',
    taskCount: selection.totalCount || 0,
    summary: selection.summary || '',
    errorCode,
    error
  });
  return { settings: nextSettings, log };
}

function isDevSendAllowed(envVersion) {
  return envVersion === 'develop';
}

module.exports = {
  UTC8_MS,
  DAY_MS,
  DEFAULT_REVIEW_TIME,
  TIMEZONE,
  REVIEW_STATES,
  ERROR_CODES,
  DomainError,
  toDate,
  utc8DateKey,
  isValidReviewTime,
  defaultReviewSettings,
  normalizeReviewSettings,
  nextReviewAt,
  reserveDailyReview,
  changeDailyReviewTime,
  getReviewState,
  formatReviewSummary,
  selectDailyReviewContent,
  dailyReviewLogId,
  prepareDailyReview,
  markReviewSent,
  markReviewFailed,
  isDevSendAllowed
};
