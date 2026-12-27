'use strict';

const NAME_LIMIT = 20;
const ITEM_LIMIT = 120;
const MAX_ITEMS = 100;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

function len(value) { return Array.from(String(value || '')).length; }
function freshId(prefix = 'ci') { return prefix + '_' + Math.floor(Math.random() * 0xffffffff).toString(16); }

function fromParsedChecklist(payload) {
  const source = payload && payload.checklist ? payload.checklist : payload;
  const items = (source && Array.isArray(source.items) ? source.items : []).map(item => ({
    clientItemId: freshId(), content: String(item && item.content || '')
  }));
  return { name: String(source && source.name || ''), items };
}

/** 只从实时普通草稿取文字；时间、模糊标签、日常/图标都不复制。 */
function fromOrdinaryDrafts(ordinaryDrafts, suggestion) {
  const items = (ordinaryDrafts || [])
    .filter(draft => draft && String(draft.content || '').trim())
    .map(draft => ({ clientItemId: draft.clientItemId || freshId(), content: String(draft.content).trim() }));
  return { name: String(suggestion && suggestion.name || ''), items };
}

function canShowSuggestion(ordinaryDrafts, suggestion) {
  if (!suggestion || typeof suggestion.name !== 'string' || !suggestion.name.trim()) return false;
  const usable = (ordinaryDrafts || []).filter(draft => draft && String(draft.content || '').trim());
  return usable.length >= 2 && usable.every(draft => !draft.routine);
}

function patchChecklistItem(draft, id, content) {
  return { ...draft, items: draft.items.map(item => item.clientItemId === id ? { ...item, content: String(content) } : item) };
}

function addChecklistItem(draft) {
  if (draft.items.length >= MAX_ITEMS) return draft;
  return { ...draft, items: draft.items.concat([{ clientItemId: freshId(), content: '' }]) };
}

function removeChecklistItem(draft, id) {
  return { ...draft, items: draft.items.filter(item => item.clientItemId !== id) };
}

function validateChecklistDraft(draft, options = {}) {
  const rawName = String(draft && draft.name || '');
  const name = rawName.trim();
  if (options.requireName !== false && (!name || len(name) > NAME_LIMIT || CONTROL_RE.test(name))) {
    return { ok: false, error: '清单名称需为 1–20 个字', field: 'name' };
  }
  const rawItems = draft && Array.isArray(draft.items) ? draft.items : [];
  if (!rawItems.length) return { ok: false, error: '至少添加一条清单条目', field: 'items' };
  if (rawItems.length > MAX_ITEMS) return { ok: false, error: '一份清单最多保存 100 项', field: 'items', invalidId: '' };
  const ids = new Set();
  const items = [];
  for (const row of rawItems) {
    if (!row.clientItemId || ids.has(row.clientItemId)) return { ok: false, error: '条目编号无效，请重试', field: 'items', invalidId: row.clientItemId || '' };
    ids.add(row.clientItemId);
    const content = String(row.content || '').trim();
    if (!content || len(content) > ITEM_LIMIT || CONTROL_RE.test(content)) {
      return { ok: false, error: !content ? '写点内容再保存' : '每条内容需在 ' + ITEM_LIMIT + ' 字以内', field: 'items', invalidId: row.clientItemId };
    }
    items.push({ content });
  }
  return { ok: true, payload: { name, items, source: draft.source === 'converted' ? 'ai' : (draft.source || 'ai') } };
}

module.exports = {
  NAME_LIMIT, ITEM_LIMIT, MAX_ITEMS,
  fromParsedChecklist, fromOrdinaryDrafts, canShowSuggestion,
  patchChecklistItem, addChecklistItem, removeChecklistItem, validateChecklistDraft
};
