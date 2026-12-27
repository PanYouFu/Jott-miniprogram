'use strict';

const crypto = require('crypto');
const { ERROR_CODES, DomainError } = require('./errors');

const MAX_CHECKLIST_NAME_CHARS = 20;
const MAX_CHECKLIST_ITEM_CHARS = 120;
const MAX_CHECKLIST_ITEMS = 100;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

function makeId(prefix) {
  return (prefix || 'id') + '_' + crypto.randomBytes(12).toString('hex');
}

function unicodeLength(value) {
  return Array.from(String(value || '')).length;
}

function normalizeChecklistName(value) {
  if (typeof value !== 'string') {
    throw new DomainError(ERROR_CODES.INVALID_CHECKLIST_NAME, '清单名称不能为空');
  }
  const name = value.trim();
  const length = unicodeLength(name);
  if (length < 1 || length > MAX_CHECKLIST_NAME_CHARS || CONTROL_RE.test(name)) {
    throw new DomainError(
      ERROR_CODES.INVALID_CHECKLIST_NAME,
      '清单名称需为 1–' + MAX_CHECKLIST_NAME_CHARS + ' 个字'
    );
  }
  return name;
}

function normalizeChecklistItemContent(value) {
  if (typeof value !== 'string') {
    throw new DomainError(ERROR_CODES.INVALID_CONTENT, '条目内容不能为空');
  }
  const content = value.trim();
  const length = unicodeLength(content);
  if (length < 1 || length > MAX_CHECKLIST_ITEM_CHARS || CONTROL_RE.test(content)) {
    throw new DomainError(
      ERROR_CODES.INVALID_CONTENT,
      '条目内容需为 1–' + MAX_CHECKLIST_ITEM_CHARS + ' 个字'
    );
  }
  return content;
}

function normalizeIncomingItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length < 1) {
    throw new DomainError(ERROR_CODES.INVALID_CONTENT, '至少需要一条清单条目');
  }
  return rawItems.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new DomainError(ERROR_CODES.INVALID_CONTENT, '条目内容无效');
    }
    return { content: normalizeChecklistItemContent(row.content) };
  });
}

function createChecklist(input) {
  const payload = input || {};
  const uid = payload.uid;
  if (typeof uid !== 'string' || !uid) throw new DomainError(ERROR_CODES.NOT_FOUND, '记录不存在');
  const name = normalizeChecklistName(payload.name);
  const incoming = normalizeIncomingItems(payload.items);
  if (incoming.length > MAX_CHECKLIST_ITEMS) {
    throw new DomainError(ERROR_CODES.CHECKLIST_FULL, '一份清单最多保存 ' + MAX_CHECKLIST_ITEMS + ' 项');
  }
  const source = payload.source === 'ai' ? 'ai' : 'managed';
  const now = payload.now;
  const nextId = typeof payload.idFactory === 'function'
    ? payload.idFactory : (prefix) => makeId(prefix);
  const items = incoming.map((row, order) => ({
    itemId: nextId('ci'),
    content: row.content,
    order
  }));
  return {
    _id: nextId('cl'),
    uid,
    name,
    items,
    activeRunId: null,
    source,
    created_at: now,
    updated_at: now
  };
}

function findActiveRun(checklist, activeRun) {
  if (!checklist || !checklist.activeRunId) return null;
  if (!activeRun || activeRun._id !== checklist.activeRunId || activeRun.uid !== checklist.uid
    || activeRun.checklistId !== checklist._id || activeRun.status !== 'active') {
    throw new DomainError(ERROR_CODES.CONFLICT, '当前核对状态已变化，请刷新');
  }
  return activeRun;
}

function renameChecklist(input) {
  const payload = input || {};
  const checklist = payload.checklist;
  if (!checklist) throw new DomainError(ERROR_CODES.NOT_FOUND, '清单不存在');
  const name = normalizeChecklistName(payload.name);
  const now = payload.now;
  const activeRun = findActiveRun(checklist, payload.activeRun);
  const nextChecklist = Object.assign({}, checklist, { name, updated_at: now });
  const nextRun = activeRun
    ? Object.assign({}, activeRun, { checklistName: name, updated_at: now })
    : null;
  return { checklist: nextChecklist, run: nextRun };
}

