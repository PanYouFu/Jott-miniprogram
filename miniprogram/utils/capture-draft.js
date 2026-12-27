'use strict';

const LIMIT = 500;
const {timeLabel} = require('./scene-layout');
const textLength = value => Array.from(String(value || '').trim()).length;

function newRequestId(now = Date.now(), random = Math.random) {
  let hex = '';
  for (let i = 0; i < 16; i++) hex += Math.floor(random() * 256).toString(16).padStart(2, '0');
  return `${now}_${hex.slice(0, 32)}`;
}

function copyScene(scene) {
  if (!scene || typeof scene !== 'object') return null;
  if (typeof scene.id === 'string' && scene.id) return {id: scene.id};
  if (typeof scene.proposalId === 'string' && typeof scene.name === 'string') {
    return {proposalId: scene.proposalId, name: scene.name, icon: scene.icon || null};
  }
  return null;
}

function newDraft(seed = {}, random = Math.random) {
  return {
    clientItemId: seed.clientItemId || `i${Math.floor(random() * 0xffffffff).toString(16)}`,
    content: String(seed.content || ''),
    planned_at: seed.planned_at || null,
    planned_date: seed.planned_date || null,
    time_text: seed.time_text || null,
    scene: copyScene(seed.scene),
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
    routine: Boolean(options.daily || item.routine),
    scene: copyScene(item.scene) || (options.sceneId ? {id: options.sceneId} : null)
  }, random));
}

function patchDrafts(drafts, id, patch) {
  const current = drafts.find(draft => draft.clientItemId === id);
  if (!current) return drafts;
  const proposalId = current.scene && current.scene.proposalId;
  return drafts.map(draft => {
    if (draft.clientItemId === id) {
      if ('proposalName' in patch) {
        const name = String(patch.proposalName);
        return {...draft, scene: draft.scene ? {...draft.scene, name} : null};
      }
      const next = {...draft, ...patch};
      if ('scene' in patch) next.scene = copyScene(patch.scene);
      const has = key => Object.prototype.hasOwnProperty.call(patch, key);
      if (has('planned_at') && patch.planned_at) { next.planned_date = null; next.time_text = null; }
      else if (has('planned_at') && !has('planned_date') && !has('time_text')) { next.planned_date = null; next.time_text = null; }
      if (has('planned_date') && patch.planned_date) { next.planned_at = null; next.time_text = null; }
      if (has('time_text') && patch.time_text) { next.planned_at = null; next.planned_date = null; }
      if (next.routine) { next.planned_date = null; next.time_text = null; }
      return next;
    }
    if (patch.proposalName !== undefined && proposalId
      && draft.scene && draft.scene.proposalId === proposalId) {
      return {...draft, scene: {...draft.scene, name: patch.proposalName}};
    }
    return draft;
  });
}

function sceneOptions(drafts, scenes) {
  const options = [{key: '', label: '未归类', scene: null}];
  (scenes || []).forEach(scene => options.push({key: `id:${scene._id}`, label: scene.name, scene: {id: scene._id}}));
  const seen = new Set();
  drafts.forEach(draft => {
    const scene = draft.scene;
    if (!scene || !scene.proposalId || seen.has(scene.proposalId)) return;
    seen.add(scene.proposalId);
    options.push({key: `proposal:${scene.proposalId}`, label: `新场景 · ${scene.name || '未命名'}`, scene: copyScene(scene)});
  });
  return options;
}

function decorateDrafts(drafts, scenes, now = Date.now()) {
  const names = new Map((scenes || []).map(scene => [scene._id, scene.name]));
  return drafts.map(draft => {
    const scene = draft.scene;
    const newScene = Boolean(scene && scene.proposalId);
    const sceneLabel = !scene ? '未归类'
      : newScene ? `${scene.name || '未命名'} · 新场景` : names.get(scene.id) || '已选场景';
    return {...draft, sceneLabel, newScene, timeLabel: timeLabel(draft, now)};
  });
}

