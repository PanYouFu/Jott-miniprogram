'use strict';

const {
  DEFAULT_NICKNAME,
  normalizeNickname,
  validateNickname
} = require('./user-profile-rules');

const PROFILE_ERROR_MESSAGES = Object.freeze({
  INVALID_PROFILE_INPUT: '资料参数无效',
  NICKNAME_INVALID: '昵称需为 1–20 个字符，且不能包含换行或控制字符',
  AVATAR_UPLOAD_INVALID: '头像上传信息无效，请重新选择头像',
  AVATAR_UPLOAD_FAILED: '头像上传失败，请稍后重试',
  PROFILE_UPDATE_FAILED: '资料保存失败，请稍后重试',
  AUTH_UNAUTHENTICATED: '未获取到可信登录身份',
  AUTH_IDENTITY_INACTIVE: '当前登录身份不可用',
  AUTH_ACCOUNT_PENDING_DELETION: '账号正在注销处理中，当前操作暂不可用',
  AUTH_ACCOUNT_DISABLED: '账号已停用',
  AUTH_ACCOUNT_UNAVAILABLE: '账号当前不可用',
  AUTH_UNAVAILABLE: '账号服务暂不可用，请稍后重试'
});

function startOfLocalDay(value) {
  const d = value ? new Date(value) : new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 资料卡第二行：有任务显示记录数量与使用天数，无任务显示「刚刚开始」。 */
function formatProfileDays(totalCount, firstCreatedAt, now) {
  const count = Number(totalCount) || 0;
  if (!count || !firstCreatedAt) {
    return { totalText: '', daysText: '', line: '刚刚开始' };
  }
  const first = new Date(firstCreatedAt);
  if (isNaN(first.getTime())) {
    return { totalText: '一起记下了 ' + count + ' 件事', daysText: '', line: '一起记下了 ' + count + ' 件事' };
  }
  const today = now ? new Date(now) : new Date();
  const days = Math.max(1, Math.floor((startOfLocalDay(today) - startOfLocalDay(first)) / 86400000) + 1);
  return {
    totalText: '一起记下了 ' + count + ' 件事',
    daysText: '使用 ' + days + ' 天',
    line: '一起记下了 ' + count + ' 件事'
  };
}

const DISCARD_AVATAR_CODES = new Set(['AVATAR_UPLOAD_INVALID']);

function profileErrorText(code) {
  return PROFILE_ERROR_MESSAGES[code] || PROFILE_ERROR_MESSAGES.PROFILE_UPDATE_FAILED;
}

function profileInitial(nickname) {
  const normalized = normalizeNickname(nickname) || DEFAULT_NICKNAME;
  return Array.from(normalized)[0] || 'J';
}

function buildProfileView(user, line) {
  const source = user && typeof user === 'object' ? user : {};
  const name = normalizeNickname(source.nickname) || DEFAULT_NICKNAME;
  return {
    uid: source.uid || '',
    avatarCloudPath: source.avatarCloudPath || '',
    name,
    line: line || '刚刚开始',
    initial: profileInitial(name),
    status: source.status || 'active'
  };
}

function generateUploadId() {
  let result = '';
  while (result.length < 32) {
    result += Math.floor(Math.random() * 0x100000000)
      .toString(16)
      .padStart(8, '0');
  }
  return result.slice(0, 32);
}

function avatarExtensionFromPath(filePath) {
  const match = /\.([a-zA-Z0-9]+)(?:[?#].*)?$/.exec(String(filePath || ''));
  const extension = match ? match[1].toLowerCase() : '';
  if (extension === 'jpeg' || extension === 'jpg') return 'jpg';
  if (extension === 'png' || extension === 'webp') return extension;
  return 'jpg';
}

function createProfileEditor(options) {
  const config = options || {};
  const callFunction = typeof config.callFunction === 'function'
    ? config.callFunction
    : (request) => wx.cloud.callFunction(request);
  const uploadFile = typeof config.uploadFile === 'function'
    ? config.uploadFile
    : (request) => wx.cloud.uploadFile(request);
  const deleteFile = typeof config.deleteFile === 'function'
    ? config.deleteFile
    : (request) => wx.cloud.deleteFile(request);
  const makeUploadId = typeof config.generateUploadId === 'function'
    ? config.generateUploadId
    : generateUploadId;

  async function discardPending(pendingUpload) {
    if (!pendingUpload || !pendingUpload.avatarFileId) return;
    try {
      await deleteFile({ fileList: [pendingUpload.avatarFileId] });
    } catch (error) {
      // 清理是 best-effort；不把网络/权限细节暴露给用户。
    }
  }

  async function save(input) {
    const params = input && typeof input === 'object' ? input : {};
    const currentUser = params.currentUser;
    if (!currentUser || !currentUser.uid) {
      return {
        success: false,
        code: 'AUTH_UNAVAILABLE',
        error: profileErrorText('AUTH_UNAVAILABLE'),
        retryable: true,
        pendingUpload: params.pendingUpload || null
      };
    }

    const validation = validateNickname(params.nickname);
    if (!validation.ok) {
      return {
        success: false,
        code: validation.code,
        error: profileErrorText(validation.code),
        retryable: false,
        local: true,
        pendingUpload: params.pendingUpload || null
      };
    }

    const normalizedNickname = validation.value;
    const nicknameChanged = normalizedNickname !== currentUser.nickname;
    const avatarTempPath = params.avatarTempPath || '';
    const hasAvatar = Boolean(avatarTempPath);

    if (!nicknameChanged && !hasAvatar) {
      return {
        success: true,
        unchanged: true,
        user: currentUser,
        pendingUpload: null
      };
    }

    let pendingUpload = params.pendingUpload || null;
    if (hasAvatar) {
      const reusable = pendingUpload
        && pendingUpload.uid === currentUser.uid
        && pendingUpload.tempFilePath === avatarTempPath
        && pendingUpload.uploadId
        && pendingUpload.avatarFileId;
      if (!reusable) {
        if (pendingUpload) await discardPending(pendingUpload);
        const uploadId = makeUploadId();
        const extension = avatarExtensionFromPath(avatarTempPath);
        const cloudPath = `avatars/${currentUser.uid}/${uploadId}.${extension}`;
        let uploaded;
        try {
          uploaded = await uploadFile({
            cloudPath,
            filePath: avatarTempPath
          });
        } catch (error) {
          return {
            success: false,
            code: 'AVATAR_UPLOAD_FAILED',
            error: profileErrorText('AVATAR_UPLOAD_FAILED'),
            retryable: true,
            pendingUpload: null
          };
        }
        if (!uploaded || typeof uploaded.fileID !== 'string') {
          return {
            success: false,
            code: 'AVATAR_UPLOAD_FAILED',
            error: profileErrorText('AVATAR_UPLOAD_FAILED'),
            retryable: true,
            pendingUpload: null
          };
        }
        pendingUpload = {
          uid: currentUser.uid,
          uploadId,
          avatarFileId: uploaded.fileID,
          tempFilePath: avatarTempPath
        };
      }
    } else {
      pendingUpload = null;
    }

    const payload = { action: 'updateProfile' };
    if (nicknameChanged) payload.nickname = normalizedNickname;
    if (hasAvatar) {
      payload.avatarFileId = pendingUpload.avatarFileId;
    }

    let response;
    try {
      response = await callFunction({
        name: 'userAccount',
        data: payload
      });
    } catch (error) {
      return {
        success: false,
        code: 'PROFILE_UPDATE_FAILED',
        error: profileErrorText('PROFILE_UPDATE_FAILED'),
        retryable: true,
        pendingUpload
      };
    }

    const result = response && response.result;
    if (
      result
      && result.success === true
      && result.user
      && result.user.uid === currentUser.uid
    ) {
      return {
        success: true,
        user: result.user,
        pendingUpload: null
      };
    }

    const code = (result && result.code) || 'PROFILE_UPDATE_FAILED';
    let nextPending = pendingUpload;
    if (hasAvatar && pendingUpload && DISCARD_AVATAR_CODES.has(code)) {
      await discardPending(pendingUpload);
      nextPending = null;
    }
    return {
      success: false,
      code,
      error: (result && result.error) || profileErrorText(code),
      retryable: Boolean(result && result.retryable),
      pendingUpload: nextPending
    };
  }

  return {
    save,
    discardPending
  };
}

module.exports = {
  DISCARD_AVATAR_CODES,
  PROFILE_ERROR_MESSAGES,
  avatarExtensionFromPath,
  buildProfileView,
  createProfileEditor,
  formatProfileDays,
  generateUploadId,
  profileErrorText,
  profileInitial
};
