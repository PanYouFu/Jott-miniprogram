'use strict';

const UID_FIELD_COLLECTIONS = ['tasks', 'behavior_logs', 'reminder_logs'];

function emptyCollectionSummary() {
  return { scanned: 0, alreadyMapped: 0, toUpdate: 0, conflicts: 0 };
}

function emptySettingsSummary() {
  return { scanned: 0, alreadyMapped: 0, toCreate: 0, toDisable: 0, conflicts: 0 };
}

function settingsDataFromLegacy(doc, uid) {
  const data = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key === '_id' || key === '_openid' || key === 'uid') continue;
    data[key] = value;
  }
  data.uid = uid;
  return data;
}

/**
 * 纯规划：根据只读 source 与 active wechat_mp identities 生成安全摘要和内部动作。
 * 返回值包含内部文档 ID，CLI 只能输出 summary。
 */
function planMigration(input) {
  const source = input && input.source && typeof input.source === 'object'
    ? input.source
    : {};
  const identities = Array.isArray(input && input.identities) ? input.identities : [];
  const summary = {
    tasks: emptyCollectionSummary(),
    behavior_logs: emptyCollectionSummary(),
    reminder_logs: emptyCollectionSummary(),
    reminder_settings: emptySettingsSummary(),
    conflicts: 0
  };
  const actions = {
    setUid: [],
    createSettings: [],
    disableLegacySettings: []
  };
  const mapping = new Map();
  const ambiguousSubjects = new Set();
  let globalConflicts = 0;

  for (const identity of identities) {
    if (!identity || identity.provider !== 'wechat_mp' || identity.status !== 'active') {
      continue;
    }
    const subject = typeof identity.subject === 'string' ? identity.subject.trim() : '';
    const uid = typeof identity.uid === 'string' ? identity.uid.trim() : '';
    if (!subject || !uid) {
      globalConflicts += 1;
      continue;
    }
    if (mapping.has(subject) && mapping.get(subject) !== uid) {
      ambiguousSubjects.add(subject);
      globalConflicts += 1;
      continue;
    }
    mapping.set(subject, uid);
  }

  for (const collection of UID_FIELD_COLLECTIONS) {
    const docs = Array.isArray(source[collection]) ? source[collection] : [];
    const bucket = summary[collection];
    for (const doc of docs) {
      bucket.scanned += 1;
      const id = doc && doc._id;
      const existing = doc && doc.uid;
      const legacyOwner = doc && doc._openid;
      const mapped = typeof legacyOwner === 'string' ? mapping.get(legacyOwner) : null;

      if (!id) {
        bucket.conflicts += 1;
        continue;
      }
      if (existing !== undefined && existing !== null) {
        if (
          typeof existing !== 'string'
          || !existing
          || (legacyOwner && (!mapped || mapped !== existing))
        ) {
          bucket.conflicts += 1;
          continue;
        }
        bucket.alreadyMapped += 1;
        continue;
      }
      if (
        typeof legacyOwner !== 'string'
        || !legacyOwner
        || ambiguousSubjects.has(legacyOwner)
        || !mapped
      ) {
        bucket.conflicts += 1;
        continue;
      }

      bucket.toUpdate += 1;
      actions.setUid.push({ collection, id, uid: mapped });
    }
  }

  const settingsBucket = summary.reminder_settings;
  const settingsDocs = Array.isArray(source.reminder_settings) ? source.reminder_settings : [];
  const currentByUid = new Map();
  const legacyEntries = [];

  for (const doc of settingsDocs) {
    settingsBucket.scanned += 1;
    const id = doc && doc._id;
    const uid = doc && doc.uid;
    if (!id) {
      settingsBucket.conflicts += 1;
      continue;
    }
    if (uid !== undefined && uid !== null) {
      if (typeof uid !== 'string' || !uid || id !== uid || currentByUid.has(uid)) {
        settingsBucket.conflicts += 1;
        continue;
      }
      currentByUid.set(uid, doc);
      settingsBucket.alreadyMapped += 1;
      continue;
    }

    const legacyOwner = doc._openid || id;
    const mapped = typeof legacyOwner === 'string' ? mapping.get(legacyOwner) : null;
    if (!mapped || ambiguousSubjects.has(legacyOwner)) {
      settingsBucket.conflicts += 1;
      continue;
    }
    legacyEntries.push({ doc, uid: mapped });
  }

  const legacyByUid = new Map();
  for (const entry of legacyEntries) {
    if (legacyByUid.has(entry.uid)) {
      settingsBucket.conflicts += 1;
      legacyByUid.get(entry.uid).conflict = true;
      entry.conflict = true;
    } else {
      legacyByUid.set(entry.uid, entry);
    }
  }

  for (const entry of legacyEntries) {
    if (entry.conflict) continue;
    const current = currentByUid.get(entry.uid);
    if (!current) {
      settingsBucket.toCreate += 1;
      actions.createSettings.push({
        id: entry.uid,
        data: settingsDataFromLegacy(entry.doc, entry.uid)
      });
    }
    if (entry.doc.enabled !== false) {
      settingsBucket.toDisable += 1;
      actions.disableLegacySettings.push(entry.doc._id);
    }
  }

  const documentConflicts = Object.values(summary)
    .filter((item) => item && typeof item === 'object' && 'conflicts' in item)
    .reduce((total, item) => total + item.conflicts, 0);
  summary.conflicts = globalConflicts + documentConflicts;

  return {
    ok: summary.conflicts === 0,
    summary,
    actions,
    conflicts: summary.conflicts
  };
}

async function applyMigration(input) {
  const plan = input && input.plan;
  const write = input && input.write;
  const applied = {
    tasks: 0,
    behavior_logs: 0,
    reminder_logs: 0,
    settingsCreated: 0,
    settingsDisabled: 0
  };

  if (!plan || !plan.ok) {
    return { ok: false, applied };
  }
  if (
    !write
    || typeof write.updateDocument !== 'function'
    || typeof write.setDocument !== 'function'
  ) {
    throw new TypeError('migration writer is required');
  }

  for (const action of plan.actions.setUid) {
    await write.updateDocument(action.collection, action.id, { uid: action.uid });
    if (Object.prototype.hasOwnProperty.call(applied, action.collection)) {
      applied[action.collection] += 1;
    }
  }
  for (const action of plan.actions.createSettings) {
    await write.setDocument('reminder_settings', action.id, action.data);
    applied.settingsCreated += 1;
  }
  for (const legacyId of plan.actions.disableLegacySettings) {
    await write.updateDocument('reminder_settings', legacyId, { enabled: false });
    applied.settingsDisabled += 1;
  }
  if (typeof write.flush === 'function') {
    await write.flush();
  }

  return { ok: true, applied };
}

module.exports = {
  UID_FIELD_COLLECTIONS,
  planMigration,
  applyMigration
};