function addChecklistTemplateItems(input) {
  const payload = input || {};
  const checklist = payload.checklist;
  if (!checklist) throw new DomainError(ERROR_CODES.NOT_FOUND, '清单不存在');
  const incoming = normalizeIncomingItems(payload.items);
  if (checklist.items.length + incoming.length > MAX_CHECKLIST_ITEMS) {
    throw new DomainError(ERROR_CODES.CHECKLIST_FULL, '一份清单最多保存 ' + MAX_CHECKLIST_ITEMS + ' 项');
  }
  const now = payload.now;
  const nextId = typeof payload.idFactory === 'function'
    ? payload.idFactory : (prefix) => makeId(prefix);
  const activeRun = findActiveRun(checklist, payload.activeRun);
  const addedTemplate = incoming.map((row, index) => ({
    itemId: nextId('ci'),
    content: row.content,
    order: checklist.items.length + index
  }));
  const nextChecklist = Object.assign({}, checklist, {
    items: checklist.items.concat(addedTemplate),
    updated_at: now
  });
  let nextRun = null;
  if (activeRun) {
    const addedRun = addedTemplate.map((item) => ({
      runItemId: nextId('ri'),
      templateItemId: item.itemId,
      content: item.content,
      checked: false
    }));
    nextRun = Object.assign({}, activeRun, {
      items: activeRun.items.concat(addedRun),
      updated_at: now
    });
  }
  return { checklist: nextChecklist, run: nextRun };
}

function deleteChecklistTemplateItem(input) {
  const payload = input || {};
  const checklist = payload.checklist;
  if (!checklist) throw new DomainError(ERROR_CODES.NOT_FOUND, '清单不存在');
  const itemId = payload.itemId;
  if (typeof itemId !== 'string' || !itemId) throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '缺少条目');
  if (!checklist.items.some((item) => item.itemId === itemId)) {
    throw new DomainError(ERROR_CODES.NOT_FOUND, '条目不存在');
  }
  if (checklist.items.length <= 1) {
    throw new DomainError(ERROR_CODES.CHECKLIST_EMPTY, '至少保留一项，或直接删除整份清单');
  }
  const now = payload.now;
  const activeRun = findActiveRun(checklist, payload.activeRun);
  const items = checklist.items
    .filter((item) => item.itemId !== itemId)
    .map((item, order) => Object.assign({}, item, { order }));
  const nextChecklist = Object.assign({}, checklist, { items, updated_at: now });
  const nextRun = activeRun
    ? Object.assign({}, activeRun, {
      items: activeRun.items.filter((item) => item.templateItemId !== itemId),
      updated_at: now
    })
    : null;
  return { checklist: nextChecklist, run: nextRun };
}

function startChecklistRun(input) {
  const payload = input || {};
  const checklist = payload.checklist;
  if (!checklist) throw new DomainError(ERROR_CODES.NOT_FOUND, '清单不存在');
  const now = payload.now;
  if (checklist.activeRunId) {
    const activeRun = findActiveRun(checklist, payload.activeRun);
    return { checklist, run: activeRun, created: false };
  }
  if (!Array.isArray(checklist.items) || checklist.items.length < 1) {
    throw new DomainError(ERROR_CODES.CHECKLIST_EMPTY, '清单里还没有条目');
  }
  const nextId = typeof payload.idFactory === 'function'
    ? payload.idFactory : (prefix) => makeId(prefix);
  const runId = nextId('cr');
  const items = checklist.items.map((item) => ({
    runItemId: nextId('ri'),
    templateItemId: item.itemId,
    content: item.content,
    checked: false
  }));
  const run = {
    _id: runId,
    uid: checklist.uid,
    checklistId: checklist._id,
    checklistName: checklist.name,
    items,
    status: 'active',
    started_at: now,
    completed_at: null,
    updated_at: now
  };
  const nextChecklist = Object.assign({}, checklist, { activeRunId: runId, updated_at: now });
  return { checklist: nextChecklist, run, created: true };
}

function activeRunFor(checklist, run) {
  if (!run || run.uid !== checklist.uid || run.checklistId !== checklist._id
    || run.status !== 'active' || checklist.activeRunId !== run._id) {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '这次核对已经结束或发生变化');
  }
  return run;
}

function setChecklistRunItemsChecked(input) {
  const payload = input || {};
  const checklist = payload.checklist;
  const run = payload.run;
  if (!checklist || !run) throw new DomainError(ERROR_CODES.NOT_FOUND, '核对该记录不存在');
  activeRunFor(checklist, run);
  if (!Array.isArray(payload.updates) || payload.updates.length < 1 || payload.updates.length > MAX_CHECKLIST_ITEMS) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '勾选条目无效');
  }
  const updates = new Map();
  for (const row of payload.updates) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || typeof row.runItemId !== 'string' || !row.runItemId
      || typeof row.checked !== 'boolean' || updates.has(row.runItemId)) {
      throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, '勾选状态无效');
    }
    updates.set(row.runItemId, row.checked);
  }
  let found = 0;
  const items = run.items.map((item) => {
    if (!updates.has(item.runItemId)) return item;
    found++;
    return Object.assign({}, item, { checked: updates.get(item.runItemId) });
  });
  if (found !== updates.size) throw new DomainError(ERROR_CODES.NOT_FOUND, '条目不存在');
  return { run: Object.assign({}, run, { items, updated_at: payload.now }) };
}

function setChecklistRunItemChecked(input) {
  const payload = input || {};
  return setChecklistRunItemsChecked({
    ...payload,
    updates: [{ runItemId: payload.runItemId, checked: payload.checked }]
  });
}

