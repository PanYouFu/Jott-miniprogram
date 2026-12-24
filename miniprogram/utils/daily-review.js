'use strict';

const api = require('./interaction-api');
const {newRequestId} = require('./capture-draft');

const TEMPLATE_ID = 'LPRr2vYacRme6jsQCSItnSSX2D5plRX5zWygsmVNlO8';

const DAY = 86400000;
const OFFSET = 8 * 3600000;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validTime(value) {
  return typeof value === 'string' && TIME_RE.test(value) ? value : null;
}

function utc8Key(ms) {
  return new Date(ms + OFFSET).toISOString().slice(0, 10);
}

/** 与 remind/review-settings.js 的 nextReviewAt 同口径，返回下一次 UTC 毫秒。 */
function nextReviewAt(time, now = Date.now()) {
  const valid = validTime(time) || '20:30';
  const [hours, minutes] = valid.split(':').map(Number);
  const today = utc8Key(now);
  const dayStart = Date.parse(today + 'T00:00:00+08:00');
  let candidate = dayStart + (hours * 60 + minutes) * 60000;
  if (candidate <= now) candidate += DAY;
  return candidate;
}

function slotWord(ms, now = Date.now()) {
  const hour = Number(new Date(ms + OFFSET).toISOString().slice(11, 13));
  const sameDay = utc8Key(ms) === utc8Key(now);
  if (sameDay) return hour >= 18 ? '今晚' : hour >= 12 ? '今天' : '今早';
  return hour >= 18 ? '明晚' : hour >= 12 ? '明天' : '明早';
}

function stateOf(payload) {
  const state = payload && payload.state;
  return ['idle', 'reserved', 'sent', 'failed', 'unknown'].includes(state) ? state : 'idle';
}

/** 将服务端四态转换为「我的」摘要、设置层状态与按钮文案。 */
function describeReview(payload, now = Date.now()) {
  if (!payload || typeof payload !== 'object') return null;
  const settings = payload.settings || {};
  const state = stateOf(payload);
  const time = validTime(settings.time) || '20:30';
  const upcoming = state === 'reserved' && settings.next_at
    ? Date.parse(settings.next_at)
    : nextReviewAt(time, now);
  const safeUpcoming = Number.isFinite(upcoming) ? upcoming : nextReviewAt(time, now);
  const word = slotWord(safeUpcoming, now);
  const nextAt = new Date(safeUpcoming).toISOString();
  const lastSentAt = settings.last_sent_at || null;
  if (state === 'unknown') {
    return {
      state, time, nextAt, lastSentAt,
      summary: '送达待确认', statusText: '上次回看结果待确认',
      hint: '请确认微信里是否收到上次回看，确认前不会自动重发',
      actionLabel: '先确认结果',
      canReserve: false, canEditTime: false, booked: false, needsCheck: true
    };
  }
  if (state === 'reserved') {
    return {
      state, time, nextAt, lastSentAt,
      summary: word + ' ' + time + ' · 已预约',
      statusText: '已预约 · ' + word + ' ' + time,
      hint: '一次预约 · 提醒一次',
      actionLabel: '已约好' + word,
      canReserve: false, canEditTime: true, booked: true, needsCheck: false
    };
  }
  if (state === 'sent') {
    return {
      state, time, nextAt, lastSentAt,
      summary: '已送达', statusText: '已送达', hint: '下一次回看可以继续预约',
      actionLabel: '预约' + word + '回看',
      canReserve: true, canEditTime: true, booked: false, needsCheck: false
    };
  }
  if (state === 'failed') {
    return {
      state, time, nextAt, lastSentAt,
      summary: '发送失败', statusText: '发送失败', hint: '可以重新预约下一次',
      actionLabel: '重新预约',
      canReserve: true, canEditTime: true, booked: false, needsCheck: false
    };
  }
  return {
    state: 'idle', time, nextAt, lastSentAt,
    summary: '未预约', statusText: '下一次回看未预约', hint: '一次预约 · 提醒一次',
    actionLabel: '预约' + word + '回看',
    canReserve: true, canEditTime: true, booked: false, needsCheck: false
  };
}

const ERROR_TEXT = {
  ALREADY_RESERVED: '已经预约过了，请查看当前状态',
  IN_FLIGHT: '回看正在发送，请稍后再试',
  REVIEW_UNKNOWN: '上次回看结果待确认，请先核实是否收到',
  INVALID_STATE: '当前状态已变化，请重新确认',
  INVALID_REVIEW_TIME: '时间格式不对，请重新选择',
  REQUEST_EXPIRED: '这次请求已过期，请重新操作',
  CONFLICT: '状态有变化，已为你重新读取',
  INVALID_ARGUMENT: '请求参数不正确，请重试',
  INTERNAL: '服务暂时不可用，请稍后重试'
};

function friendlyError(err) {
  const code = err && err.code;
  if (code && ERROR_TEXT[code]) return ERROR_TEXT[code];
  if (err && err.retryable) return '网络不太好，请重试';
  return (err && err.message) || '暂时没能完成，请重试';
}

