'use strict';

const { applyTheme, getTheme, syncPageTheme } = require('../../utils/theme');

Page({
  data: {
    theme: getTheme(),
    statusBarHeight: 0,
    saving: false,
    updatedAt: '2026年12月24日'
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
      content: '注销后，当前账号的资料、事项、场景、日常、头像、回看设置、反馈和相关记录会立即删除，且无法恢复。',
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
            content: '当前账号及关联数据已删除。再次使用 Jott 时，会建立一个全新的空账号。',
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
