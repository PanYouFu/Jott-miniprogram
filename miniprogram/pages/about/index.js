const { getAppInfo } = require('../../utils/app-info');
const {getTheme,syncPageTheme}=require('../../utils/theme');

const ABOUT_DESCRIPTION = 'Jott 可以记待办、每天重复的日常，以及需要反复核对的清单。\n\n想到一件事，写一句或按住说一声都行。整理好的内容保存前都可以修改。\n\n待办写明了时间，就会按原时间显示，符合条件的也可以添加到手机日历。时间说得比较模糊时，会保留原话，不会自动补成具体钟点。\n\n每天要做的事可以设为日常。经常要带、要准备的东西可以存成清单，每次打开后逐项勾选；完成后会留下本次记录，下次重新开始。';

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
