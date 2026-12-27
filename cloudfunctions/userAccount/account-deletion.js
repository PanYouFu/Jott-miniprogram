'use strict';

const { isDocumentNotFound } = require('./vendor/cloud-auth/auth');

const UID_COLLECTIONS = Object.freeze([
  'tasks',
  'scenes',
  'routines',
  'checklists',
  'checklist_runs',
  'interaction_operations',
  'behavior_logs',
  'ai_usage_daily',
  'ai_parse_cache',
  'daily_review_settings',
  'daily_review_logs',
  'user_feedback',
  'auth_challenges',
  'account_deletion_requests'
]);

function missingCollection(error) {
  return /collection.*(?:not exists|does not exist)|DATABASE_COLLECTION_NOT_EXIST/i.test(
    String(error && (error.errMsg || error.message) || '')
  );
}

async function readOptional(reference) {
  try {
    const result = await reference.get();
    return result && result.data ? result.data : null;
  } catch (error) {
    if (isDocumentNotFound(error)) return null;
    throw error;
  }
}

function deletionFailure(retryable = true) {
  return {
    success: false,
    code: 'ACCOUNT_DELETION_FAILED',
    error: '账号暂未注销完成，请稍后重试',
    retryable
  };
}

function createAccountDeleter(options) {
  const config = options || {};
  const db = config.db;
  const deleteFile = config.deleteFile;
  const logger = config.logger || console;

  async function removeUidCollection(name, uid) {
    let removed = 0;
    for (;;) {
      let result;
      try {
        result = await db.collection(name).where({ uid }).remove();
      } catch (error) {
        if (missingCollection(error)) return 0;
        throw error;
      }
      const count = Number(result && result.stats && result.stats.removed) || 0;
      removed += count;
      if (count === 0) return removed;
    }
  }

  async function deleteCurrent(uid, identityId) {
    if (!uid || typeof uid !== 'string') return deletionFailure(false);
    let user;
    let identities;
    try {
      user = await readOptional(db.collection('users').doc(uid));
      if (!user) return { success: true, deleted: true, alreadyDeleted: true };
      const listed = await db.collection('user_identities').where({ uid }).limit(100).get();
      identities = listed.data || [];
      if (identityId && !identities.some(row => row && row._id === identityId)) {
        identities.push({ _id: identityId, uid });
      }
    } catch (error) {
      try { logger.error('[account-deletion] account read failed'); } catch (logError) {}
      return deletionFailure(true);
    }

    if (user.avatar_cloud_path) {
      if (typeof deleteFile !== 'function') return deletionFailure(true);
      try {
        await deleteFile({ fileList: [user.avatar_cloud_path] });
      } catch (error) {
        try { logger.error('[account-deletion] avatar cleanup failed'); } catch (logError) {}
        return deletionFailure(true);
      }
    }

    try {
      for (const name of UID_COLLECTIONS) await removeUidCollection(name, uid);
      try {
        await db.collection('ai_quota_whitelist').doc(uid).remove();
      } catch (error) {
        if (!isDocumentNotFound(error) && !missingCollection(error)) throw error;
      }
      await db.runTransaction(async transaction => {
        for (const identity of identities) {
          if (!identity || !identity._id || identity.uid !== uid) continue;
          const reference = transaction.collection('user_identities').doc(identity._id);
          const latest = await readOptional(reference);
          if (latest && latest.uid === uid) await reference.remove();
        }
        const userReference = transaction.collection('users').doc(uid);
        const latestUser = await readOptional(userReference);
        if (latestUser && latestUser._id === uid) await userReference.remove();
      });
      return { success: true, deleted: true, alreadyDeleted: false };
    } catch (error) {
      try { logger.error('[account-deletion] cleanup failed'); } catch (logError) {}
      return deletionFailure(true);
    }
  }

  return { deleteCurrent };
}

module.exports = { UID_COLLECTIONS, createAccountDeleter, deletionFailure };
