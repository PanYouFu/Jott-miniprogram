/**
 * Jott · 记一下 — 文字输入页
 *
 * 打字/粘贴 → 调 AI 解析 → 跳转 ai-result。
 * 相同文本 5 分钟内走缓存，不重复消耗 API。
 */
const parseCache = new Map();
const CACHE_TTL = 5 * 60 * 1000;

Page({
  data: {
    inputText: '',
    statusBarHeight: 0,
  },

  onLoad() {
    const sysInfo = wx.getSystemInfoSync();
    this.setData({ statusBarHeight: sysInfo.statusBarHeight });
  },

  onInput(e) {
    this.setData({ inputText: e.detail.value });
  },

  /** 粘贴剪贴板内容 */
  async onPaste() {
    try {
      const data = await wx.getClipboardData();
      if (data && data.data) {
        this.setData({ inputText: this.data.inputText + data.data });
      }
    } catch (e) {
      wx.showToast({ title: '粘贴失败', icon: 'none' });
    }
  },

  onClose() {
    wx.navigateBack();
  },

  onSwitchToVoice() {
    wx.showToast({ title: '语音功能即将上线', icon: 'none' });
  },

  /** 调 AI 解析，带缓存 */
  async onParse() {
    const text = this.data.inputText.trim();
    if (!text) {
      wx.showToast({ title: '请输入内容', icon: 'none' });
      return;
    }

    // 缓存命中 → 直接跳转
    const cached = parseCache.get(text);
    if (cached && (Date.now() - cached.time < CACHE_TTL)) {
      this._navigateToResult(cached.items, 'text', text);
      return;
    }

    wx.showLoading({ title: 'AI 正在理解...', mask: true });
    try {
      const res = await wx.cloud.callFunction({
        name: 'parseUserInput',
        data: { text, source: 'text' },
      });
      wx.hideLoading();

      if (res.result && res.result.success) {
        parseCache.set(text, { items: res.result.items, time: Date.now() });
        this._navigateToResult(res.result.items, 'text', text);
      } else {
        wx.showToast({ title: res.result?.error || '解析失败，请重试', icon: 'none' });
      }
    } catch (e) {
      wx.hideLoading();
      console.error('[Jott] parseUserInput 失败:', e);
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    }
  },

  /** 跳转到 ai-result，通过 eventChannel 传数据 */
  _navigateToResult(items, source, rawText) {
    wx.navigateTo({
      url: '/pages/ai-result/index',
      success: (navRes) => {
        navRes.eventChannel.emit('transferData', { items, source, rawText });
      },
    });
  },
});
