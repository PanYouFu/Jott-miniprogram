/**
 * Jott — 「我的」页（F7 1A）
 *
 * 按 Figma 实现整页 UI。资料卡读取真实用户资料；提醒设置、历史记录、
 * 反馈建议和关于 Jott 已有真实逻辑，场景管理接入动态场景。
 */
const {
  TEMPLATE_ID,
  defaultSettings,
  normalizeSettings,
  formatTimesSummary,
  formatProfileDays,
  cacheSettings,
  readCachedSettings,
} = require('../../utils/reminder');
const { ensureUser } = require('../../utils/user-account');
const {
  DISCARD_AVATAR_CODES,
  buildProfileView,
  createProfileEditor,
  profileErrorText,
} = require('../../utils/profile-edit');
const { getAppInfo } = require('../../utils/app-info');

const profileEditor = createProfileEditor();

Page({
  data: {
    statusBarHeight: 0,
    navHeight: 44,
    navRightInset: 0,
    loading: true,
    settings: defaultSettings(),
    timesSummary: '',
    profile: {
      uid: '',
      avatarCloudPath: '',
      name: 'Jott 用户',
      line: '刚刚开始',
      initial: 'J',
      status: 'active',
    },
    sheetVisible: false,
    saving: false,
    showTest: true,
    profileSheetVisible: false,
    profileSaving: false,
    editingUser: null,
    profileError: '',
    profileAvatarResetToken: 0,
    appVersionLabel: 'v1.0.0',
  },

  onLoad() {
    const sys = wx.getSystemInfoSync();
    let navRightInset = 0;
    let navHeight = 44;

    try {
      const menu = wx.getMenuButtonBoundingClientRect();
      navRightInset = Math.max(0, sys.windowWidth - menu.left + 8);
      navHeight = Math.max(44, menu.height + (menu.top - sys.statusBarHeight) * 2);
    } catch (err) {
      // 取不到胶囊时用默认值
    }

    this.setData({
      statusBarHeight: sys.statusBarHeight || 0,
      navRightInset,
      navHeight,
      appVersionLabel: getAppInfo().versionLabel,
    });

    const cached = readCachedSettings();
    if (cached) this._applySettings(cached, false);

    try {
      const account = wx.getAccountInfoSync();
      const env = account && account.miniProgram && account.miniProgram.envVersion;
      this.setData({ showTest: env !== 'release' });
    } catch (err) {
      this.setData({ showTest: true });
    }
  },

  onShow() {
    this.loadSettings();
    this.refreshCurrentUser();
    this.loadProfileStats();
  },

  onUnload() {
    this._unloaded = true;
    this._userLoadToken = (this._userLoadToken || 0) + 1;
    this._profileStatsToken = (this._profileStatsToken || 0) + 1;
    const pending = this._pendingAvatarUpload;
    this._pendingAvatarUpload = null;
    if (pending) profileEditor.discardPending(pending);
  },

  _applySettings(settings, cache = true) {
    const normalized = normalizeSettings(settings);
    if (cache) cacheSettings(normalized);
    this.setData({
      settings: normalized,
      timesSummary: formatTimesSummary(normalized.times),
    });
  },

  loadSettings() {
    wx.cloud.callFunction({
      name: 'remind',
      data: { action: 'getSettings' },
    }).then((res) => {
      const result = res && res.result;
      if (!result || !result.success) {
        if (!this._settingsLoadWarned) {
          this._settingsLoadWarned = true;
          wx.showToast({
            title: (result && result.error) || '设置加载失败',
            icon: 'none',
          });
        }
        return;
      }
      this._applySettings(result);
    }).catch((err) => {
      console.error('[settings] loadSettings 失败', err);
      if (!this._settingsLoadWarned) {
        this._settingsLoadWarned = true;
        wx.showToast({ title: '设置加载失败', icon: 'none' });
      }
    }).then(() => {
      this.setData({ loading: false });
    });
  },

  _applyUser(user, line) {
    const view = buildProfileView(user, line || this.data.profile.line);
    this.setData({ profile: view });
    return view;
  },

  refreshCurrentUser() {
    const app = getApp();
    const cached = app && app.globalData && app.globalData.currentUser;
    if (cached) this._applyUser(cached, this.data.profile.line);

    const token = (this._userLoadToken || 0) + 1;
    this._userLoadToken = token;
    return ensureUser().then((result) => {
      if (this._unloaded || token !== this._userLoadToken) return result;
      if (result && result.success && result.user) {
        app.globalData.currentUser = result.user;
        this._applyUser(result.user, this.data.profile.line);
      } else if (!cached) {
        this._applyUser(null, this.data.profile.line);
      }
      return result;
    });
  },

  loadProfileStats() {
    const token = (this._profileStatsToken || 0) + 1;
    this._profileStatsToken = token;
    return wx.cloud.callFunction({
      name: 'taskCrud',
      data: { action: 'getProfileStats' },
    }).then((res) => {
      if (this._unloaded || token !== this._profileStatsToken) return;
      const result = res && res.result;
      if (!result || !result.success) return;
      const formatted = formatProfileDays(result.totalCount, result.firstCreatedAt);
      const profile = Object.assign({}, this.data.profile, {
        line: formatted.line,
      });
      this.setData({ profile });
    }).catch((err) => {
      console.error('[settings] loadProfileStats 失败', err);
    });
  },

  loadProfile() {
    return this.loadProfileStats();
  },

  onTapProfile() {
    if (this.data.profileSaving) return Promise.resolve(null);
    const app = getApp();
    const cached = app && app.globalData && app.globalData.currentUser;
    if (cached && cached.uid) {
      this._openProfileEditor(cached);
      return Promise.resolve({ success: true, user: cached });
    }

    return ensureUser().then((result) => {
      if (result && result.success && result.user) {
        app.globalData.currentUser = result.user;
        this._applyUser(result.user, this.data.profile.line);
        this._openProfileEditor(result.user);
      } else {
        wx.showToast({
          title: (result && result.error) || profileErrorText('AUTH_UNAVAILABLE'),
          icon: 'none',
        });
      }
      return result;
    });
  },

  _openProfileEditor(user) {
    if (!user || !user.uid) return false;
    if (user.status === 'disabled') {
      wx.showToast({ title: profileErrorText('AUTH_ACCOUNT_DISABLED'), icon: 'none' });
      return false;
    }
    this.setData({
      editingUser: user,
      profileSheetVisible: true,
    });
    return true;
  },

  onProfileSheetClose() {
    if (this.data.profileSaving) return;
    const pending = this._pendingAvatarUpload;
    this._pendingAvatarUpload = null;
    if (pending) profileEditor.discardPending(pending);
    this.setData({
      profileSheetVisible: false,
      editingUser: null,
      profileError: '',
    });
  },

  onProfileErrorClear() {
    if (this.data.profileError) this.setData({ profileError: '' });
  },

  async onProfileSheetSave(e) {
    if (this.data.profileSaving) {
      return { success: false, code: 'PROFILE_SAVING' };
    }
    const app = getApp();
    const currentUser = this.data.editingUser
      || (app && app.globalData && app.globalData.currentUser);
    if (!currentUser || !currentUser.uid) {
      return { success: false, code: 'AUTH_UNAVAILABLE' };
    }

    const detail = e && e.detail ? e.detail : {};
    this.setData({ profileSaving: true, profileError: '' });
    const result = await profileEditor.save({
      currentUser,
      nickname: detail.nickname,
      avatarTempPath: detail.avatarTempPath || '',
      pendingUpload: this._pendingAvatarUpload || null,
    });

    if (this._unloaded) return result;

    if (result.success) {
      this._pendingAvatarUpload = null;
      app.globalData.currentUser = result.user;
      this._applyUser(result.user, this.data.profile.line);
      this.setData({
        profileSaving: false,
        profileSheetVisible: false,
        editingUser: null,
        profileError: '',
      });
      wx.showToast({ title: '资料已保存', icon: 'success' });
    } else {
      this._pendingAvatarUpload = result.pendingUpload || null;
      const patch = {
        profileSaving: false,
        profileError: result.error || profileErrorText(result.code),
      };
      if (DISCARD_AVATAR_CODES.has(result.code)) {
        patch.profileAvatarResetToken = (this.data.profileAvatarResetToken || 0) + 1;
      }
      this.setData(patch);
      wx.showToast({
        title: patch.profileError,
        icon: 'none',
      });
    }
    return result;
  },

  onProfileAvatarError() {
    const profile = Object.assign({}, this.data.profile, {
      avatarCloudPath: '',
    });
    this.setData({ profile });
  },

  onBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: '/pages/home/index' });
    }
  },

  onGear() {
    wx.showToast({ title: '更多设置即将上线', icon: 'none' });
  },

  onComingSoon() {
    wx.showToast({ title: '即将上线', icon: 'none' });
  },
  onOpenScenes() {
    wx.navigateTo({ url: '/pages/scene-manage/index' });
  },

  onOpenReminder() {
    this.setData({ sheetVisible: true });
  },

  onOpenHistory() {
    wx.navigateTo({ url: '/pages/history/index' });
  },

  onOpenFeedback() {
    wx.navigateTo({ url: '/pages/feedback/index' });
  },

  onOpenAbout() {
    wx.navigateTo({ url: '/pages/about/index' });
  },

  onSheetClose() {
    if (this.data.saving) return;
    this.setData({ sheetVisible: false });
  },

  /**
   * 弹窗保存。requestSubscribeMessage 必须在这个 tap 的同步链里先调，
   * 不能先 await 云函数，否则会失去手势上下文。
   */
  onSheetSave(e) {
    const detail = e.detail || {};
    const wantEnabled = detail.enabled === true;
    const times = detail.times || [];
    const wasEnabled = this.data.settings.enabled === true;

    if (wantEnabled) {
      if (typeof wx.requestSubscribeMessage !== 'function') {
        wx.showToast({ title: '当前微信版本不支持订阅消息', icon: 'none' });
        return;
      }

      wx.requestSubscribeMessage({
        tmplIds: [TEMPLATE_ID],
        success: (res) => {
          const accepted = !!(res && res[TEMPLATE_ID] === 'accept');
          this._saveSettings({
            enabled: accepted ? true : wasEnabled,
            times,
            accepted,
            wasEnabled,
            wantEnabled: true,
          });
        },
        fail: (err) => {
          // 技术失败不写 enabled / prompted，弹窗保持打开，让用户重试
          console.error('[settings] requestSubscribeMessage 失败', err);
          this.setData({ saving: false });
          wx.showToast({ title: '订阅授权失败，请重试', icon: 'none' });
        },
      });
      return;
    }

    this._saveSettings({
      enabled: false,
      times,
      accepted: false,
      wasEnabled,
      wantEnabled: false,
    });
  },

  _saveSettings({ enabled, times, accepted, wasEnabled, wantEnabled }) {
    this.setData({ saving: true });

    wx.cloud.callFunction({
      name: 'remind',
      data: {
        action: 'saveSettings',
        enabled,
        times,
        // 只有真正接受授权时才把首次引导标记为已提示；
        // 关闭总开关/拒绝授权都不应该永久压掉首页卡片。
        prompted: accepted === true,
      },
    }).then((res) => {
      const result = res && res.result;
      if (!result || !result.success) {
        wx.showToast({
          title: (result && result.error) || '保存失败，请重试',
          icon: 'none',
        });
        return;
      }

      this._applySettings(result.settings || {
        enabled,
        times,
        prompted_at: accepted === true ? new Date().toISOString() : null,
      });
      this.setData({ sheetVisible: false });

      if (!wantEnabled) {
        wx.showToast({
          title: wasEnabled ? '提醒已关闭' : '设置已保存',
          icon: 'none',
        });
      } else if (accepted) {
        wx.showToast({ title: '已保存', icon: 'success' });
      } else if (wasEnabled && enabled) {
        wx.showToast({ title: '设置已保存，未补充提醒次数', icon: 'none' });
      } else {
        wx.showToast({ title: '未开启提醒，可稍后再试', icon: 'none' });
      }
    }).catch((err) => {
      console.error('[settings] saveSettings 失败', err);
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
    }).then(() => {
      this.setData({ saving: false });
    });
  },

  /**
   * 发送测试提醒。
   *
   * 模板是一次性订阅：每次授权只换一条消息。定时提醒会持续消耗授权额度，
   * 直接发送几乎必然 43101（user refuse）。因此点击后必须先重新要一次订阅授权，
   * 授权成功本身就会补充一条发送资格，再调用云函数发送。
   */
  onSheetTest() {
    if (typeof wx.requestSubscribeMessage !== 'function') {
      wx.showToast({ title: '当前微信版本不支持订阅消息', icon: 'none' });
      return;
    }

    wx.requestSubscribeMessage({
      tmplIds: [TEMPLATE_ID],
      success: (res) => {
        const accepted = !!(res && res[TEMPLATE_ID] === 'accept');
        if (!accepted) {
          wx.showToast({ title: '需要授权订阅消息才能发送测试提醒', icon: 'none' });
          return;
        }
        this._callSendTest();
      },
      fail: () => {
        wx.showToast({ title: '订阅授权失败，请重试', icon: 'none' });
      },
    });
  },

  _testErrorMessage(result) {
    if (!result) return '发送失败';
    const code = result.error_code;
    if (code === 43101) return '订阅次数已用完，请重新授权后再试';
    if (code === 47003) return '提醒模板参数异常，请联系开发者';
    return result.error || result.error_msg || '发送失败';
  },

  _callSendTest() {
    wx.cloud.callFunction({
      name: 'remind',
      data: { action: 'sendTest' },
    }).then((res) => {
      const result = res && res.result;
      if (result && result.success) {
        wx.showToast({ title: '测试提醒已发送', icon: 'success' });
      } else {
        wx.showToast({
          title: this._testErrorMessage(result),
          icon: 'none',
        });
      }
    }).catch(() => {
      wx.showToast({ title: '发送失败', icon: 'none' });
    });
  },
});
