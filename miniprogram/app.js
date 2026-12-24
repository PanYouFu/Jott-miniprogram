/**
 * Jott · 记一下 — 小程序入口
 *
 * 页面：首页（现在与动态场景）、全部、历史、场景管理、我的（资料、每日回看）、反馈、关于。
 * 记录层与事项详情/编辑层为页面内底部浮层组件。
 * 云函数：taskCrud（事项、场景、日常、历史）、remind（每日回看）、parseUserInput、userAccount。
 */
const { ensureUser } = require('./utils/user-account');
const { applyTheme, getTheme } = require('./utils/theme');
const { CLOUD_ENV_ID } = require('./config');

App({
  onLaunch() {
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
