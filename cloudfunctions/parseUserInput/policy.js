'use strict';

const crypto = require('crypto');
const { ICONS } = require('./prompt');

const MAX_INPUT_CHARS = 1000;
const MAX_OUTPUT_ITEMS = 15;
const MAX_ITEM_CHARS = 120;
const MAX_TIME_DISPLAY_CHARS = 30;
const MAX_EMOJI_CHARS = 8;
const PAST_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const FUTURE_WINDOW_MS = 2 * 365 * 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 5 * 60 * 1000;
// 必须大于云函数超时上限（20 秒），保证本次执行期间锁不会被并发请求接管。
const LOCK_TTL_MS = 30 * 1000;
const UTC8_OFFSET_MS = 8 * 60 * 60 * 1000;



const ALLOWED_ICON_NAMES = new Set((ICONS || []).map((item) => item && item.name).filter(Boolean));
const WARNING_ORDER = ['output_truncated', 'item_truncated', 'invalid_fields', 'invalid_time'];

const LIMIT_KEYS = Object.freeze([
  ['userMinuteLimit', 'AI_USER_MINUTE_LIMIT', 5],
  ['userDailyLimit', 'AI_USER_DAILY_LIMIT', 30],
  ['userDailyChars', 'AI_USER_DAILY_CHARS', 20000],
  ['globalDailyLimit', 'AI_GLOBAL_DAILY_LIMIT', 1000],
  ['globalDailyChars', 'AI_GLOBAL_DAILY_CHARS', 300000]
]);

class PolicyError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'PolicyError';
    this.code = code || 'AI_RESPONSE_INVALID';
  }
}

function normalizeInputText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/^[\s\u3000]+|[\s\u3000]+$/g, '')
    .replace(/[\s\u3000]+/g, ' ');
}

function countUnicodeChars(value) {
  return Array.from(value === null || value === undefined ? '' : String(value)).length;
}

function sliceUnicode(value, limit) {
  const chars = Array.from(value === null || value === undefined ? '' : String(value));
  return chars.slice(0, Math.max(0, Number(limit) || 0)).join('');
}

// 模型可能把“每天喝牛奶”整句留在 content 里。这里做确定性兜底：
// 命中日常前缀时去掉前缀并标记为每天重复，保证无计划时间的日常仍归“今天”。
const DAILY_PREFIX = /^(每天|每日|天天|每一天)/;
function dailyRoutineFrom(content) {
  const text = String(content || '');
  const match = text.match(DAILY_PREFIX);
  if (!match) return { content: text, routine: false };
  const rest = text.slice(match[0].length).replace(/^[要都得记着记得提醒我]+\s*/, '').trim();
  return { content: rest || text, routine: true };
}

function parseLimits(env, warn) {
  const source = env && typeof env === 'object' ? env : {};
  const result = {};
  const report = typeof warn === 'function' ? warn : () => {};

  for (const [target, key, fallback] of LIMIT_KEYS) {
    const raw = source[key];
    if (raw === undefined || raw === null || raw === '') {
      result[target] = fallback;
      continue;
    }
    const value = Number(raw);
    if (!Number.isInteger(value) || value <= 0) {
      result[target] = fallback;
      report(key);
      continue;
    }
    result[target] = value;
  }

  return result;
}

