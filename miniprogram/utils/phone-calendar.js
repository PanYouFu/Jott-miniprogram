'use strict';

const STORAGE_PREFIX = 'jott.calendar.added.v1.';
const AUTO_CLOSE_MS = 1500;
const SUCCESS_TEXT = '已添加到手机日历，可在日历中修改或取消。';
const DENIED_TEXT = '未获得日历权限，可在系统设置中允许后重试';
const FAILED_TEXT = '没有添加到手机日历，请重试';

function markerKey(ref) {
  if (!ref) return '';
  if (ref.mode === 'daily') return 'daily:' + String(ref.routineId || '');
  return 'once:' + String(ref.taskId || '');
}

function buttonLabel(marked) {
  return marked ? '再次添加到手机日历' : '添加到手机日历';
}

function allRowsAdded(rows) {
  return Array.isArray(rows) && rows.length > 0 && rows.every((row) => row && row.marked === true);
}

function failureStatus(error) {
  const msg = String(error && (error.errMsg || error.message) || '').toLowerCase();
  if (msg.includes('cancel')) return 'cancelled';
  if (msg.includes('deny') || msg.includes('denied') || msg.includes('auth') || msg.includes('permission') || msg.includes('scope')) return 'denied';
  return 'failed';
}

function createPhoneCalendar(options = {}) {
  const getApi = () => options.wxApi || (typeof wx !== 'undefined' ? wx : null);
  const getNow = options.now || (() => Date.now());

  function storageName(uid) { return STORAGE_PREFIX + String(uid || 'local'); }
  function readMap(uid) {
    const api = getApi();
    try {
      const value = api && api.getStorageSync ? api.getStorageSync(storageName(uid)) : null;
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }
  function isAdded(uid, ref) {
    const key = markerKey(ref);
    return Boolean(key && readMap(uid)[key]);
  }
  function markAdded(uid, ref) {
    const key = markerKey(ref);
    if (!key) return false;
    const api = getApi();
    try {
      const map = { ...readMap(uid) };
      map[key] = getNow();
      if (api && api.setStorageSync) api.setStorageSync(storageName(uid), map);
      return true;
    } catch { return false; }
  }
  function isSupported() {
    const api = getApi();
    if (!api) return false;
    if (typeof api.canIUse === 'function') {
      try { return Boolean(api.canIUse('addPhoneCalendar') && api.canIUse('addPhoneRepeatCalendar')); } catch { return false; }
    }
    return typeof api.addPhoneCalendar === 'function' && typeof api.addPhoneRepeatCalendar === 'function';
  }

  function invoke(descriptor, uid) {
    return new Promise(resolve => {
      const api = getApi();
      if (!isSupported()) return resolve({ status: 'unsupported', message: '' });
      const startMs = Date.parse(descriptor.startAt);
      if (descriptor.mode === 'once' && (!Number.isFinite(startMs) || startMs <= getNow())) {
        return resolve({ status: 'expired', message: '时间已过，请刷新后再试' });
      }
      const startSeconds = Math.floor(startMs / 1000);
      const params = {
        title: descriptor.title,
        startTime: startSeconds,
        alarm: true,
        alarmOffset: 0,
        description: '来自 Jott'
      };
      let method;
      if (descriptor.mode === 'daily') {
        method = 'addPhoneRepeatCalendar';
        params.repeatInterval = 'day';
      } else {
        method = 'addPhoneCalendar';
      }
      let settled = false;
      const done = result => {
        if (settled) return;
        settled = true;
        if (result.status === 'success') markAdded(uid, descriptor);
        resolve(result);
      };
      try {
        api[method]({ ...params,
          success: () => done({ status: 'success', message: SUCCESS_TEXT }),
          fail: error => {
            const status = failureStatus(error);
            done({ status, message: status === 'denied' ? DENIED_TEXT : status === 'failed' ? FAILED_TEXT : '' });
          }
        });
      } catch (error) {
        done({ status: 'failed', message: FAILED_TEXT });
      }
    });
  }

  return { isSupported, isAdded, invoke, markAdded, buttonLabel, markerKey };
}

module.exports = { STORAGE_PREFIX, AUTO_CLOSE_MS, SUCCESS_TEXT, DENIED_TEXT, FAILED_TEXT, markerKey, buttonLabel, allRowsAdded, failureStatus, createPhoneCalendar };
