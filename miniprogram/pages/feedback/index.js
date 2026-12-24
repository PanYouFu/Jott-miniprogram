const { getAppInfo } = require('../../utils/app-info');
const {
  createFeedbackId,
  createFeedbackSender
} = require('../../utils/feedback');
const {
  MAX_FEEDBACK_LENGTH,
  countFeedbackChars,
  limitFeedbackInput
} = require('../../utils/user-feedback-rules');

const sender = createFeedbackSender();
const {getTheme,syncPageTheme}=require('../../utils/theme');

Page({
  data: {
    theme:getTheme(),
    statusBarHeight: 0,
    content: '',
    charCount: 0,
    maxLength: MAX_FEEDBACK_LENGTH,
    canSubmit: false,
    submitting: false,
    errorMessage: ''
  },

  onLoad() {
    syncPageTheme(this);
    const sys = wx.getSystemInfoSync();
    this._unloaded = false;
    this._feedbackId = createFeedbackId();
    this._appInfo = getAppInfo();
    this._successTimer = null;
    this.setData({ statusBarHeight: sys.statusBarHeight || 0 });
  },

  onUnload() {
    this._unloaded = true;
    clearTimeout(this._successTimer);
  },

  onInput(e) {
    const content = limitFeedbackInput(e.detail.value);
    this.setData({
      content,
      charCount: countFeedbackChars(content),
      canSubmit: Boolean(content.trim()),
      errorMessage: ''
    });
  },

  onBack() {
    if (this.data.submitting) return;
    this._goBack();
  },

  _goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: '/pages/settings/index' });
    }
  },

  async onSubmit() {
    if (this.data.submitting || !this.data.canSubmit) return;
    this.setData({ submitting: true, errorMessage: '' });

    const result = await sender.submit({
      content: this.data.content,
      feedbackId: this._feedbackId,
      appInfo: this._appInfo
    });
    if (this._unloaded) return;

    if (result.success) {
      wx.showToast({ title: '反馈已收到，感谢你', icon: 'success' });
      this._successTimer = setTimeout(() => {
        if (!this._unloaded) this._goBack();
      }, 700);
      return;
    }

    const message = result.error || '反馈提交失败，请稍后重试';
    this.setData({ submitting: false, errorMessage: message });
    wx.showToast({ title: message, icon: 'none' });
  }
});
