'use strict';
const crypto = require('crypto');
const { ICONS } = require('./prompt');

const MAX_INPUT_CHARS = 1000;
const MAX_OUTPUT_ITEMS = 15;
const MAX_ITEM_CHARS = 120;
const CHECKLIST_NAME_CHARS = 20;
const MAX_TIME_TEXT_CHARS = 30;
const MAX_EMOJI_CHARS = 8;
const PAST_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const FUTURE_WINDOW_MS = 2 * 365 * 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const LOCK_TTL_MS = 30 * 1000;
const UTC8_OFFSET_MS = 8 * 60 * 60 * 1000;
const SUGGESTION_REASONS = new Set(['packing', 'purchase', 'prep']);
const ALLOWED_ICON_NAMES = new Set((ICONS || []).map((item) => item && item.name).filter(Boolean));
const WARNING_ORDER = ['output_truncated', 'item_truncated', 'invalid_fields', 'invalid_time'];
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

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

function pad2(value) { return String(value).padStart(2, '0'); }
function utc8DateKey(date) {
  const parts = utc8Parts(date);
  return parts.year + '-' + pad2(parts.month) + '-' + pad2(parts.day);
}
function utc8MinuteKey(date) {
  const parts = utc8Parts(date);
  return utc8DateKey(date) + 'T' + pad2(parts.hour) + ':' + pad2(parts.minute);
}
function addWarnings(set, values) { for (const value of values) set.add(value); }
function orderedWarnings(set) { return WARNING_ORDER.filter((warning) => set.has(warning)); }

function normalizeContent(raw, maxChars, warnings, field) {
  if (typeof raw !== 'string') {
    warnings.add('invalid_fields');
    return { text: '', truncated: false };
  }
  const text = normalizeInputText(raw);
  if (!text) {
    warnings.add('invalid_fields');
    return { text: '', truncated: false };
  }
  const truncated = countUnicodeChars(text) > maxChars;
  return { text: truncated ? sliceUnicode(text, maxChars) : text, truncated };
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

function validDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function normalizeExactIso(raw, now) {
  if (typeof raw !== 'string') return null;
  const time = raw.trim();
  if (!time) return null;
  const parsed = new Date(time);
  const timestamp = parsed.getTime();
  const nowMs = now.getTime();
  const valid = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(time)
    && Number.isFinite(timestamp)
    && validDateKey(time.slice(0, 10))
    && Number(time.slice(11, 13)) < 24
    && Number(time.slice(14, 16)) < 60
    && timestamp >= nowMs - PAST_WINDOW_MS
    && timestamp <= nowMs + FUTURE_WINDOW_MS;
  return valid ? new Date(timestamp).toISOString() : null;
}

/**
 * 将模型的 time 对象收敛为互斥的三类存储字段：
 * exact -> planned_at；date -> planned_date；vague -> time_text；none/非法 -> 全空。
 * 时间只来自模型对原文的抽取；策略层绝不补默认钟点。
 */
function normalizeTime(raw, now, warnings, routine) {
  if (raw === null || raw === undefined) return { planned_at: null, planned_date: null, time_text: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.add('invalid_fields');
    warnings.add('invalid_time');
    return { planned_at: null, planned_date: null, time_text: null };
  }
  const kind = raw.kind;
  if (kind === 'none') return { planned_at: null, planned_date: null, time_text: null };
  if (kind === 'exact') {
    const iso = normalizeExactIso(raw.iso, now);
    if (iso) return { planned_at: iso, planned_date: null, time_text: null };
    warnings.add('invalid_fields');
    warnings.add('invalid_time');
    return { planned_at: null, planned_date: null, time_text: null };
  }
  if (kind === 'date') {
    // 日常必须有明确钟点才有计划时间；只有日期时保留为日常但无时刻。
    if (validDateKey(raw.date)) return { planned_at: null, planned_date: routine ? null : raw.date, time_text: null };
    warnings.add('invalid_fields');
    warnings.add('invalid_time');
    return { planned_at: null, planned_date: null, time_text: null };
  }
  if (kind === 'vague') {
    const text = normalizeInputText(raw.text);
    if (text && !CONTROL_RE.test(text)) {
      if (routine) return { planned_at: null, planned_date: null, time_text: null };
      return { planned_at: null, planned_date: null, time_text: sliceUnicode(text, MAX_TIME_TEXT_CHARS) };
    }
    warnings.add('invalid_fields');
    warnings.add('invalid_time');
    return { planned_at: null, planned_date: null, time_text: null };
  }
  warnings.add('invalid_fields');
  warnings.add('invalid_time');
  return { planned_at: null, planned_date: null, time_text: null };
}

function normalizeNowItem(raw, now, warnings) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.add('invalid_fields');
    return null;
  }
  const rawContent = normalizeInputText(raw.content);
  if (!rawContent) return null;
  const daily = dailyRoutineFrom(rawContent);
  const content = countUnicodeChars(daily.content) > MAX_ITEM_CHARS
    ? sliceUnicode(daily.content, MAX_ITEM_CHARS) : daily.content;
  const truncated = countUnicodeChars(daily.content) > MAX_ITEM_CHARS;
  if (truncated) warnings.add('item_truncated');
  const routine = daily.routine || raw.routine === true;
  const time = normalizeTime(raw.time, now, warnings, routine);
  return {
    truncated,
    item: {
      content,
      planned_at: time.planned_at,
      planned_date: time.planned_date,
      time_text: time.time_text,
      icon_name: normalizeIcon(raw.icon_name, warnings),
      emoji: normalizeEmoji(raw.emoji),
      routine
    }
  };
}

