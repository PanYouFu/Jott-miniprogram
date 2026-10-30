/**
 * Jott · 记一下 — 场景空状态页
 *
 * 场景没有进行中的清单时进入这里：
 *   输入一句话 → AI 解析 → 跳 ai-result → 确认后创建这一轮清单。
 *
 * 场景上下文写入 app.globalData.currentScene，供 ai-result 使用。
 */
const app = getApp();

/** 安全解码 URL 参数 */
function decode(value, fallback) {
  if (!value) return fallback;
  try {
    return decodeURIComponent(value);
  } catch (e) {
    return value;
  }
}

Page({
  data: {
    statusBarHeight: 0,
    sceneId: '',
    sceneName: '',
    sceneIcon: '',
    inputText: '',
    parsing: false,
    focused: false,
  },

  onLoad(options) {
    const sysInfo = wx.getSystemInfoSync();

    const sceneId = options.sceneId || 'work';
    const sceneName = decode(options.sceneName, '上班');
    const sceneIcon = decode(options.sceneIcon, '💼');

    // 每次进入空状态 = 新的一轮清单，先生成 listId
    const listId = `l_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    app.globalData.currentScene = {
      sceneId,
      name: sceneName,
      icon: sceneIcon,
      listId,
      flow: 'create',
    };

    this.setData({
      statusBarHeight: sysInfo.statusBarHeight,
      sceneId,
      sceneName,
      sceneIcon,
    });
  },

  onBack() {
    wx.navigateBack();
  },

  onInput(e) {
    this.setData({ inputText: e.detail.value });
  },

  onFocus() {
    this.setData({ focused: true });
  },

  onBlur() {
    this.setData({ focused: false });
  },

  onVoice() {
    wx.showToast({ title: '语音功能即将上线', icon: 'none' });
  },

  onTemplate() {
    wx.showToast({ title: '模板即将上线', icon: 'none' });
  },

  async onSend() {
    const text = this.data.inputText.trim();
    if (!text) {
      wx.showToast({ title: '先写点什么', icon: 'none' });
      return;
    }
    if (this.data.parsing) return;

    this.setData({ parsing: true });
    wx.showLoading({ title: 'AI 正在理解...', mask: true });

    try {
      const res = await wx.cloud.callFunction({
        name: 'parseUserInput',
        data: { text, source: 'text' },
      });
      wx.hideLoading();

      const result = res.result;
      if (!result || !result.success || !result.items || !result.items.length) {
        wx.showToast({
          title: (result && result.error) || '没理解出待办，换个说法试试',
          icon: 'none',
        });
        this.setData({ parsing: false });
        return;
      }

      app.globalData.pendingParse = {
        items: result.items,
        source: 'text',
        rawText: text,
      };

      wx.redirectTo({ url: '/pages/ai-result/index' });
    } catch (e) {
      wx.hideLoading();
      console.error('[Jott] parseUserInput 失败:', e);
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
      this.setData({ parsing: false });
    }
  },
});