function supplementChecklistRun(input) {
  const payload = input || {};
  const checklist = payload.checklist;
  const run = payload.run;
  if (!checklist || !run) throw new DomainError(ERROR_CODES.NOT_FOUND, '核对该记录不存在');
  activeRunFor(checklist, run);
  const incoming = normalizeIncomingItems(payload.items);
  if (checklist.items.length + incoming.length > MAX_CHECKLIST_ITEMS) {
    throw new DomainError(ERROR_CODES.CHECKLIST_FULL, '一份清单最多保存 ' + MAX_CHECKLIST_ITEMS + ' 项');
  }
  const now = payload.now;
  const nextId = typeof payload.idFactory === 'function'
    ? payload.idFactory : (prefix) => makeId(prefix);
  const addedTemplate = incoming.map((row, index) => ({
    itemId: nextId('ci'),
    content: row.content,
    order: checklist.items.length + index
  }));
  const addedRun = addedTemplate.map((item) => ({
    runItemId: nextId('ri'),
    templateItemId: item.itemId,
    content: item.content,
    checked: false
  }));
  return {
    checklist: Object.assign({}, checklist, {
      items: checklist.items.concat(addedTemplate),
      updated_at: now
    }),
    run: Object.assign({}, run, {
      items: run.items.concat(addedRun),
      updated_at: now
    }),
    added: incoming.length
  };
}

function completeChecklistRun(input) {
  const payload = input || {};
  const checklist = payload.checklist;
  const run = payload.run;
  if (!checklist || !run) throw new DomainError(ERROR_CODES.NOT_FOUND, '核对该记录不存在');
  activeRunFor(checklist, run);
  const now = payload.now;
  const record = Object.assign({}, run, {
    checklistName: checklist.name,
    status: 'completed',
    completed_at: now,
    updated_at: now
  });
  return {
    checklist: Object.assign({}, checklist, { activeRunId: null, updated_at: now }),
    record
  };
}

function countChecked(run) {
  return (Array.isArray(run && run.items) ? run.items : []).filter((item) => item && item.checked === true).length;
}

function summarizeChecklist(checklist, activeRun, lastCompletedRun) {
  const run = checklist && checklist.activeRunId && activeRun
    && activeRun._id === checklist.activeRunId && activeRun.status === 'active' ? activeRun : null;
  const completed = checklist && lastCompletedRun && lastCompletedRun.status === 'completed'
    && lastCompletedRun.uid === checklist.uid && lastCompletedRun.checklistId === checklist._id
    ? lastCompletedRun : null;
  return {
    _id: checklist._id,
    name: checklist.name,
    itemCount: checklist.items.length,
    created_at: checklist.created_at,
    updated_at: checklist.updated_at,
    activeRun: run ? {
      runId: run._id,
      checked: countChecked(run),
      total: run.items.length
    } : null,
    lastCompletedRun: completed ? {
      runId: completed._id,
      checked: countChecked(completed),
      total: completed.items.length,
      completed_at: completed.completed_at
    } : null
  };
}

function templateView(checklist) {
  return (checklist.items || []).map((item) => ({ itemId: item.itemId, content: item.content, order: item.order }));
}

function runView(run) {
  if (!run) return null;
  return {
    _id: run._id,
    status: run.status,
    items: run.items.map((item) => ({
      runItemId: item.runItemId,
      content: item.content,
      checked: item.checked === true
    })),
    checked: countChecked(run),
    total: run.items.length,
    started_at: run.started_at
  };
}

function recordView(run) {
  return {
    _id: run._id,
    checklistId: run.checklistId,
    checklistName: run.checklistName,
    status: 'completed',
    items: run.items.map((item) => ({
      runItemId: item.runItemId,
      content: item.content,
      checked: item.checked === true
    })),
    checked: countChecked(run),
    total: run.items.length,
    started_at: run.started_at,
    completed_at: run.completed_at
  };
}

function historySummary(run) {
  return {
    runId: run._id,
    checklistId: run.checklistId,
    checklistName: run.checklistName,
    checked: countChecked(run),
    total: run.items.length,
    completed_at: run.completed_at
  };
}

module.exports = {
  MAX_CHECKLIST_NAME_CHARS,
  MAX_CHECKLIST_ITEM_CHARS,
  MAX_CHECKLIST_ITEMS,
  makeId,
  normalizeChecklistName,
  normalizeChecklistItemContent,
  createChecklist,
  renameChecklist,
  addChecklistTemplateItems,
  deleteChecklistTemplateItem,
  startChecklistRun,
  setChecklistRunItemChecked,
  setChecklistRunItemsChecked,
  supplementChecklistRun,
  completeChecklistRun,
  countChecked,
  summarizeChecklist,
  templateView,
  runView,
  recordView,
  historySummary
};