function utc8Parts(date) {
  const source = date instanceof Date ? date : new Date(date);
  const shifted = new Date(source.getTime() + UTC8_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes()
  };
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function utc8DateKey(date) {
  const parts = utc8Parts(date);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function utc8MinuteKey(date) {
  const parts = utc8Parts(date);
  return `${utc8DateKey(date)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

function addWarnings(set, values) {
  for (const value of values) set.add(value);
}

function normalizeTime(raw, now, warnings) {
  if (raw === null || raw === undefined || raw === '') {
    return { time: null, timeDisplay: null, invalid: false };
  }
  const time = typeof raw === 'string' ? raw.trim() : '';
  const parsed = time ? new Date(time) : null;
  const timestamp = parsed ? parsed.getTime() : NaN;
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const valid = time
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(time)
    && Number.isFinite(timestamp)
    && new Date(time.slice(0,10)+'T00:00:00Z').toISOString().slice(0,10)===time.slice(0,10)
    && Number(time.slice(11,13))<24
    && timestamp >= nowMs - PAST_WINDOW_MS
    && timestamp <= nowMs + FUTURE_WINDOW_MS;
  if (!valid) {
    addWarnings(warnings, ['invalid_fields', 'invalid_time']);
    return { time: null, timeDisplay: null, invalid: true };
  }
  return { time, timeDisplay: null, invalid: false };
}

function normalizeTimeDisplay(raw, warnings) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') {
    warnings.add('invalid_fields');
    return null;
  }
  const text = normalizeInputText(raw);
  if (!text) return null;
  return sliceUnicode(text, MAX_TIME_DISPLAY_CHARS);
}

function normalizeScene(raw, warnings, scenes, proposals) {
  if (raw == null) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    if (Object.keys(raw).length===1 && scenes.some(s=>s.id===raw.id)) return {id:raw.id};
    const {proposalId,name,icon=null} = raw;
    if (Object.keys(raw).every(k=>['name','icon','proposalId'].includes(k))
      && typeof proposalId==='string' && proposalId.trim() && typeof name==='string'
      && name.trim() && Array.from(name.trim()).length<=10 && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(name)
      && (icon===null || ALLOWED_ICON_NAMES.has(icon))) {
      const proposal = {proposalId,name:name.trim(),icon};
      const prior = proposals.get(proposalId);
      if (!prior || (prior.name===proposal.name && prior.icon===icon)) {
        proposals.set(proposalId,proposal);
        return proposal;
      }
    }
  }
  warnings.add('invalid_fields');
  return null;
}

function normalizeIcon(raw, warnings) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') {
    warnings.add('invalid_fields');
    return null;
  }
  const name = raw.trim();
  if (!ALLOWED_ICON_NAMES.has(name)) {
    warnings.add('invalid_fields');
    return null;
  }
  return name;
}

function normalizeEmoji(raw) {
  if (raw === null || raw === undefined) return '';
  return sliceUnicode(String(raw).trim(), MAX_EMOJI_CHARS);
}

function orderedWarnings(set) {
  return WARNING_ORDER.filter((warning) => set.has(warning));
}

/**
 * 把模型 JSON 收敛成稳定输出。整体结构错误抛 PolicyError(AI_RESPONSE_INVALID)，
 * 单项字段问题只局部修正并写 warnings。
 */
function normalizeModelOutput(parsed, now, scenes = []) {
  const proposals = new Map();
  const rawItems = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray(parsed.items) ? parsed.items : null);
  if (!rawItems) throw new PolicyError('AI_RESPONSE_INVALID');

  const warnings = new Set();
  let truncated = rawItems.length > MAX_OUTPUT_ITEMS;
  if (truncated) warnings.add('output_truncated');

  const items = [];
  for (const raw of rawItems.slice(0, MAX_OUTPUT_ITEMS)) {
    if (!raw || typeof raw !== 'object') {
      warnings.add('invalid_fields');
      continue;
    }
    const rawContent = normalizeInputText(raw.content);
    if (!rawContent) continue;
    const daily = dailyRoutineFrom(rawContent);
    const content = daily.content;

    const item = { routine: daily.routine || raw.routine === true };
    if (countUnicodeChars(content) > MAX_ITEM_CHARS) {
      item.content = sliceUnicode(content, MAX_ITEM_CHARS);
      item.truncated = true;
      truncated = true;
      warnings.add('item_truncated');
    } else {
      item.content = content;
    }

    const timeResult = normalizeTime(raw.time, now, warnings);
    item.time = timeResult.time;
    item.timeDisplay = timeResult.invalid
      ? null
      : normalizeTimeDisplay(raw.timeDisplay, warnings);
    if (timeResult.invalid) item.warning = 'invalid_time';

    item.scene = normalizeScene(raw.scene, warnings, scenes, proposals);
    item.icon_name = normalizeIcon(raw.icon_name, warnings);
    item.emoji = normalizeEmoji(raw.emoji);
    items.push(item);
  }

  if (items.length === 0) throw new PolicyError('AI_RESPONSE_INVALID');
  return {
    items,
    truncated,
    warnings: orderedWarnings(warnings)
  };
}

function parseModelContent(content, now, scenes) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new PolicyError('AI_RESPONSE_INVALID');
  }
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new PolicyError('AI_RESPONSE_INVALID');
  }
  return normalizeModelOutput(parsed, now, scenes);
}

function cacheDocumentId(input) {
  const value = input && typeof input === 'object' ? input : {};
  if (!value.secret) throw new Error('cache HMAC secret is required');
  const material = JSON.stringify([
    String(value.uid || ''),
    String(value.normalizedText || ''),
    String(value.promptVersion || ''),
    String(value.date || ''), value.context
  ]);
  const digest = crypto.createHmac('sha256', String(value.secret)).update(material).digest('hex');
  return `c_${digest}`;
}

function uidLogHash(uid) {
  return crypto.createHash('sha256')
    .update(`jott-ai-log\u0000${String(uid || '')}`)
    .digest('hex')
    .slice(0, 16);
}

module.exports = {
  ALLOWED_ICON_NAMES,
  CACHE_TTL_MS,
  LOCK_TTL_MS,
  MAX_INPUT_CHARS,
  MAX_ITEM_CHARS,
  MAX_OUTPUT_ITEMS,
  PolicyError,
  cacheDocumentId,
  countUnicodeChars,
  normalizeInputText,
  normalizeModelOutput,
  parseLimits,
  parseModelContent,
  sliceUnicode,
  uidLogHash,
  utc8DateKey,
  utc8MinuteKey
};
