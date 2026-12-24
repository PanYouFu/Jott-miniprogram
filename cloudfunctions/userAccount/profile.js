'use strict';

const { toAuthFailure } = require('./vendor/cloud-auth/errors');
const {
  validateNickname,
  validateTheme,
  needsProfileCompletion
} = require('./vendor/user-profile-rules');

const TRANSACTION_RETRIES = 5;
const AVATAR_UPLOAD_ID_PATTERN = /^[0-9a-f]{32}$/;
const UID_PATTERN = 'u[0-9a-f]{31}';
const AVATAR_FILE_ID_PATTERN = new RegExp(
  `^cloud://([^/]+)/avatars/(${UID_PATTERN})/([0-9a-f]{32})\\.(jpg|png|webp)$`
);

const PROFILE_MESSAGES = Object.freeze({
  INVALID_PROFILE_INPUT: '资料参数无效',
  NICKNAME_INVALID: '昵称需为 1–20 个字符，且不能包含换行或控制字符',
  AVATAR_UPLOAD_INVALID: '头像上传信息无效，请重新选择头像',
  THEME_INVALID: '主题参数无效',
  PROFILE_UPDATE_FAILED: '资料保存失败，请稍后重试'
});

const RETRYABLE_CODES = new Set(['PROFILE_UPDATE_FAILED']);

function profileFailure(code) {
  const safeCode = PROFILE_MESSAGES[code] ? code : 'PROFILE_UPDATE_FAILED';
  return {
    success: false,
    code: safeCode,
    error: PROFILE_MESSAGES[safeCode],
    retryable: RETRYABLE_CODES.has(safeCode)
  };
}

function envMatches(host, envId) {
  return Boolean(
    host
    && envId
    && (host === envId || host.startsWith(`${envId}.`))
  );
}

function parseAvatarFileId(fileId, expectedUid, envId) {
  if (typeof fileId !== 'string') return null;
  const match = AVATAR_FILE_ID_PATTERN.exec(fileId);
  if (!match) return null;
  if (match[2] !== expectedUid || !envMatches(match[1], envId)) return null;
  return {
    fileID: fileId,
    uploadId: match[3],
    extension: match[4]
  };
}

