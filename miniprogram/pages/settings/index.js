/**
 * Jott — 「我的」页（F7 1A）
 *
 * 按 Figma 实现整页 UI。资料卡读取真实用户资料；提醒设置、历史记录、
 * 反馈建议和关于 Jott 已有真实逻辑，场景管理接入动态场景。
 */
const { createDailyReviewClient, describeReview } = require('../../utils/daily-review');
const { ensureUser } = require('../../utils/user-account');
const {
  DISCARD_AVATAR_CODES,
  buildProfileView,
  createProfileEditor,
  formatProfileDays,
  profileErrorText,
} = require('../../utils/profile-edit');
const { getAppInfo } = require('../../utils/app-info');
const {
  applyTheme,
  getTheme,
  getThemeLabel,
  syncPageTheme,
  toggleTheme,
} = require('../../utils/theme');

const profileEditor = createProfileEditor();

Page({
  data: {
    theme: getTheme(),
    themeLabel: getThemeLabel(),
    themeSaving: false,
    statusBarHeight: 0,
    navHeight: 44,
    navRightInset: 0,
    loading: true,
    reviewSummary: '读取中…',
    reviewState: '',
    reviewSheetVisible: false,
    profile: {
      uid: '',
      avatarCloudPath: '',
      name: 'Jott 用户',
      line: '刚刚开始',
      initial: 'J',
      status: 'active',
    },
    profileSheetVisible: false,
    profileSaving: false,
    editingUser: null,
    profileError: '',
    profileAvatarResetToken: 0,
    appVersionLabel: 'v1.0.0',
  },

  onLoad() {
    syncPageTheme(this);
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
      theme: getTheme(),
      themeLabel: getThemeLabel(),
    });

    this._reviewClient = createDailyReviewClient();
    this.setData({ loading: false });
  },

  onShow() {
    syncPageTheme(this);
    this.setData({ themeLabel: getThemeLabel() });
    this.loadDailyReview();
    this.refreshCurrentUser();
    this.loadProfileStats();
  },

  onUnload() {
    this._unloaded = true;
    this._reviewToken = (this._reviewToken || 0) + 1;
    this._userLoadToken = (this._userLoadToken || 0) + 1;
    this._profileStatsToken = (this._profileStatsToken || 0) + 1;
    const pending = this._pendingAvatarUpload;
    this._pendingAvatarUpload = null;
    if (pending) profileEditor.discardPending(pending);
  },

  _applyReview(payload) {
    const info = describeReview(payload, Date.now());
    if (!info) return;
    this.setData({ reviewSummary: info.summary, reviewState: info.state });
  },

  loadDailyReview() {
    if (!this._reviewClient) this._reviewClient = createDailyReviewClient();
    const token = (this._reviewToken || 0) + 1;
    this._reviewToken = token;
    return this._reviewClient.getSettings().then((payload) => {
      if (this._unloaded || token !== this._reviewToken) return;
      this._applyReview(payload);
    }).catch(() => {
      if (this._unloaded || token !== this._reviewToken) return;
      this.setData({ reviewSummary: '暂不可用', reviewState: '' });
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
        const theme = applyTheme(result.user.theme);
        app.globalData.theme = theme;
        this.setData({ theme, themeLabel: getThemeLabel(theme) });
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

  onOpenScenes() {
    wx.navigateTo({ url: '/pages/scene-manage/index' });
  },

  onOpenDailyReview() {
    this.setData({ reviewSheetVisible: true });
  },

  onReviewSheetClose() {
    this.setData({ reviewSheetVisible: false });
  },

  onReviewChanged(e) {
    const payload = e && e.detail && e.detail.payload;
    if (payload) this._applyReview(payload);
  },

  onOpenHistory() {
    wx.navigateTo({ url: '/pages/history/index' });
  },

  onOpenFeedback() {
    wx.navigateTo({ url: '/pages/feedback/index' });
  },

  onOpenPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/index' });
  },

  onOpenAbout() {
    wx.navigateTo({ url: '/pages/about/index' });
  },

  async onSwitchTheme() {
    if (this.data.themeSaving) return null;
    const pending = toggleTheme();
    this.setData({
      theme: getTheme(),
      themeLabel: getThemeLabel(),
      themeSaving: true,
    });
    const result = await pending;
    const theme = getTheme();
    if (!this._unloaded) {
      this.setData({
        theme,
        themeLabel: getThemeLabel(theme),
        themeSaving: false,
      });
    }
    const app = getApp();
    if (result && result.success && app && app.globalData && app.globalData.currentUser && result.user) {
      app.globalData.currentUser = result.user;
      app.globalData.theme = theme;
    }
    wx.showToast({
      title: result && result.success
        ? `已切换为${getThemeLabel(theme)}`
        : '切换失败，请重试',
      icon: 'none',
    });
    return result;
  },

});
