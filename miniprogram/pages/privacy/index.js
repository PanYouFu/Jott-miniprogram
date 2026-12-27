'use strict';

const { applyTheme, getTheme, syncPageTheme } = require('../../utils/theme');

Page({
  data: {
    theme: getTheme(),
    statusBarHeight: 0,
    saving: false,
    updatedAt: '2026年12月27日'
  },

  onLoad() {
    syncPageTheme(this);
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({ statusBarHeight: info.statusBarHeight || 0 });
  },

  onBack() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.reLaunch({ url: '/pages/settings/index' });
  },

  onOpenFeedback() {
    wx.navigateTo({ url: '/pages/feedback/index' });
  },

  onRequestDeletion() {
    if (this.data.saving) return;
    wx.showModal({
      title: '确认注销账号',
      content: '注销会立即删除当前账号的资料、头像、事项、日常、清单与核对记录、每日回看设置、反馈及相关记录，且无法恢复。仅保留不含账号标识和正文的匿名汇总计数。',
      confirmText: '确认注销',
      confirmColor: '#ba1a1a',
      success: async result => {
        if (!result.confirm) return;
        this.setData({ saving: true });
        try {
          const response = await wx.cloud.callFunction({
            name: 'userAccount',
            data: { action: 'deleteAccount' }
          });
          const payload = response && response.result;
          if (!payload || !payload.success) {
            wx.showToast({ title: payload && payload.error || '暂时没能注销，请稍后重试', icon: 'none' });
            return;
          }
          const app = getApp();
          if (app && app.globalData) app.globalData.currentUser = null;
          if (app) app.userReady = null;
          applyTheme('warm');
          wx.showModal({
            title: '账号已注销',
            content: '当前账号及个人数据已删除。再次使用 Jott 时，会建立一个全新的空账号。',
            showCancel: false,
            confirmText: '知道了',
            success: () => wx.reLaunch({ url: '/pages/home/index' })
          });
        } catch (error) {
          wx.showToast({ title: '暂时没能注销，请稍后重试', icon: 'none' });
        } finally {
          this.setData({ saving: false });
        }
      }
    });
  }
});