function isDocumentNotFound(error) {
  const message = String(
    (error && (error.errMsg || error.message)) || error || ''
  );
  return /document with _id .* does not exist/i.test(message);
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

function txAuthError(code) {
  const error = new Error(code);
  error.profileAuthCode = code;
  return error;
}

function effectiveUserTheme(user) {
  return user && user.theme_explicit === true && user.theme === 'morning' ? 'morning' : 'warm';
}

function createProfileUpdater(options) {
  const config = options || {};
  const db = config.db;
  const now = typeof config.now === 'function' ? config.now : () => new Date();
  const logger = config.logger || console;
  const deleteFile = config.deleteFile;

  if (!db || typeof db.runTransaction !== 'function') {
    throw new TypeError('database with runTransaction is required');
  }

  async function safeDelete(fileID) {
    if (typeof deleteFile !== 'function' || !fileID) return;
    try {
      await deleteFile({ fileList: [fileID] });
    } catch (error) {
      logger.warn('[user-profile] old avatar cleanup failed');
    }
  }

  async function update(context, event) {
    const uid = context && context.uid;
    const envId = context && context.envId;
    const input = event && typeof event === 'object' ? event : {};
    const hasNickname = Object.prototype.hasOwnProperty.call(input, 'nickname');
    const hasAvatar = Object.prototype.hasOwnProperty.call(input, 'avatarFileId');
    const hasTheme = Object.prototype.hasOwnProperty.call(input, 'theme');

    if (!uid || (!hasNickname && !hasAvatar && !hasTheme)) {
      return profileFailure('INVALID_PROFILE_INPUT');
    }

    let normalizedNickname = null;
    if (hasNickname) {
      const validation = validateNickname(input.nickname);
      if (!validation.ok) return profileFailure(validation.code);
      normalizedNickname = validation.value;
    }

    let avatarFileId = null;
    if (hasAvatar) {
      const parsed = parseAvatarFileId(input.avatarFileId, uid, envId);
      if (!parsed) return profileFailure('AVATAR_UPLOAD_INVALID');
      avatarFileId = parsed.fileID;
    }

    let theme = null;
    if (hasTheme) {
      const validation = validateTheme(input.theme);
      if (!validation.ok) return profileFailure(validation.code);
      theme = validation.value;
    }

    let currentUser;
    try {
      currentUser = await readOptional(db.collection('users').doc(uid));
    } catch (error) {
      logger.error('[user-profile] user read failed');
      return profileFailure('PROFILE_UPDATE_FAILED');
    }
    if (!currentUser) return toAuthFailure('AUTH_UNAVAILABLE');
    if (currentUser.status === 'pending_deletion') {
      return toAuthFailure('AUTH_ACCOUNT_PENDING_DELETION');
    }
    if (currentUser.status === 'disabled') {
      return toAuthFailure('AUTH_ACCOUNT_DISABLED');
    }
    if (currentUser.status !== 'active') return toAuthFailure('AUTH_ACCOUNT_UNAVAILABLE');

    const nicknameChangeRequested = hasNickname
      && normalizedNickname !== currentUser.nickname;
    const avatarAlreadyStored = hasAvatar
      && (currentUser.avatar_cloud_path || null) === avatarFileId;
    const avatarChangeRequested = hasAvatar && !avatarAlreadyStored;
    const themeChangeRequested = hasTheme && effectiveUserTheme(currentUser) !== theme;

    if (!nicknameChangeRequested && !hasAvatar && !themeChangeRequested) {
      return { success: true, user: Object.assign({}, currentUser, { theme: effectiveUserTheme(currentUser) }) };
    }

    const writeTime = now();
    let transactionResult;
    try {
      transactionResult = await db.runTransaction(async (transaction) => {
        const users = transaction.collection('users');
        const latest = await readOptional(users.doc(uid));
        if (!latest) throw txAuthError('AUTH_UNAVAILABLE');
        if (latest.status === 'pending_deletion') {
          throw txAuthError('AUTH_ACCOUNT_PENDING_DELETION');
        }
        if (latest.status === 'disabled') throw txAuthError('AUTH_ACCOUNT_DISABLED');
        if (latest.status !== 'active') throw txAuthError('AUTH_ACCOUNT_UNAVAILABLE');

        const applyNickname = nicknameChangeRequested
          && normalizedNickname !== latest.nickname;
        const applyAvatar = avatarChangeRequested
          && (latest.avatar_cloud_path || null) !== avatarFileId;
        const applyTheme = themeChangeRequested && effectiveUserTheme(latest) !== theme;
        const finalNickname = applyNickname ? normalizedNickname : latest.nickname;
        const finalAvatar = applyAvatar
          ? avatarFileId
          : (latest.avatar_cloud_path || null);
        const finalTheme = applyTheme ? theme : effectiveUserTheme(latest);
        const completed = latest.profile_completed_at
          || (needsProfileCompletion(finalNickname, finalAvatar) ? writeTime : null);
        const changes = {};

        if (finalNickname !== latest.nickname) changes.nickname = finalNickname;
        if (finalAvatar !== (latest.avatar_cloud_path || null)) {
          changes.avatar_cloud_path = finalAvatar;
        }
        if (applyTheme) {
          changes.theme = finalTheme;
          changes.theme_explicit = true;
        }
        if ((completed || null) !== (latest.profile_completed_at || null)) {
          changes.profile_completed_at = completed;
        }
        if (Object.keys(changes).length > 0) {
          changes.updated_at = writeTime;
          await users.doc(uid).update({ data: changes });
        }

        return {
          user: Object.assign({}, latest, { theme: finalTheme }, changes),
          previousAvatar: latest.avatar_cloud_path || null,
          changed: Object.keys(changes).length > 0
        };
      }, TRANSACTION_RETRIES);
    } catch (error) {
      if (error && error.profileAuthCode) {
        return toAuthFailure(error.profileAuthCode);
      }
      logger.error('[user-profile] profile transaction failed');
      return profileFailure('PROFILE_UPDATE_FAILED');
    }

    const previousAvatar = transactionResult.previousAvatar;
    const finalAvatar = transactionResult.user.avatar_cloud_path || null;
    if (
      transactionResult.changed
      && previousAvatar
      && previousAvatar !== finalAvatar
      && parseAvatarFileId(previousAvatar, uid, envId)
    ) {
      await safeDelete(previousAvatar);
    }

    return { success: true, user: transactionResult.user };
  }

  return { update };
}

module.exports = {
  AVATAR_UPLOAD_ID_PATTERN,
  PROFILE_MESSAGES,
  createProfileUpdater,
  parseAvatarFileId,
  profileFailure
};
