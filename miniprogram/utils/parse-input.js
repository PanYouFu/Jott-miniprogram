/**
 * Jott — 文字/语音共用的 AI 解析入口
 */

const parseCache = new Map();
const CACHE_TTL = 5 * 60 * 1000;
const MAX_INPUT_CHARS = 1000;

function normalizeInputText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/^[\s\u3000]+|[\s\u3000]+$/g, '')
    .replace(/[\s\u3000]+/g, ' ');
}

function countUnicodeChars(value) {
  return Array.from(value === null || value === undefined ? '' : String(value)).length;
}

function limitInputText(value, max = MAX_INPUT_CHARS) {
  return Array.from(value === null || value === undefined ? '' : String(value))
    .slice(0, max)
    .join('');
}

function cacheMeta(entry, cached) {
  return {
    cached: cached === true,
    truncated: Boolean(entry && entry.truncated),
    warnings: Array.isArray(entry && entry.warnings) ? entry.warnings.slice() : [],
    cacheHit: cached === true,
    promptVersion: entry && entry.promptVersion ? entry.promptVersion : null
  };
}

/**
 * @param {string} text
 * @param {{source?: 'text'|'voice'}} options
 * @returns {Promise<{items: Array, rawText: string, source: string}>}
 */
async function parseText(text, options = {}) {
  const rawText = String(text || '').trim();
  const normalized = normalizeInputText(rawText);
  if (!normalized) {
    throw new Error('请输入内容');
  }

  const source = options.source || 'text';
  const cached = parseCache.get(normalized);
  if (cached && Date.now() - cached.time < CACHE_TTL) {
    return {
      items: cached.items.slice(),
      rawText,
      source,
      meta: cacheMeta(cached, true)
    };
  }

  const res = await wx.cloud.callFunction({
    name: 'parseUserInput',
    data: { text: rawText, source },
  });
  const result = res && res.result;

  if (!result || !result.success) {
    const error = new Error((result && result.error) || '解析失败，请重试');
    error.code = (result && result.code) || 'AI_UNAVAILABLE';
    error.retryable = Boolean(result && result.retryable);
    error.rawText = rawText;
    throw error;
  }

  const items = result.items || [];
  const meta = {
    cached: false,
    truncated: Boolean(result.truncated),
    warnings: Array.isArray(result.warnings) ? result.warnings.slice() : [],
    cacheHit: Boolean(result.cacheHit),
    promptVersion: result.promptVersion || null
  };
  if (items.length > 0) {
    parseCache.set(normalized, {
      items: items.slice(),
      truncated: meta.truncated,
      warnings: meta.warnings.slice(),
      promptVersion: meta.promptVersion,
      time: Date.now()
    });
  }

  return {
    items,
    rawText: result.rawText || rawText,
    source,
    meta
  };
}

function clearParseCache() {
  parseCache.clear();
}

module.exports = {
  CACHE_TTL,
  MAX_INPUT_CHARS,
  countUnicodeChars,
  limitInputText,
  normalizeInputText,
  parseText,
  clearParseCache,
};
