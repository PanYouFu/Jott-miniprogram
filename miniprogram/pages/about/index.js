const { getAppInfo } = require('../../utils/app-info');
const {getTheme,syncPageTheme}=require('../../utils/theme');

const ABOUT_DESCRIPTION = '有时候，我们担心的不是事情本身，而是转身就忘了。\n\nJott 是一个很轻的随手记工具。想到什么，就写一句，或者按住说一声。Jott会帮你理顺时间和场景，在需要的时候轻轻提醒；不要求你分类、排优先级，也不会把记录变成做不完的清单。\n\n先记下，剩下的以后再说。';

Page({
  data: {
    theme:getTheme(),
    statusBarHeight: 0,
    versionLabel: 'v1.0.0',
    description: ABOUT_DESCRIPTION
  },

  onLoad() {
    syncPageTheme(this);
    const sys = wx.getSystemInfoSync();
    const info = getAppInfo();
    this.setData({
      statusBarHeight: sys.statusBarHeight || 0,
      versionLabel: info.versionLabel
    });
  },

  onBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: '/pages/settings/index' });
    }
  },

  onOpenPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/index' });
  }
});
