'use strict';
const { timeLabel } = require('./scene-layout');

const LIMIT = 500;
const ITEM_LIMIT = 120;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const textLength = value => Array.from(String(value || '').trim()).length;

function newRequestId(now = Date.now(), random = Math.random) {
  let hex = '';
  for (let i = 0; i < 16; i++) hex += Math.floor(random() * 256).toString(16).padStart(2, '0');
  return now + '_' + hex.slice(0, 32);
}

function newDraft(seed = {}, random = Math.random) {
  return {
    clientItemId: seed.clientItemId || 'i' + Math.floor(random() * 0xffffffff).toString(16),
    content: String(seed.content || ''),
    planned_at: seed.planned_at || null,
    planned_date: seed.planned_date || null,
    time_text: seed.time_text || null,
    routine: Boolean(seed.routine),
    icon_name: seed.icon_name || null,
    emoji: seed.emoji || null
  };
}

function fromParsed(items, options = {}) {
  const random = options.random || Math.random;
  return (Array.isArray(items) ? items : []).map(item => newDraft({
    ...item,
    planned_at: item.planned_at || null,
    planned_date: item.planned_date || null,
    time_text: item.time_text || null,
    routine: Boolean(options.daily || item.routine)
  }, random));
}

function patchDrafts(drafts, id, patch) {
  const current = drafts.find(draft => draft.clientItemId === id);
  if (!current) return drafts;
  return drafts.map(draft => {
    if (draft.clientItemId !== id) return draft;
    const next = { ...draft, ...patch };
    const has = key => Object.prototype.hasOwnProperty.call(patch, key);
    if (has('planned_at') && patch.planned_at) {
      next.planned_date = null; next.time_text = null;
    } else if (has('planned_at') && !has('planned_date') && !has('time_text')) {
      next.planned_date = null; next.time_text = null;
    }
    if (has('planned_date') && patch.planned_date) {
      next.planned_at = null; next.time_text = null;
    }
    if (has('time_text') && patch.time_text) {
      next.planned_at = null; next.planned_date = null;
    }
    if (next.routine) {
      next.planned_date = null; next.time_text = null;
    }
    return next;
  });
}

function decorateDrafts(drafts, now = Date.now()) {
  return (drafts || []).map(draft => ({
    ...draft,
    timeLabel: timeLabel(draft, now)
  }));
}

function validateDrafts(drafts) {
  if (!Array.isArray(drafts) || !drafts.length) return { ok: false, error: '至少保留一条事项', invalidId: '' };
  const ids = new Set();
  const items = [];
  for (const draft of drafts) {
    if (!draft.clientItemId || ids.has(draft.clientItemId)) {
      return { ok: false, error: '草稿编号无效，请重新整理', invalidId: draft.clientItemId || '' };
    }
    ids.add(draft.clientItemId);
    const content = String(draft.content || '').trim();
    const length = Array.from(content).length;
    if (length < 1) return { ok: false, invalidId: draft.clientItemId, error: '写点内容再记下' };
    if (length > LIMIT) return { ok: false, invalidId: draft.clientItemId, error: '内容需在 ' + LIMIT + ' 字以内，请精简后保存' };
    if (CONTROL_RE.test(content)) return { ok: false, invalidId: draft.clientItemId, error: '内容包含无法保存的控制字符' };
    const plannedAt = draft.planned_at ? new Date(draft.planned_at) : null;
    if (plannedAt && !Number.isFinite(plannedAt.getTime())) {
      return { ok: false, invalidId: draft.clientItemId, error: '计划时间无效，请重新选择' };
    }
    const precision = [draft.planned_at || null, draft.planned_date || null, draft.time_text || null].filter(Boolean).length;
    if (precision > 1) return { ok: false, invalidId: draft.clientItemId, error: '计划时间只能保留一种精度' };
    items.push({
      clientItemId: draft.clientItemId,
      content,
      planned_at: plannedAt ? plannedAt.toISOString() : null,
      planned_date: draft.routine ? null : (draft.planned_date || null),
      time_text: draft.routine ? null : (draft.time_text || null),
      routine: Boolean(draft.routine),
      icon_name: draft.icon_name || null,
      emoji: draft.emoji || null
    });
  }
  return { ok: true, items };
}

function warningText(warnings) {
  const messages = {
    output_truncated: '内容较多，只整理了前 15 项，可以再补一条',
    item_truncated: '有一条内容较长，请检查后再保存',
    invalid_fields: '有些内容没识别清楚，请检查后再保存',
    invalid_time: '有些时间不够明确，已按原文保留，未设置具体时刻'
  };
  return (Array.isArray(warnings) ? warnings : []).map(code => messages[code]).filter(Boolean);
}

/**
 * 生成脱敏行为统计。items 为普通事项确认；checklist 为清单/补充候选确认。
 * suggestion: not_shown | shown_ignored | shown_accepted
 */
function reviewFor(originalDrafts, drafts, source, options = {}) {
  const originals = Array.isArray(originalDrafts) ? originalDrafts : [];
  if (!originals.length) return null;
  const target = options.target === 'checklist' ? 'checklist' : 'items';
  const current = new Map((drafts || []).map(draft => [draft.clientItemId, draft]));
  const originalIds = new Set(originals.map(draft => draft.clientItemId));
  let accepted = 0, rejected = 0, edited = 0;
  const items = [];
  originals.forEach((draft, index) => {
    const now = current.get(draft.clientItemId);
    if (!now) {
      rejected += 1;
      items.push({ suggestionIndex: index, outcome: 'rejected', iconName: null, hasTime: false });
      return;
    }
    accepted += 1;
    const before = target === 'checklist'
      ? String(draft.content || '').trim()
      : JSON.stringify([String(draft.content || '').trim(), draft.planned_at || null, draft.planned_date || null, draft.time_text || null, Boolean(draft.routine)]);
    const after = target === 'checklist'
      ? String(now.content || '').trim()
      : JSON.stringify([String(now.content || '').trim(), now.planned_at || null, now.planned_date || null, now.time_text || null, Boolean(now.routine)]);
    const change = before !== after;
    if (change) edited += 1;
    items.push({
      suggestionIndex: index,
      outcome: change ? 'accepted_edited' : 'accepted',
      iconName: target === 'items' ? (now.icon_name || null) : null,
      hasTime: target === 'items' ? Boolean(now.planned_at || now.planned_date) : false
    });
  });
  const manualAdded = (drafts || []).filter(draft => !originalIds.has(draft.clientItemId)).length;
  return {
    reviewId: 'r_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12),
    source: source === 'voice' ? 'voice' : 'text',
    target,
    suggestion: ['not_shown', 'shown_ignored', 'shown_accepted'].includes(options.suggestion) ? options.suggestion : 'not_shown',
    shown: originals.length,
    accepted,
    rejected,
    edited,
    manualAdded,
    items
  };
}

module.exports = {
  LIMIT, ITEM_LIMIT, textLength, newRequestId, newDraft, fromParsed, patchDrafts,
  decorateDrafts, validateDrafts, warningText, reviewFor
};
