'use strict';
const crypto = require('crypto');
const { ICONS } = require('./prompt');

const MAX_INPUT_CHARS = 1000;
const MAX_OUTPUT_ITEMS = 15;
const MAX_ITEM_CHARS = 120;
const MAX_TIME_TEXT_CHARS = 30;
const MAX_EMOJI_CHARS = 8;
const PAST_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const FUTURE_WINDOW_MS = 2 * 365 * 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const LOCK_TTL_MS = 30 * 1000;
const UTC8_OFFSET_MS = 8 * 60 * 60 * 1000;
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
  constructor(code, message) { super(message || code); this.name = 'PolicyError'; this.code = code || 'AI_RESPONSE_INVALID'; }
}
function normalizeInputText(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/^[\s\u3000]+|[\s\u3000]+$/g, '').replace(/[\s\u3000]+/g, ' ');
}
function countUnicodeChars(value) { return Array.from(value === null || value === undefined ? '' : String(value)).length; }
function sliceUnicode(value, limit) { return Array.from(value === null || value === undefined ? '' : String(value)).slice(0, Math.max(0, Number(limit) || 0)).join(''); }
const DAILY_PREFIX = /^(每天|每日|天天|每一天)/;
function dailyRoutineFrom(content) {
  const text = String(content || ''); const match = text.match(DAILY_PREFIX);
  if (!match) return { content: text, routine: false };
  const rest = text.slice(match[0].length).replace(/^[要都得记着记得提醒我]+\s*/, '').trim();
  return { content: rest || text, routine: true };
}
function parseLimits(env, warn) {
  const source = env && typeof env === 'object' ? env : {}; const result = {}; const report = typeof warn === 'function' ? warn : () => {};
  for (const [target, key, fallback] of LIMIT_KEYS) {
    const raw = source[key];
    if (raw === undefined || raw === null || raw === '') { result[target] = fallback; continue; }
    const value = Number(raw);
    if (!Number.isInteger(value) || value <= 0) { result[target] = fallback; report(key); continue; }
    result[target] = value;
  }
  return result;
}
function utc8Parts(date) {
  const shifted = new Date((date instanceof Date ? date : new Date(date)).getTime() + UTC8_OFFSET_MS);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate(), hour: shifted.getUTCHours(), minute: shifted.getUTCMinutes() };
}
function pad2(value) { return String(value).padStart(2, '0'); }
function utc8DateKey(date) { const p = utc8Parts(date); return p.year + '-' + pad2(p.month) + '-' + pad2(p.day); }
function utc8MinuteKey(date) { const p = utc8Parts(date); return utc8DateKey(date) + 'T' + pad2(p.hour) + ':' + pad2(p.minute); }
function addWarnings(set, values) { for (const value of values) set.add(value); }
function orderedWarnings(set) { return WARNING_ORDER.filter((warning) => set.has(warning)); }

function normalizeIcon(raw, warnings) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') { warnings.add('invalid_fields'); return null; }
  const name = raw.trim();
  if (!ALLOWED_ICON_NAMES.has(name)) { warnings.add('invalid_fields'); return null; }
  return name;
}
function normalizeEmoji(raw) { return raw === null || raw === undefined ? '' : sliceUnicode(String(raw).trim(), MAX_EMOJI_CHARS); }

function normalizeScene(raw, warnings, scenes, proposals) {
  if (raw == null) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    if (Object.keys(raw).length === 1 && scenes.some((s) => s.id === raw.id)) return { id: raw.id };
    const { proposalId, name, icon = null } = raw;
    if (Object.keys(raw).every((k) => ['name', 'icon', 'proposalId'].includes(k))
      && typeof proposalId === 'string' && proposalId.trim() && typeof name === 'string'
      && name.trim() && Array.from(name.trim()).length <= 10
      && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(name)
      && (icon === null || ALLOWED_ICON_NAMES.has(icon))) {
      const proposal = { proposalId, name: name.trim(), icon }; const prior = proposals.get(proposalId);
      if (!prior || (prior.name === proposal.name && prior.icon === icon)) { proposals.set(proposalId, proposal); return proposal; }
    }
  }
  warnings.add('invalid_fields'); return null;
}

function validDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function normalizeExactIso(raw, now) {
  if (typeof raw !== 'string') return null;
  const time = raw.trim(); if (!time) return null;
  const parsed = new Date(time); const timestamp = parsed.getTime(); const nowMs = now.getTime();
  const valid = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(time)
    && Number.isFinite(timestamp) && validDateKey(time.slice(0, 10))
    && Number(time.slice(11, 13)) < 24 && Number(time.slice(14, 16)) < 60
    && timestamp >= nowMs - PAST_WINDOW_MS && timestamp <= nowMs + FUTURE_WINDOW_MS;
  return valid ? new Date(timestamp).toISOString() : null;
}
function emptyTime() { return { planned_at: null, planned_date: null, time_text: null }; }
function normalizeTime(raw, now, warnings, routine) {
  if (raw === null || raw === undefined) return emptyTime();
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.add('invalid_fields'); warnings.add('invalid_time'); return emptyTime();
  }
  if (raw.kind === 'none') return emptyTime();
  if (raw.kind === 'exact') {
    const iso = normalizeExactIso(raw.iso, now);
    if (iso) return { planned_at: iso, planned_date: null, time_text: null };
    warnings.add('invalid_fields'); warnings.add('invalid_time'); return emptyTime();
  }
  if (raw.kind === 'date') {
    if (validDateKey(raw.date)) return routine ? emptyTime() : { planned_at: null, planned_date: raw.date, time_text: null };
    warnings.add('invalid_fields'); warnings.add('invalid_time'); return emptyTime();
  }
  if (raw.kind === 'vague') {
    const text = normalizeInputText(raw.text);
    if (text && !CONTROL_RE.test(text)) return routine ? emptyTime() : { planned_at: null, planned_date: null, time_text: sliceUnicode(text, MAX_TIME_TEXT_CHARS) };
    warnings.add('invalid_fields'); warnings.add('invalid_time'); return emptyTime();
  }
  warnings.add('invalid_fields'); warnings.add('invalid_time'); return emptyTime();
}

/**
 * 将模型 raw items 收敛为任务草稿。time 为 {kind,iso,date,text}，策略层不补默认时刻。
 * Slice 1 暂时保留 scene 归一化；Slice 2 才移除场景协议。
 */
function normalizeModelOutput(parsed, now, scenes = []) {
  const proposals = new Map();
  const rawItems = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' && Array.isArray(parsed.items) ? parsed.items : null);
  if (!rawItems) throw new PolicyError('AI_RESPONSE_INVALID');
  const warnings = new Set(); let truncated = rawItems.length > MAX_OUTPUT_ITEMS;
  if (truncated) warnings.add('output_truncated');
  const at = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(at.getTime())) throw new PolicyError('AI_RESPONSE_INVALID');
  const items = [];
  for (const raw of rawItems.slice(0, MAX_OUTPUT_ITEMS)) {
    if (!raw || typeof raw !== 'object') { warnings.add('invalid_fields'); continue; }
    const rawContent = normalizeInputText(raw.content); if (!rawContent) continue;
    const daily = dailyRoutineFrom(rawContent); const content = daily.content;
    const item = { routine: daily.routine || raw.routine === true, content };
    if (countUnicodeChars(content) > MAX_ITEM_CHARS) { item.content = sliceUnicode(content, MAX_ITEM_CHARS); item.truncated = true; truncated = true; warnings.add('item_truncated'); }
    const time = normalizeTime(raw.time, at, warnings, item.routine);
    item.planned_at = time.planned_at; item.planned_date = time.planned_date; item.time_text = time.time_text;
    item.scene = normalizeScene(raw.scene, warnings, scenes, proposals);
    item.icon_name = normalizeIcon(raw.icon_name, warnings); item.emoji = normalizeEmoji(raw.emoji);
    items.push(item);
  }
  if (!items.length) throw new PolicyError('AI_RESPONSE_INVALID');
  return { items, truncated, warnings: orderedWarnings(warnings) };
}
function parseModelContent(content, now, scenes) {
  if (typeof content !== 'string' || !content.trim()) throw new PolicyError('AI_RESPONSE_INVALID');
  let parsed; try { parsed = JSON.parse(content); } catch (error) { throw new PolicyError('AI_RESPONSE_INVALID'); }
  return normalizeModelOutput(parsed, now, scenes);
}
function cacheDocumentId(input) {
  const value = input && typeof input === 'object' ? input : {};
  if (!value.secret) throw new Error('cache HMAC secret is required');
  const material = JSON.stringify([String(value.uid || ''), String(value.normalizedText || ''), String(value.promptVersion || ''), String(value.date || ''), value.context]);
  return 'c_' + crypto.createHmac('sha256', String(value.secret)).update(material).digest('hex');
}
function uidLogHash(uid) { return crypto.createHash('sha256').update('jott-ai-log\u0000' + String(uid || '')).digest('hex').slice(0, 16); }

module.exports = {
  ALLOWED_ICON_NAMES, CACHE_TTL_MS, LOCK_TTL_MS, MAX_INPUT_CHARS, MAX_ITEM_CHARS, MAX_OUTPUT_ITEMS,
  PolicyError, cacheDocumentId, countUnicodeChars, normalizeInputText, normalizeModelOutput, parseLimits,
  parseModelContent, sliceUnicode, uidLogHash, utc8DateKey, utc8MinuteKey
};
