/**
 * Jott · 记一下 — 小程序入口
 *
 * 页面：首页（记一下与清单）、清单核对、全部、历史、我的（资料、每日回看）、反馈、关于等。
 * 记录层与事项详情/编辑层为页面内底部浮层组件。
 * 云函数：taskCrud（事项、日常、历史、清单）、remind（每日回看）、parseUserInput、userAccount。
 */
const { ensureUser } = require('./utils/user-account');
const { applyTheme, getTheme } = require('./utils/theme');
const { refreshRecordPermission } = require('./utils/voice');
const { CLOUD_ENV_ID } = require('./config');

App({
  onLaunch({ scene } = {}) {
    // 朋友圈单页预览只展示产品介绍，不需要用户会话。
    this.isTimelinePreview = scene === 1154;
    if (this.isTimelinePreview) return;

    if (!wx.cloud) {
      console.error('[Jott] 请使用 2.2.3 或以上的基础库以使用云能力');
      return;
    }

    wx.cloud.init({
      env: CLOUD_ENV_ID,
      traceUser: true
    });

    this.globalData = {
      currentUser: null,
      theme: getTheme()
    };
    applyTheme(getTheme(), { persist: false });

    // 预热用户资料，不阻塞首页；业务读写仍由云函数独立鉴权。
    this.userReady = ensureUser().then((result) => {
      if (result.success) {
        this.globalData.currentUser = result.user;
        this.globalData.theme = applyTheme(result.user.theme);
      }
      return result;
    });
  },

  onShow() {
    if (this.isTimelinePreview) return;
    refreshRecordPermission();
    if (!this._hasShown) {
      this._hasShown = true;
      return;
    }
    if (!this.globalData || !wx.cloud) return;
    // 从后台回来时轻量校准账号主题，不阻塞当前页面。
    ensureUser().then((result) => {
      if (!result || !result.success || !result.user) return;
      this.globalData.currentUser = result.user;
      this.globalData.theme = applyTheme(result.user.theme);
    });
  }
});
