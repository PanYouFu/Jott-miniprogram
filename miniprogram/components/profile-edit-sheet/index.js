'use strict';

const {
  DEFAULT_NICKNAME,
  normalizeNickname,
  validateNickname
} = require('../../utils/user-profile-rules');
const {
  profileErrorText,
  profileInitial
} = require('../../utils/profile-edit');

Component({
  options: {
    styleIsolation: 'apply-shared'
  },

  properties: {
    visible: { type: Boolean, value: false },
    user: { type: Object, value: {} },
    saving: { type: Boolean, value: false },
    errorMessage: { type: String, value: '' },
    avatarResetToken: { type: Number, value: 0 }
  },

  data: {
    draftNickname: DEFAULT_NICKNAME,
    savedNickname: DEFAULT_NICKNAME,
    avatarPreview: '',
    avatarTempPath: '',
    usingTempAvatar: false,
    initial: 'J',
    hasChanges: false,
    editingDisabled: false,
    errorText: ''
  },

  observers: {
    'visible, user'(visible, user) {
      if (!visible) return;
      this._initDraft(user);
    },
    errorMessage(value) {
      this.setData({ errorText: value || '' });
    },
    avatarResetToken(value) {
      if (value === this._lastResetToken) return;
      this._lastResetToken = value;
      this.setData({
        avatarPreview: this._savedAvatarPreview || '',
        avatarTempPath: '',
        usingTempAvatar: false,
        hasChanges: this._computeHasChanges(this.data.draftNickname, '')
      });
    }
  },

  methods: {
    _initDraft(user) {
      const source = user && typeof user === 'object' ? user : {};
      const nickname = normalizeNickname(source.nickname) || DEFAULT_NICKNAME;
      const status = source.status || 'active';
      const avatarPreview = source.avatarCloudPath || '';
      this._savedAvatarPreview = avatarPreview;
      this._lastResetToken = this.properties.avatarResetToken || 0;
      this.setData({
        draftNickname: nickname,
        savedNickname: nickname,
        avatarPreview,
        avatarTempPath: '',
        usingTempAvatar: false,
        initial: profileInitial(nickname),
        hasChanges: false,
        editingDisabled: status !== 'active',
        errorText: this.properties.errorMessage || ''
      });
    },

    _computeHasChanges(draftNickname, avatarTempPath) {
      const normalized = normalizeNickname(draftNickname);
      return Boolean(
        avatarTempPath
        || (normalized !== null && normalized !== this.data.savedNickname)
      );
    },

    _showError(code) {
      const errorText = profileErrorText(code);
      this.setData({ errorText });
      if (typeof wx !== 'undefined' && typeof wx.showToast === 'function') {
        wx.showToast({ title: errorText, icon: 'none' });
      }
    },

    onStop() {},

    onBackdrop() {
      this.onClose();
    },

    onClose() {
      if (this.properties.saving) return;
      this.triggerEvent('close', {});
    },

    onChooseAvatar(e) {
      if (this.properties.saving || this.data.editingDisabled) return;
      const avatarUrl = e && e.detail && e.detail.avatarUrl;
      if (!avatarUrl) return;
      this.setData({
        avatarPreview: avatarUrl,
        avatarTempPath: avatarUrl,
        usingTempAvatar: true,
        hasChanges: true,
        errorText: ''
      });
      this.triggerEvent('clearerror', {});
    },

    onAvatarError() {
      if (this.data.usingTempAvatar) {
        this.setData({
          avatarPreview: '',
          avatarTempPath: '',
          usingTempAvatar: false,
          hasChanges: this._computeHasChanges(this.data.draftNickname, ''),
          errorText: '图片加载失败，请重新选择头像'
        });
        return;
      }
      this.setData({ avatarPreview: '' });
    },

    onNicknameInput(e) {
      if (this.properties.saving || this.data.editingDisabled) return;
      const value = e && e.detail && typeof e.detail.value === 'string'
        ? e.detail.value
        : '';
      this.setData({
        draftNickname: value,
        hasChanges: this._computeHasChanges(value, this.data.avatarTempPath),
        errorText: ''
      });
      this.triggerEvent('clearerror', {});
    },

    onSave() {
      if (this.properties.saving || this.data.editingDisabled) return;
      const validation = validateNickname(this.data.draftNickname);
      if (!validation.ok) {
        this._showError(validation.code);
        this.triggerEvent('invalid', { code: validation.code });
        return;
      }

      if (validation.value === this.data.savedNickname && !this.data.avatarTempPath) {
        this.triggerEvent('close', {});
        return;
      }

      this.setData({ errorText: '' });
      this.triggerEvent('save', {
        nickname: this.data.draftNickname,
        avatarTempPath: this.data.avatarTempPath
      });
    }
  }
});
