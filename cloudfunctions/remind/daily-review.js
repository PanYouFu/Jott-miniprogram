'use strict';

const { ERROR_CODES, DomainError } = require('./errors');
const { DAY_MS, toDate, requireDate, utc8DateKey, utc8DayStart } = require('./utc8');
const { normalizeReviewSettings, nextReviewAt } = require('./review-settings');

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
    const plannedKey = planned
      ? utc8DateKey(planned)
      : (typeof task.planned_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(task.planned_date)
        ? task.planned_date : null);
    if (!plannedKey) return;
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

function buildDailyReviewLog(params) {
  const uid = params.uid;
  const now = requireDate(params.now, 'now');
  const attemptAt = params.attemptAt || now;
  const dateKey = utc8DateKey(attemptAt);
  const error = params.error === null || params.error === undefined
    ? null
    : String(params.error);
  return {
    _id: params.attemptId,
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
      attemptId: payload.attemptId,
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
    settings: { ...current, attemptId: payload.attemptId, sending_at: now, updated_at: now },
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
    delivery_unknown_at: null,
    updated_at: now
  };
  const log = buildDailyReviewLog({
    uid,
    now,
    attemptAt: current.sending_at,
    attemptId: current.attemptId,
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
    delivery_unknown_at: null,
    updated_at: now
  };
  const log = buildDailyReviewLog({
    uid,
    now,
    attemptAt: current.sending_at,
    attemptId: current.attemptId,
    status: 'failed',
    taskCount: selection.totalCount || 0,
    summary: selection.summary || '',
    errorCode,
    error
  });
  return { settings: nextSettings, log };
}

function markReviewUnknown(input) {
  const payload = input || {};
  const settings = payload.settings || {};
  const uid = settings.uid || settings._id;
  const current = normalizeReviewSettings(uid, settings);
  const now = requireDate(payload.now || new Date(), 'now');
  const selection = payload.selection || {};
  validateAttempt(current, selection);
  const nextSettings = {
    ...current,
    reserved: false,
    sending_at: null,
    next_at: null,
    last_error: null,
    delivery_unknown_at: now,
    updated_at: now
  };
  const errorCode = 'DELIVERY_UNKNOWN';
  const error = '发送结果待确认';
  const log = buildDailyReviewLog({
    uid,
    now,
    attemptAt: current.sending_at,
    attemptId: current.attemptId,
    status: 'unknown',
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
  formatReviewSummary,
  selectDailyReviewContent,
  prepareDailyReview,
  markReviewSent,
  markReviewFailed,
  markReviewUnknown,
  isDevSendAllowed
};