/** 全部页推送续约栏文案：按真实下一次时间和本次送达时间生成，避免固定写「今晚/明晚」。 */
function digestBar(info, now = Date.now()) {
  if (info && info.needsCheck) {
    return {booked:false, needsCheck:true, statusText:'上次回看结果待确认', actionLabel:'待确认'};
  }
  if (info && info.booked) {
    const word = String(info.actionLabel || '').replace(/^已约好/, '') || '明晚';
    return {booked:true, needsCheck:false, statusText: word + '会再轻声提醒你', actionLabel:'已约好' + word};
  }
  const time = validTime(info && info.time) || '20:30';
  const nextMs = info && info.nextAt ? Date.parse(info.nextAt) : NaN;
  const word = slotWord(Number.isFinite(nextMs) ? nextMs : nextReviewAt(time, now), now);
  let seenWord = '这次';
  const sentMs = info && info.lastSentAt ? Date.parse(info.lastSentAt) : NaN;
  if (Number.isFinite(sentMs) && utc8Key(sentMs) === utc8Key(now)) {
    const hour = Number(new Date(sentMs + OFFSET).toISOString().slice(11, 13));
    seenWord = hour >= 18 ? '今晚' : hour >= 12 ? '今天' : '今早';
  }
  return {booked:false, needsCheck:false, statusText:seenWord + '已经看过了', actionLabel:'预约' + word + '回看'};
}

function isRetryable(err) {
  return !err || !err.code || err.code === 'INTERNAL' || err.code === 'INVALID_RESPONSE' || err.retryable === true;
}

function defaultSubscribe() {
  return new Promise((resolve) => {
    if (typeof wx === 'undefined' || typeof wx.requestSubscribeMessage !== 'function') {
      resolve({status: 'unsupported'});
      return;
    }
    try {
      wx.requestSubscribeMessage({
        tmplIds: [TEMPLATE_ID],
        success: res => resolve({status: res && res[TEMPLATE_ID] === 'accept' ? 'accept' : 'reject'}),
        fail: error => resolve({status: 'error', error})
      });
    } catch (error) {
      resolve({status: 'error', error});
    }
  });
}

/**
 * 每个页面持有一个实例。预约已获授权后若网络失败，下次重试直接复用 pending requestId，
 * 不再重复弹订阅授权，避免一次重试消耗两次授权。
 */
function createDailyReviewClient(deps = {}) {
  const invoke = deps.invoke || ((data) => api.invoke('remind', data));
  const subscribe = deps.subscribe || defaultSubscribe;
  const now = deps.now || (() => Date.now());
  const makeId = deps.newRequestId || newRequestId;
  const pending = new Map();

  async function getSettings() {
    const payload = await invoke({action: 'getDailyReviewSettings'});
    return payload;
  }

  async function submitReserve(key, time) {
    if (!pending.has(key)) pending.set(key, makeId(now()));
    const data = {action: 'reserveDailyReview', requestId: pending.get(key)};
    if (time) data.time = time;
    try {
      const payload = await invoke(data);
      pending.delete(key);
      return {ok: true, payload, info: describeReview(payload, now())};
    } catch (err) {
      if (!isRetryable(err)) pending.delete(key);
      return {ok: false, code: err && err.code || '', error: friendlyError(err), retryable: isRetryable(err)};
    }
  }

  async function reserve(time) {
    const key = 'reserve:' + (validTime(time) || '');
    if (!pending.has(key)) {
      const granted = await subscribe();
      if (granted.status === 'unsupported') return {ok: false, code: 'UNSUPPORTED', error: '当前微信版本不支持订阅消息'};
      if (granted.status === 'error') return {ok: false, code: 'SUBSCRIBE_FAILED', error: '订阅授权失败，请重试'};
      if (granted.status !== 'accept') return {ok: false, code: 'DENIED', error: '需要允许订阅消息，才能预约回看'};
    }
    return submitReserve(key, validTime(time) || '');
  }

  async function changeTime(time) {
    const valid = validTime(time);
    if (!valid) return {ok: false, code: 'INVALID_REVIEW_TIME', error: ERROR_TEXT.INVALID_REVIEW_TIME};
    const key = 'change:' + valid;
    if (!pending.has(key)) pending.set(key, makeId(now()));
    try {
      const payload = await invoke({action: 'changeDailyReviewTime', requestId: pending.get(key), time: valid});
      pending.delete(key);
      return {ok: true, payload, info: describeReview(payload, now())};
    } catch (err) {
      if (!isRetryable(err)) pending.delete(key);
      return {ok: false, code: err && err.code || '', error: friendlyError(err), retryable: isRetryable(err)};
    }
  }

  async function resolveUnknown(received) {
    if (typeof received !== 'boolean') {
      return {ok:false, code:'INVALID_ARGUMENT', error:'请选择是否收到上次回看'};
    }
    const key = 'resolve:' + received;
    if (!pending.has(key)) pending.set(key, makeId(now()));
    try {
      const payload = await invoke({action:'resolveDailyReviewUnknown',requestId:pending.get(key),received});
      pending.delete(key);
      return {ok:true, payload, info:describeReview(payload, now())};
    } catch (err) {
      if (!isRetryable(err)) pending.delete(key);
      return {ok:false, code:err && err.code || '', error:friendlyError(err), retryable:isRetryable(err)};
    }
  }

  function reset() {
    pending.clear();
  }

  return {getSettings, reserve, changeTime, resolveUnknown, reset, hasPending: key => pending.has(key)};
}

module.exports = {
  TEMPLATE_ID,
  DAY,
  validTime,
  utc8Key,
  nextReviewAt,
  slotWord,
  describeReview,
  digestBar,
  friendlyError,
  isRetryable,
  createDailyReviewClient
};
