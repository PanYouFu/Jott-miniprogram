/**
 * Jott — F7 提醒设置（云函数侧）
 *
 * 与 miniprogram/utils/reminder.js 同口径，但云函数和小程序是不同包，
 * 不能直接 require 小程序代码，这里保留一份纯函数实现。
 *
 * 数据：reminder_settings，_id = openid，一人一条。
 */

const SLOT_ORDER = ['morning', 'noon', 'evening'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TIMEZONE = 'Asia/Shanghai';

const DEFAULT_TIMES = Object.freeze([
  Object.freeze({ key: 'morning', time: '08:30', enabled: true }),
  Object.freeze({ key: 'noon', time: '13:30', enabled: true }),
  Object.freeze({ key: 'evening', time: '20:30', enabled: true }),
]);

function isValidTime(value) {
  return typeof value === 'string' && TIME_RE.test(value);
}

function minutesOf(value) {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function defaultTimes() {
  return DEFAULT_TIMES.map((t) => ({ ...t }));
}

function normalizeTimes(times) {
  const source = Array.isArray(times) ? times : [];
  const byKey = {};

  source.forEach((item) => {
    if (item && SLOT_ORDER.includes(item.key)) {
      byKey[item.key] = item;
    }
  });

  return SLOT_ORDER.map((key) => {
    const fallback = DEFAULT_TIMES.find((t) => t.key === key);
    const item = byKey[key] || {};
    return {
      key,
      time: isValidTime(item.time) ? item.time : fallback.time,
      enabled: typeof item.enabled === 'boolean' ? item.enabled : fallback.enabled,
    };
  });
}

function normalizeSettings(raw) {
  const source = raw || {};
  return {
    exists: source.exists !== false,
    enabled: source.enabled === true,
    times: normalizeTimes(source.times),
    timezone: source.timezone || TIMEZONE,
    prompted_at: source.prompted_at || null,
    created_at: source.created_at || null,
    updated_at: source.updated_at || null,
  };
}

function defaultSettings() {
  return {
    exists: false,
    enabled: false,
    times: defaultTimes(),
    timezone: TIMEZONE,
    prompted_at: null,
    created_at: null,
    updated_at: null,
  };
}

/**
 * 校验 saveSettings 入参。
 * - enabled 必须是 boolean
 * - times 三档齐全、HH:mm、严格递增
 * - enabled=true 时至少一档开启
 */
function validatePayload(payload) {
  const body = payload || {};

  if (typeof body.enabled !== 'boolean') {
    return { ok: false, error: 'enabled 必须是布尔值' };
  }

  const times = body.times;
  if (!Array.isArray(times) || times.length !== SLOT_ORDER.length) {
    return { ok: false, error: '三档提醒时间不完整' };
  }

  const byKey = {};
  for (const item of times) {
    if (!item || !SLOT_ORDER.includes(item.key)) {
      return { ok: false, error: '提醒档位非法' };
    }
    if (!isValidTime(item.time)) {
      return { ok: false, error: '提醒时间格式应为 HH:mm' };
    }
    if (typeof item.enabled !== 'boolean') {
      return { ok: false, error: '档位开关必须是布尔值' };
    }
    if (byKey[item.key]) {
      return { ok: false, error: '提醒档位重复' };
    }
    byKey[item.key] = item;
  }

  const minutes = SLOT_ORDER.map((key) => minutesOf(byKey[key].time));
  for (let i = 1; i < minutes.length; i += 1) {
    if (minutes[i] <= minutes[i - 1]) {
      return { ok: false, error: '时间需按早→午→晚排序' };
    }
  }

  if (body.enabled && !times.some((t) => t.enabled)) {
    return { ok: false, error: '至少开启一档' };
  }

  return { ok: true, error: '' };
}

async function loadSettings(db, openid) {
  let res;
  try {
    // 用 where(_id) 而不是 doc().get()：文档不存在时返回空数组，
    // 不会把“没有设置”和“集合/权限错误”混成一个 catch。
    res = await db.collection('reminder_settings')
      .where({ _id: openid })
      .limit(1)
      .get();
  } catch (err) {
    if (isCollectionMissing(err)) {
      const friendly = new Error('请先在云开发控制台创建集合 reminder_settings');
      friendly.code = 'COLLECTION_NOT_EXIST';
      throw friendly;
    }
    throw err;
  }

  if (!res || !res.data || !res.data.length) {
    return defaultSettings();
  }

  return normalizeSettings(res.data[0]);
}

function isCollectionMissing(err) {
  const msg = String((err && (err.errMsg || err.message)) || '');
  return (err && err.errCode === -502005) ||
    /collection not exists|DATABASE_COLLECTION_NOT_EXIST/i.test(msg);
}

async function saveSettings(db, openid, payload) {
  const check = validatePayload(payload);
  if (!check.ok) {
    return { success: false, error: check.error };
  }

  const existing = await loadSettings(db, openid);
  const now = new Date();
  const data = {
    _openid: openid,
    enabled: payload.enabled === true,
    times: normalizeTimes(payload.times),
    timezone: TIMEZONE,
    prompted_at: payload.prompted === true ? now : existing.prompted_at || null,
    created_at: existing.created_at || now,
    updated_at: now,
  };

  await db.collection('reminder_settings').doc(openid).set({ data });
  return { success: true, settings: normalizeSettings({ ...data, exists: true }) };
}

module.exports = {
  SLOT_ORDER,
  DEFAULT_TIMES,
  TIMEZONE,
  isValidTime,
  minutesOf,
  defaultTimes,
  defaultSettings,
  normalizeTimes,
  normalizeSettings,
  validatePayload,
  loadSettings,
  saveSettings,
  isCollectionMissing,
};