function normalizeSuggestion(raw, items) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!SUGGESTION_REASONS.has(raw.reason)) return null;
  if (typeof raw.name !== 'string') return null;
  const name = normalizeInputText(raw.name);
  if (!name || countUnicodeChars(name) > CHECKLIST_NAME_CHARS || CONTROL_RE.test(name)) return null;
  if (items.length < 2 || items.some((item) => item.routine)) return null;
  return { name, reason: raw.reason };
}

function normalizeNowOutput(parsed, now) {
  const rawItems = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.items : null;
  if (!Array.isArray(rawItems)) throw new PolicyError('AI_RESPONSE_INVALID');
  const warnings = new Set();
  const truncated = rawItems.length > MAX_OUTPUT_ITEMS;
  if (truncated) warnings.add('output_truncated');
  const items = [];
  const seen = new Set();
  for (const raw of rawItems.slice(0, MAX_OUTPUT_ITEMS)) {
    const normalized = normalizeNowItem(raw, now, warnings);
    if (!normalized) continue;
    const key = JSON.stringify([normalized.item.content, normalized.item.planned_at, normalized.item.planned_date, normalized.item.time_text, normalized.item.routine]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (normalized.truncated && rawItems.length <= MAX_OUTPUT_ITEMS) {
      // item_truncated 已由 normalize 逻辑标出
    }
    items.push(normalized.item);
  }
  if (!items.length) throw new PolicyError('AI_RESPONSE_INVALID');
  return {
    items,
    checklistSuggestion: normalizeSuggestion(parsed.checklistSuggestion, items),
    truncated,
    warnings: orderedWarnings(warnings)
  };
}

function normalizeChecklistItems(rawItems, warnings) {
  if (!Array.isArray(rawItems)) throw new PolicyError('AI_RESPONSE_INVALID');
  const truncated = rawItems.length > MAX_OUTPUT_ITEMS;
  if (truncated) warnings.add('output_truncated');
  const items = [];
  const seen = new Set();
  for (const raw of rawItems.slice(0, MAX_OUTPUT_ITEMS)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      warnings.add('invalid_fields');
      continue;
    }
    const normalized = normalizeContent(raw.content, MAX_ITEM_CHARS, warnings, 'content');
    if (!normalized.text) continue;
    if (seen.has(normalized.text)) continue;
    seen.add(normalized.text);
    if (normalized.truncated) warnings.add('item_truncated');
    items.push({ content: normalized.text });
  }
  if (!items.length) throw new PolicyError('AI_RESPONSE_INVALID');
  return { items, truncated };
}

function normalizeChecklistCreateOutput(parsed) {
  const checklist = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.checklist : null;
  if (!checklist || typeof checklist !== 'object' || Array.isArray(checklist)) {
    throw new PolicyError('AI_RESPONSE_INVALID');
  }
  const name = normalizeInputText(checklist.name);
  if (!name || countUnicodeChars(name) > CHECKLIST_NAME_CHARS || CONTROL_RE.test(name)) {
    throw new PolicyError('AI_RESPONSE_INVALID');
  }
  const warnings = new Set();
  const result = normalizeChecklistItems(checklist.items, warnings);
  return {
    checklist: { name, items: result.items },
    truncated: result.truncated,
    warnings: orderedWarnings(warnings)
  };
}

function normalizeChecklistSupplementOutput(parsed) {
  const rawItems = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.items : null;
  const warnings = new Set();
  const result = normalizeChecklistItems(rawItems, warnings);
  return {
    items: result.items,
    truncated: result.truncated,
    warnings: orderedWarnings(warnings)
  };
}

function normalizeModelOutput(parsed, now, mode = 'now') {
  const at = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(at.getTime())) throw new PolicyError('AI_RESPONSE_INVALID');
  if (mode === 'checklistCreate') return normalizeChecklistCreateOutput(parsed);
  if (mode === 'checklistSupplement') return normalizeChecklistSupplementOutput(parsed);
  return normalizeNowOutput(parsed, at);
}

function parseModelContent(content, now, mode = 'now') {
  if (typeof content !== 'string' || !content.trim()) throw new PolicyError('AI_RESPONSE_INVALID');
  let parsed;
  try { parsed = JSON.parse(content); } catch (error) { throw new PolicyError('AI_RESPONSE_INVALID'); }
  return normalizeModelOutput(parsed, now, mode);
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
  return 'c_' + digest;
}

function uidLogHash(uid) {
  return crypto.createHash('sha256')
    .update('jott-ai-log\u0000' + String(uid || ''))
    .digest('hex')
    .slice(0, 16);
}

module.exports = {
  ALLOWED_ICON_NAMES,
  CACHE_TTL_MS,
  CHECKLIST_NAME_CHARS,
  LOCK_TTL_MS,
  MAX_INPUT_CHARS,
  MAX_ITEM_CHARS,
  MAX_OUTPUT_ITEMS,
  PolicyError,
  SUGGESTION_REASONS,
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
