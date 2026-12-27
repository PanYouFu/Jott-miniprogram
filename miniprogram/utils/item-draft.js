'use strict';

const {textLength, LIMIT, newRequestId} = require('./capture-draft');

function dateValue(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : String(value);
}

function editable(task) {
  return {
    content: task.content,
    planned_at: dateValue(task.planned_at),
    planned_date: task.planned_date || null,
    time_text: task.time_text || null,
    scene_id: task.scene_id || null,
    routine: task.kind === 'routine'
  };
}

function diff(original, draft) {
  const patch = {};
  const content = String(draft.content || '').trim();
  if (content !== original.content.trim()) patch.content = content;
  const time = draft.planned_at ? dateValue(draft.planned_at) : null;
  const plannedDate = draft.planned_date || null;
  const timeText = draft.time_text || null;
  if (time !== original.planned_at || plannedDate !== original.planned_date || timeText !== original.time_text) {
    patch.planned_at = time;
    patch.planned_date = plannedDate;
    patch.time_text = timeText;
  }
  if ((draft.scene_id || null) !== original.scene_id) patch.scene_id = draft.scene_id || null;
  if (Boolean(draft.routine) !== original.routine) patch.routine = Boolean(draft.routine);
  return patch;
}

function prepareSave(task, revision, draft, requestId = newRequestId()) {
  if (!task || task.status !== 'pending') return {ok: false, error: '这件事项当前不能修改'};
  const content = String(draft.content || '').trim();
  const length = textLength(content);
  if (length < 1 || length > LIMIT) return {ok: false, error: '内容需为 1–500 字'};
  if (draft.planned_at !== null && !Number.isFinite(Date.parse(draft.planned_at))) {
    return {ok: false, error: '计划时间无效，请重新选择'};
  }
  if (draft.planned_date && !/^\d{4}-\d{2}-\d{2}$/.test(draft.planned_date)) {
    return {ok:false, error:'计划日期无效，请重新选择'};
  }
  if ([draft.planned_at, draft.planned_date, draft.time_text].filter(Boolean).length > 1) {
    return {ok:false, error:'计划时间只能保留一种精度'};
  }
  if (draft.scene_id !== null && (typeof draft.scene_id !== 'string' || !draft.scene_id)) {
    return {ok: false, error: '场景选择无效'};
  }
  const original = editable(task);
  const patch = diff(original, draft);
  if (!Object.keys(patch).length) return {ok: false, unchanged: true, error: ''};
  return {ok: true, requestId, payload: {action: 'updateItem', taskId: task._id,
    requestId, revision, patch}};
}

module.exports = {editable, diff, prepareSave};
