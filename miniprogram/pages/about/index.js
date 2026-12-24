const { getAppInfo } = require('../../utils/app-info');
const {getTheme,syncPageTheme}=require('../../utils/theme');

const ABOUT_DESCRIPTION = 'Jott 是一个极简的 AI 场景清单助手，也是随手可用的“记忆外挂”。把想记住的事说出来或写下来，AI 会帮你整理成待办、识别时间和场景，在合适的时候轻轻提醒。我们不把待办做成负担，只希望让“记一下”更简单，让你少记挂、多生活。';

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
  }
});