function validateDrafts(drafts) {
  if (!drafts.length) return {ok: false, error: '至少保留一条事项', invalidId: ''};
  const ids = new Set();
  const proposals = new Map();
  for (const draft of drafts) {
    if (!draft.clientItemId || ids.has(draft.clientItemId)) {
      return {ok: false, error: '草稿编号无效，请重新整理', invalidId: draft.clientItemId || ''};
    }
    ids.add(draft.clientItemId);
    const length = textLength(draft.content);
    if (draft.content.trim() !== draft.content) {
      // 保存前清理首尾空白与换行；中间内容原样保留。
    }
    if (length < 1 || length > LIMIT) {
      return {ok: false, invalidId: draft.clientItemId,
        error: length ? `内容需在 ${LIMIT} 字以内，请精简后保存` : '写点内容再记下'};
    }
    if (draft.planned_at !== null && !Number.isFinite(Date.parse(draft.planned_at))) {
      return {ok: false, invalidId: draft.clientItemId, error: '计划时间无效，请重新选择'};
    }
    if (draft.planned_date && !/^\d{4}-\d{2}-\d{2}$/.test(draft.planned_date)) {
      return {ok: false, invalidId: draft.clientItemId, error: '计划日期无效，请重新选择'};
    }
    if ([draft.planned_at || null, draft.planned_date || null, draft.time_text || null].filter(Boolean).length > 1) {
      return {ok: false, invalidId: draft.clientItemId, error: '计划时间只能保留一种精度'};
    }
    if (draft.scene && draft.scene.proposalId) {
      const name = draft.scene.name.trim();
      if (!name || Array.from(name).length > 10 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(name)) {
        return {ok: false, invalidId: draft.clientItemId, error: '新场景名需为 1–10 个字'};
      }
      const old = proposals.get(draft.scene.proposalId);
      const icon = draft.scene.icon || null;
      if (old && (old.name !== name || old.icon !== icon)) {
        return {ok: false, invalidId: draft.clientItemId, error: '同名新场景的写法不一致，请统一'};
      }
      proposals.set(draft.scene.proposalId, {name, icon});
    }
  }
  return {ok: true, items: drafts.map(draft => ({
    clientItemId: draft.clientItemId,
    content: draft.content.trim(),
    planned_at: draft.planned_at ? new Date(draft.planned_at).toISOString() : null,
    planned_date: draft.routine ? null : (draft.planned_date || null),
    time_text: draft.routine ? null : (draft.time_text || null),
    scene: draft.scene && draft.scene.proposalId
      ? {proposalId: draft.scene.proposalId, name: draft.scene.name.trim(), icon: draft.scene.icon || null}
      : copyScene(draft.scene),
    routine: Boolean(draft.routine),
    icon_name: draft.icon_name || null,
    emoji: draft.emoji || null
  }))};
}

function warningText(warnings) {
  const messages = {
    output_truncated: '内容较多，只整理了前 15 项，可以再补一条',
    item_truncated: '有一条内容较长，请检查后再记下',
    invalid_fields: '有些内容没识别清楚，请检查场景和时间',
    invalid_time: '有些时间不够明确，已按原文保留，未设置具体时刻'
  };
  return (Array.isArray(warnings) ? warnings : []).map(code => messages[code]).filter(Boolean);
}

function reviewFor(originalDrafts, drafts, source, sceneIds) {
  if (!originalDrafts.length) return null;
  const allowed = new Set(sceneIds || []);
  const originals = new Map(originalDrafts.map((draft, index) => [draft.clientItemId, {draft, index}]));
  const current = new Map(drafts.map(draft => [draft.clientItemId, draft]));
  const fields = draft => JSON.stringify([draft.content.trim(), draft.planned_at, draft.planned_date, draft.time_text, draft.scene, draft.routine]);
  let accepted = 0, rejected = 0, edited = 0;
  const items = [];
  originalDrafts.forEach((draft, index) => {
    const now = current.get(draft.clientItemId);
    if (!now) {
      rejected += 1;
      items.push({suggestionIndex: index, outcome: 'rejected', sceneId: null, iconName: null, hasTime: false});
      return;
    }
    accepted += 1;
    const change = fields(draft) !== fields(now);
    if (change) edited += 1;
    const scene = now.scene && allowed.has(now.scene.id) ? now.scene.id : null;
    items.push({suggestionIndex: index, outcome: change ? 'accepted_edited' : 'accepted',
      sceneId: scene, iconName: now.icon_name || null, hasTime: Boolean(now.planned_at || now.planned_date)});
  });
  const manualAdded = drafts.filter(draft => !originals.has(draft.clientItemId)).length;
  return {
    reviewId: `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`,
    source: source === 'voice' ? 'voice' : 'text', sceneId: null, shown: originalDrafts.length,
    accepted, rejected, edited, manualAdded, items
  };
}

module.exports = {
  LIMIT, textLength, newRequestId, newDraft, fromParsed, patchDrafts,
  sceneOptions, decorateDrafts, validateDrafts, warningText, reviewFor
};
