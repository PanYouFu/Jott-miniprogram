/**
 * Jott — 文字/语音共用的 AI 解析入口
 */

const parseCache = new Map();
const CACHE_TTL = 5 * 60 * 1000;

/**
 * @param {string} text
 * @param {{source?: 'text'|'voice'}} options
 * @returns {Promise<{items: Array, rawText: string, source: string}>}
 */
async function parseText(text, options = {}) {
  const rawText = String(text || '').trim();
  if (!rawText) {
    throw new Error('请输入内容');
  }

  const source = options.source || 'text';
  const cached = parseCache.get(rawText);
  if (cached && Date.now() - cached.time < CACHE_TTL) {
    return {
      items: cached.items,
      rawText,
      source,
    };
  }

  const res = await wx.cloud.callFunction({
    name: 'parseUserInput',
    data: { text: rawText, source },
  });
  const result = res && res.result;

  if (!result || !result.success) {
    throw new Error((result && result.error) || '解析失败，请重试');
  }

  const items = result.items || [];
  if (items.length > 0) {
    parseCache.set(rawText, { items, time: Date.now() });
  }

  return {
    items,
    rawText,
    source,
  };
}

function clearParseCache() {
  parseCache.clear();
}

module.exports = {
  CACHE_TTL,
  parseText,
  clearParseCache,
};
