/**
 * profile-edit — 前端编排、弹窗组件与“我的”页集成自测
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const {
  avatarExtensionFromPath,
  createProfileEditor,
  profileInitial,
  buildProfileView,
  profileErrorText
} = require(path.join(ROOT, 'miniprogram/utils/profile-edit'));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const USER = {
  uid: `u${'a'.repeat(31)}`,
  nickname: 'Jott 用户',
  avatarCloudPath: null,
  status: 'active',
  profileCompletedAt: null,
  createdAt: '2026-12-14T00:00:00.000Z',
  updatedAt: '2026-12-14T00:00:00.000Z'
};

async function testProfileEditor() {
  let calls = [];
  let uploads = [];
  let deletes = [];
  let response = {
    result: {
      success: true,
      user: Object.assign({}, USER, { nickname: '新昵称' })
    }
  };
  const editor = createProfileEditor({
    callFunction: async (options) => {
      calls.push(options);
      return response;
    },
    uploadFile: async (options) => {
      uploads.push(options);
      return { fileID: `cloud://cloud-env.bucket/${options.cloudPath}` };
    },
    deleteFile: async ({ fileList }) => {
      deletes.push(...fileList);
      return { fileList: [] };
    },
    generateUploadId: () => '3'.repeat(32)
  });

  const unchanged = await editor.save({
    currentUser: USER,
    nickname: '  Jott 用户  ',
    avatarTempPath: '',
    pendingUpload: null
  });
  assert.strictEqual(unchanged.success, true);
  assert.strictEqual(unchanged.unchanged, true);
  assert.strictEqual(calls.length, 0);

  const invalid = await editor.save({
    currentUser: USER,
    nickname: '   ',
    avatarTempPath: '/tmp/a.png',
    pendingUpload: null
  });
  assert.strictEqual(invalid.success, false);
  assert.strictEqual(invalid.code, 'NICKNAME_INVALID');
  assert.strictEqual(invalid.local, true);
  assert.strictEqual(uploads.length, 0);

  const nicknameOnly = await editor.save({
    currentUser: USER,
    nickname: '  新昵称  ',
    avatarTempPath: '',
    pendingUpload: null
  });
  assert.strictEqual(nicknameOnly.success, true);
  assert.deepStrictEqual(calls[0], {
    name: 'userAccount',
    data: { action: 'updateProfile', nickname: '新昵称' }
  });
  assert.strictEqual('uid' in calls[0].data, false);

  calls = [];
  uploads = [];
  const uploadedId = `cloud://cloud-env.bucket/avatars/${USER.uid}/${'3'.repeat(32)}.png`;
  response = {
    result: {
      success: true,
      user: Object.assign({}, USER, {
        nickname: '新昵称',
        avatarCloudPath: uploadedId
      })
    }
  };
  const withAvatar = await editor.save({
    currentUser: USER,
    nickname: '新昵称',
    avatarTempPath: '/tmp/avatar.png',
    pendingUpload: null
  });
  assert.strictEqual(withAvatar.success, true);
  assert.strictEqual(uploads.length, 1);
  assert.strictEqual(
    uploads[0].cloudPath,
    `avatars/${USER.uid}/${'3'.repeat(32)}.png`
  );
  assert.strictEqual(withAvatar.pendingUpload, null);
  assert.deepStrictEqual(calls[0].data, {
    action: 'updateProfile',
    nickname: '新昵称',
    avatarFileId: uploadedId
  });

  calls = [];
  uploads = [];
  response = {
    result: {
      success: false,
      code: 'PROFILE_UPDATE_FAILED',
      error: '资料保存失败，请稍后重试',
      retryable: true
    }
  };
  const failed = await editor.save({
    currentUser: USER,
    nickname: '新昵称',
    avatarTempPath: '/tmp/avatar.png',
    pendingUpload: null
  });
  assert.strictEqual(failed.success, false);
  assert.strictEqual(failed.pendingUpload.avatarFileId, uploadedId);
  assert.strictEqual(uploads.length, 1);

  response = {
    result: {
      success: true,
      user: Object.assign({}, USER, {
        nickname: '新昵称',
        avatarCloudPath: uploadedId
      })
    }
  };
  const retried = await editor.save({
    currentUser: USER,
    nickname: '新昵称',
    avatarTempPath: '/tmp/avatar.png',
    pendingUpload: failed.pendingUpload
  });
  assert.strictEqual(retried.success, true);
  assert.strictEqual(uploads.length, 1, '重试复用同一已上传文件，不重复上传');
  assert.strictEqual(calls[1].data.avatarFileId, uploadedId);

  const uploadFailureEditor = createProfileEditor({
    callFunction: async () => {
      throw new Error('should not call function');
    },
    uploadFile: async () => {
      throw new Error('upload failed');
    },
    deleteFile: async () => ({ fileList: [] }),
    generateUploadId: () => '4'.repeat(32)
  });
  const uploadFailed = await uploadFailureEditor.save({
    currentUser: USER,
    nickname: '新昵称',
    avatarTempPath: '/tmp/avatar.png',
    pendingUpload: null
  });
  assert.strictEqual(uploadFailed.code, 'AVATAR_UPLOAD_FAILED');
  assert.strictEqual(uploadFailed.retryable, true);
  assert.strictEqual(uploadFailed.pendingUpload, null);

  calls = [];
  uploads = [];
  deletes = [];
  response = {
    result: {
      success: false,
      code: 'AVATAR_UPLOAD_INVALID',
      error: '头像上传信息无效，请重新选择头像',
      retryable: false
    }
  };
  const invalidAvatar = await editor.save({
    currentUser: USER,
    nickname: 'Jott 用户',
    avatarTempPath: '/tmp/bad.gif',
    pendingUpload: null
  });
  assert.strictEqual(invalidAvatar.success, false);
  assert.strictEqual(invalidAvatar.code, 'AVATAR_UPLOAD_INVALID');
  assert.strictEqual(invalidAvatar.pendingUpload, null);
  assert.deepStrictEqual(deletes, [
    `cloud://cloud-env.bucket/avatars/${USER.uid}/${'3'.repeat(32)}.jpg`
  ]);

  const pending = {
    uid: USER.uid,
    uploadId: '5'.repeat(32),
    avatarFileId: `cloud://cloud-env.bucket/avatars/${USER.uid}/${'5'.repeat(32)}.jpg`,
    tempFilePath: '/tmp/c.jpg'
  };
  await editor.discardPending(pending);
  assert.strictEqual(deletes.length, 2);
  assert.strictEqual(deletes[1], pending.avatarFileId);
}

function testProfileHelpers() {
  assert.strictEqual(profileInitial('小明'), '小');
  assert.strictEqual(profileInitial(''), 'J');
  assert.strictEqual(avatarExtensionFromPath('/tmp/a.JPEG?x=1'), 'jpg');
  assert.strictEqual(avatarExtensionFromPath('/tmp/a.png'), 'png');
  assert.strictEqual(avatarExtensionFromPath('/tmp/a.webp'), 'webp');
  assert.strictEqual(avatarExtensionFromPath('/tmp/unknown'), 'jpg');
  assert.strictEqual(profileErrorText('NICKNAME_INVALID').includes('昵称'), true);
  assert.strictEqual(profileErrorText('AVATAR_UPLOAD_FAILED').includes('上传'), true);
  assert.strictEqual(profileErrorText('UNKNOWN'), '资料保存失败，请稍后重试');
  assert.deepStrictEqual(
    buildProfileView(
      Object.assign({}, USER, { nickname: '小明', avatarCloudPath: 'cloud://a' }),
      '已记录 2 件事'
    ),
    {
      uid: USER.uid,
      avatarCloudPath: 'cloud://a',
      name: '小明',
      line: '已记录 2 件事',
      initial: '小',
      status: 'active'
    }
  );
}

function mountComponent(definition, properties) {
  const instance = Object.create(definition);
  Object.assign(instance, definition.methods || {});
  instance.properties = Object.assign({}, properties);
  instance.data = clone(definition.data || {});
  instance.events = [];
  instance.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  instance.triggerEvent = function (name, detail) {
    this.events.push({ name, detail });
  };
  return instance;
}

function testProfileSheetComponent() {
  let definition;
  global.Component = (options) => {
    definition = options;
  };
  global.wx = {
    showToast: () => {}
  };
  const componentPath = path.join(
    ROOT,
    'miniprogram/components/profile-edit-sheet/index.js'
  );
  delete require.cache[require.resolve(componentPath)];
  require(componentPath);
  assert.ok(definition);

  const instance = mountComponent(definition, {
    visible: true,
    user: USER,
    saving: false
  });
  definition.observers['visible, user'].call(instance, true, USER);
  assert.strictEqual(instance.data.draftNickname, 'Jott 用户');
  assert.strictEqual(instance.data.hasChanges, false);
  assert.strictEqual(instance.data.editingDisabled, false);

  instance.onNicknameInput({ detail: { value: '  新名字  ' } });
  assert.strictEqual(instance.data.draftNickname, '  新名字  ');
  assert.strictEqual(instance.data.hasChanges, true);
  instance.onChooseAvatar({ detail: { avatarUrl: '/tmp/avatar.png' } });
  assert.strictEqual(instance.data.avatarTempPath, '/tmp/avatar.png');
  assert.strictEqual(instance.data.avatarPreview, '/tmp/avatar.png');
  instance.onSave();
  const saveEvent = instance.events.find((event) => event.name === 'save');
  assert.deepStrictEqual(saveEvent.detail, {
    nickname: '  新名字  ',
    avatarTempPath: '/tmp/avatar.png'
  });

  instance.events = [];
  instance.onNicknameInput({ detail: { value: '   ' } });
  instance.onChooseAvatar({ detail: { avatarUrl: '' } });
  instance.setData({ avatarTempPath: '', avatarPreview: '' });
  instance.onSave();
  assert.strictEqual(instance.events.some((event) => event.name === 'save'), false);
  assert.ok(instance.data.errorText);

  const saving = mountComponent(definition, {
    visible: true,
    user: USER,
    saving: true
  });
  definition.observers['visible, user'].call(saving, true, USER);
  saving.onChooseAvatar({ detail: { avatarUrl: '/tmp/no.png' } });
  saving.onClose();
  assert.strictEqual(saving.events.length, 0);

  const pendingUser = Object.assign({}, USER, { status: 'pending_deletion' });
  const disabled = mountComponent(definition, {
    visible: true,
    user: pendingUser,
    saving: false
  });
  definition.observers['visible, user'].call(disabled, true, pendingUser);
  assert.strictEqual(disabled.data.editingDisabled, true);
  disabled.onSave();
  assert.strictEqual(disabled.events.length, 0);

  instance.setData({
    draftNickname: '保留草稿',
    avatarPreview: '/tmp/bad.gif',
    avatarTempPath: '/tmp/bad.gif',
    hasChanges: true
  });
  definition.observers.avatarResetToken.call(instance, 1);
  assert.strictEqual(instance.data.avatarTempPath, '');
  assert.strictEqual(instance.data.avatarPreview, '');
  assert.strictEqual(instance.data.draftNickname, '保留草稿');
  assert.strictEqual(instance.data.hasChanges, true);
  definition.observers.errorMessage.call(instance, '头像上传信息无效');
  assert.strictEqual(instance.data.errorText, '头像上传信息无效');

  const wxml = fs.readFileSync(
    path.join(ROOT, 'miniprogram/components/profile-edit-sheet/index.wxml'),
    'utf8'
  );
  assert.strictEqual(wxml.includes('open-type="chooseAvatar"'), true);
  assert.strictEqual(wxml.includes('type="nickname"'), true);
  const helperSource = fs.readFileSync(
    path.join(ROOT, 'miniprogram/utils/profile-edit.js'),
    'utf8'
  );
  assert.strictEqual(helperSource.includes('avatar-staging'), false);
  assert.strictEqual(helperSource.includes('NICKNAME_CHECK_UNAVAILABLE'), false);
}

async function testSettingsPageIntegration() {
  let app = { globalData: { currentUser: null } };
  let currentUser = USER;
  const toasts = [];
  let uploadCalls = 0;
  let deleteCalls = 0;
  let updateResponse = null;

  global.getApp = () => app;
  global.Page = (options) => {
    global.__profileSettingsPage = options;
  };
  global.wx = {
    getStorageSync: () => '',
    setStorageSync: () => {},
    setBackgroundColor: () => {},
    showToast: (options) => toasts.push(options.title),
    getSystemInfoSync: () => ({ statusBarHeight: 20, windowWidth: 375 }),
    getMenuButtonBoundingClientRect: () => ({ left: 280, height: 32, top: 24 }),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    cloud: {
      callFunction: async ({ name, data }) => {
        if (name === 'userAccount' && data.action === 'ensureUser') {
          return { result: { success: true, user: currentUser } };
        }
        if (name === 'userAccount' && data.action === 'updateProfile') {
          return updateResponse || {
            result: {
              success: true,
              user: Object.assign({}, currentUser, {
                nickname: data.nickname || currentUser.nickname,
                avatarCloudPath: data.avatarFileId || currentUser.avatarCloudPath,
                theme: data.theme || currentUser.theme || 'warm'
              })
            }
          };
        }
        if (name === 'taskCrud' && data.action === 'getProfileStats') {
          return { result: { success: true, totalCount: 2, firstCreatedAt: null } };
        }
        if (name === 'remind' && data.action === 'getSettings') {
          return { result: { success: true, enabled: false, times: [] } };
        }
        return { result: { success: false } };
      },
      uploadFile: async ({ cloudPath }) => {
        uploadCalls += 1;
        return { fileID: `cloud://cloud-env.bucket/${cloudPath}` };
      },
      deleteFile: async () => {
        deleteCalls += 1;
        return { fileList: [] };
      }
    }
  };

  const pagePath = path.join(ROOT, 'miniprogram/pages/settings/index.js');
  delete require.cache[require.resolve(pagePath)];
  require(pagePath);
  const definition = global.__profileSettingsPage;
  assert.strictEqual(typeof definition.onLogout, 'undefined');

  function makePage() {
    const page = Object.create(definition);
    page.data = clone(definition.data);
    page.setData = function (patch) {
      for (const [key, value] of Object.entries(patch)) {
        if (key.includes('.')) {
          const [root, child] = key.split('.');
          this.data[root] = Object.assign({}, this.data[root], { [child]: value });
        } else {
          this.data[key] = value;
        }
      }
    };
    return page;
  }

  const page = makePage();
  const refreshed = await page.refreshCurrentUser();
  assert.strictEqual(refreshed.success, true);
  assert.strictEqual(page.data.profile.uid, USER.uid);
  assert.strictEqual(page.data.profile.name, 'Jott 用户');
  assert.strictEqual(app.globalData.currentUser.uid, USER.uid);

  await page.onTapProfile();
  assert.strictEqual(page.data.profileSheetVisible, true);
  assert.strictEqual(page.data.editingUser.uid, USER.uid);

  page.data.editingUser = USER;
  page._pendingAvatarUpload = null;
  const saved = await page.onProfileSheetSave({
    detail: { nickname: '真实昵称', avatarTempPath: '' }
  });
  assert.strictEqual(saved.success, true);
  assert.strictEqual(app.globalData.currentUser.nickname, '真实昵称');
  assert.strictEqual(page.data.profile.name, '真实昵称');
  assert.strictEqual(page.data.profileSheetVisible, false);
  assert.strictEqual(page.data.profileSaving, false);

  page.data.profileSheetVisible = true;
  page.data.editingUser = app.globalData.currentUser;
  updateResponse = {
    result: {
      success: false,
      code: 'PROFILE_UPDATE_FAILED',
      error: '资料保存失败，请稍后重试',
      retryable: true
    }
  };
  const failed = await page.onProfileSheetSave({
    detail: { nickname: '不会写入', avatarTempPath: '/tmp/a.png' }
  });
  assert.strictEqual(failed.success, false);
  assert.strictEqual(page.data.profileSheetVisible, true);
  assert.strictEqual(app.globalData.currentUser.nickname, '真实昵称');
  assert.ok(page._pendingAvatarUpload.avatarFileId);
  assert.strictEqual(uploadCalls, 1);

  page.onProfileSheetClose();
  assert.strictEqual(page.data.profileSheetVisible, false);
  assert.strictEqual(page._pendingAvatarUpload, null);
  assert.strictEqual(deleteCalls, 1);

  updateResponse = null;
  const switched = await page.onSwitchTheme();
  assert.strictEqual(switched.success, true);
  assert.strictEqual(page.data.theme, 'morning');
  assert.strictEqual(page.data.themeLabel, '晨光');
  assert.strictEqual(page.data.themeSaving, false);
  assert.strictEqual(app.globalData.currentUser.theme, 'morning');
  assert.strictEqual(toasts.at(-1), '已切换为晨光');

  updateResponse = {
    result: {
      success: false,
      code: 'PROFILE_UPDATE_FAILED',
      error: '资料保存失败，请稍后重试',
      retryable: true
    }
  };
  const failedSwitch = await page.onSwitchTheme();
  assert.strictEqual(failedSwitch.success, false);
  assert.strictEqual(page.data.theme, 'morning');
  assert.strictEqual(page.data.themeLabel, '晨光');
  assert.strictEqual(page.data.themeSaving, false);
  assert.strictEqual(toasts.at(-1), '切换失败，请重试');

  const wxml = fs.readFileSync(
    path.join(ROOT, 'miniprogram/pages/settings/index.wxml'),
    'utf8'
  );
  assert.strictEqual(wxml.includes('退出登录'), false);
  assert.strictEqual(wxml.includes('profile-edit-sheet'), true);
}

async function main() {
  await testProfileEditor();
  testProfileHelpers();
  testProfileSheetComponent();
  await testSettingsPageIntegration();
  console.log(
    'User profile UI checks passed: 直传目录、pending 重试、弹窗草稿、资料卡刷新、失败保留与退出入口移除'
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
