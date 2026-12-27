'use strict';

const { write, check, fields } = require('./vendor/interaction/operations');
const domain = require('./checklists');

const WRITE_ACTIONS = new Set([
  'createChecklist', 'renameChecklist', 'deleteChecklist', 'addChecklistTemplateItems',
  'deleteChecklistTemplateItem', 'startChecklistRun', 'setChecklistRunItemChecked', 'setChecklistRunItemsChecked',
  'supplementChecklistRun', 'completeChecklistRun'
]);

function cleanItems(raw) {
  check(Array.isArray(raw) && raw.length > 0);
  return raw.map((row) => {
    fields(row, ['content']);
    check(typeof row.content === 'string');
    return { content: row.content };
  });
}

function baseNames(checklistId) {
  return [
    ['checklists', { _id: checklistId }],
    ['checklist_runs', { checklistId, status: 'active' }]
  ];
}

function requireChecklist(state) {
  const checklist = state.checklists && state.checklists[0];
  check(checklist, 'NOT_FOUND');
  return checklist;
}

function activeRunFor(state, checklist) {
  return checklist.activeRunId
    ? (state.checklist_runs || []).find((run) => run._id === checklist.activeRunId) || null
    : null;
}

function replaceRun(state, run) {
  if (!run) return null;
  return (state.checklist_runs || []).map((row) => (row._id === run._id ? run : row));
}

function checklistIdOf(e) {
  check(typeof e.checklistId === 'string' && e.checklistId.length > 0 && e.checklistId.length <= 80);
  return e.checklistId;
}

function changeChecklist(options, uid, e) {
  check(WRITE_ACTIONS.has(e.action));
  if (e.action === 'createChecklist') {
    check(typeof e.name === 'string');
    check(e.source === 'ai' || e.source === 'managed' || e.source === undefined);
    const items = cleanItems(e.items);
    return write(options, uid, e, [], (state, now) => {
      const checklist = domain.createChecklist({
        uid, name: e.name, items, source: e.source || 'managed', now
      });
      return { ids: [checklist._id], changes: { checklists: [checklist] }, data: { checklist } };
    });
  }

  const checklistId = checklistIdOf(e);
  if (e.action === 'deleteChecklist') {
    return write(options, uid, e, baseNames(checklistId), (state) => {
      const checklist = requireChecklist(state);
      const active = activeRunFor(state, checklist);
      const changes = { checklists: [] };
      if (active) changes.checklist_runs = [];
      return {
        ids: [checklistId].concat(active ? [active._id] : []),
        changes,
        data: { deletedChecklistId: checklistId, deletedActiveRunId: active ? active._id : null }
      };
    });
  }

  if (e.action === 'startChecklistRun') {
    return write(options, uid, e, baseNames(checklistId), (state, now) => {
      const checklist = requireChecklist(state);
      const active = activeRunFor(state, checklist);
      const result = domain.startChecklistRun({ checklist, activeRun: active, now });
      const runs = result.created
        ? (state.checklist_runs || []).concat(result.run).map((row) => (row._id === result.run._id ? result.run : row))
        : replaceRun(state, result.run);
      return {
        ids: [result.run._id, checklistId],
        changes: { checklists: [result.checklist], checklist_runs: runs },
        data: { checklist: result.checklist, run: result.run, created: result.created }
      };
    });
  }

  if (['renameChecklist', 'addChecklistTemplateItems', 'deleteChecklistTemplateItem'].includes(e.action)) {
    return write(options, uid, e, baseNames(checklistId), (state, now) => {
      const checklist = requireChecklist(state);
      const active = activeRunFor(state, checklist);
      let result;
      if (e.action === 'renameChecklist') {
        check(typeof e.name === 'string');
        result = domain.renameChecklist({ checklist, activeRun: active, name: e.name, now });
      } else if (e.action === 'addChecklistTemplateItems') {
        result = domain.addChecklistTemplateItems({ checklist, activeRun: active, items: cleanItems(e.items), now });
      } else {
        check(typeof e.itemId === 'string' && e.itemId.length > 0);
        result = domain.deleteChecklistTemplateItem({ checklist, activeRun: active, itemId: e.itemId, now });
      }
      const changes = { checklists: [result.checklist] };
      if (result.run) changes.checklist_runs = replaceRun(state, result.run);
      return {
        ids: [checklistId].concat(result.run ? [result.run._id] : []),
        changes,
        data: { checklist: result.checklist, run: result.run || null }
      };
    });
  }

  if (['setChecklistRunItemChecked', 'setChecklistRunItemsChecked', 'supplementChecklistRun', 'completeChecklistRun'].includes(e.action)) {
    check(typeof e.runId === 'string' && e.runId.length > 0);
    return write(options, uid, e, baseNames(checklistId), (state, now) => {
      const checklist = requireChecklist(state);
      const run = (state.checklist_runs || []).find((row) => row._id === e.runId);
      check(run, 'NOT_FOUND');
      if (e.action === 'setChecklistRunItemsChecked') {
        check(Array.isArray(e.updates) && e.updates.length > 0);
        for (const row of e.updates) fields(row, ['runItemId', 'checked']);
        const result = domain.setChecklistRunItemsChecked({
          checklist, run, updates: e.updates, now
        });
        return {
          ids: [run._id].concat(e.updates.map((row) => row.runItemId)),
          changes: { checklist_runs: replaceRun(state, result.run) },
          data: { run: result.run }
        };
      }
      if (e.action === 'setChecklistRunItemChecked') {
        check(typeof e.runItemId === 'string' && e.runItemId.length > 0);
        const result = domain.setChecklistRunItemChecked({
          checklist, run, runItemId: e.runItemId, checked: e.checked, now
        });
        return {
          ids: [run._id, e.runItemId],
          changes: { checklist_runs: replaceRun(state, result.run) },
          data: { run: result.run }
        };
      }
      if (e.action === 'supplementChecklistRun') {
        const result = domain.supplementChecklistRun({
          checklist, run, items: cleanItems(e.items), now
        });
        return {
          ids: [checklistId, run._id],
          changes: {
            checklists: [result.checklist],
            checklist_runs: replaceRun(state, result.run)
          },
          data: { checklist: result.checklist, run: result.run, added: result.added }
        };
      }
      const result = domain.completeChecklistRun({ checklist, run, now });
      return {
        ids: [checklistId, run._id],
        changes: {
          checklists: [result.checklist],
          checklist_runs: replaceRun(state, result.record)
        },
        data: { checklist: result.checklist, record: result.record }
      };
    });
  }

  check(false, 'INVALID_ARGUMENT');
}

module.exports = { WRITE_ACTIONS, changeChecklist, cleanItems };
