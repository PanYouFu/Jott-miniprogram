/**
 * Jott · 记一下 — 场景空状态页
 *
 * 场景没有进行中的清单时进入这里：
 *   输入一句话 → AI 解析 → 跳 ai-result → 确认后创建这一轮清单。
 *
 * 场景上下文写入 app.globalData.currentScene，供 ai-result 使用。
 */
const app = getApp();
const {
  MAX_INPUT_CHARS,
  countUnicodeChars,
  limitInputText,
  parseText,
} = require('../../utils/parse-input');
const {
  createVoiceSession,
  ensureRecordPermission,
  formatDuration,
  showVoiceError,
} = require('../../utils/voice');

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
    inputLength: 0,
    maxInputLength: MAX_INPUT_CHARS,
    parsing: false,
    focused: false,
    voiceVisible: false,
    voiceState: 'idle',
    voiceDurationText: '00:00',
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
    this._voiceCancelPx = 96 * sysInfo.windowWidth / 750;
    this._voiceFinalToken = 0;
    this._voiceTouchHeld = false;
    this._voiceStarting = false;
    this._voiceUsed = false;
    this._unloaded = false;
    this._initVoice();
  },

  onShow() {
    if (this._voiceUsed && this._voiceSession) {
      this._voiceSession.release();
    }
  },

  onHide() {
    this._voiceTouchHeld = false;
    if (this._voiceSession && this._voiceSession.isGestureActive()) {
      this._voiceSession.cancel('hide');
    }
  },

  onUnload() {
    this._unloaded = true;
    this._voiceFinalToken += 1;
    if (this._voiceSession) this._voiceSession.destroy();
  },

  onBack() {
    wx.navigateBack();
  },

  onInput(e) {
    const inputText = limitInputText(e.detail.value);
    this.setData({
      inputText,
      inputLength: countUnicodeChars(inputText),
    });
  },

  onFocus() {
    this.setData({ focused: true });
  },

  onBlur() {
    this.setData({ focused: false });
  },

  onVoice() {
    this._requestVoiceStart();
  },

  onVoiceHint() {
    if (Date.now() < (this._voiceTapSuppressUntil || 0)) return;
    wx.showToast({ title: '按住说话', icon: 'none' });
  },

  async _requestVoiceStart() {
    if (this._voiceStarting || !this._voiceSession) return;
    if (this._voiceSession.getState() !== 'idle') return;

    this._voiceStarting = true;
    this._voiceTapSuppressUntil = Date.now() + 1200;
    try {
      const allowed = await ensureRecordPermission();
      if (!allowed || this._unloaded || !this._voiceTouchHeld) return;
      this._voiceUsed = true;
      this._voiceSession.start();
    } finally {
      this._voiceStarting = false;
    }
  },

  onVoiceTouchStart(e) {
    this._voiceTouchHeld = true;
    if (this._voiceSession) {
      this._voiceSession.touchStart(e, { cancelPx: this._voiceCancelPx });
    }
  },

  onVoiceTouchMove(e) {
    if (this._voiceSession) this._voiceSession.touchMove(e);
  },

  onVoiceTouchEnd() {
    this._voiceTouchHeld = false;
    if (this._voiceSession) this._voiceSession.touchEnd();
  },

  onVoiceTouchCancel() {
    this._voiceTouchHeld = false;
    if (this._voiceSession) this._voiceSession.touchCancel();
  },

  _initVoice() {
    this._voiceSession = createVoiceSession({
      onState: (state) => this._handleVoiceState(state),
      onFinal: (result) => this._handleVoiceFinal(result),
      onError: (error) => this._handleVoiceError(error),
      onCancel: () => this._closeVoiceLayer(),
    });
    this._voiceSession.preload();
  },

  _handleVoiceState(state) {
    const visible = state.state === 'requesting'
      || state.state === 'listening'
      || state.state === 'cancelArmed'
      || state.state === 'processing';

    this.setData({
      voiceVisible: visible,
      voiceState: state.state,
      voiceDurationText: formatDuration(state.durationMs),
    });
  },

  _handleVoiceFinal(result) {
    const token = ++this._voiceFinalToken;
    if (token !== this._voiceFinalToken || this._unloaded) return;

    this._closeVoiceLayer();
    this._voiceSession.release();
    app.globalData.pendingParse = {
      items: [],
      source: 'voice',
      rawText: result.text,
      parseOnLoad: true,
    };
    wx.redirectTo({ url: '/pages/ai-result/index' });
  },

  _handleVoiceError(error) {
    if (this._voiceSession) this._voiceSession.reset();
    this._closeVoiceLayer();
    showVoiceError(error);
  },

  _closeVoiceLayer() {
    this.setData({
      voiceVisible: false,
      voiceState: 'idle',
      voiceDurationText: '00:00',
    });
    if (this._voiceSession) this._voiceSession.reset();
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
      const parsed = await parseText(text, { source: 'text' });
      wx.hideLoading();

      if (!parsed.items || !parsed.items.length) {
        wx.showToast({
          title: '没理解出待办，换个说法试试',
          icon: 'none',
        });
        this.setData({ parsing: false });
        return;
      }

      app.globalData.pendingParse = {
        items: parsed.items,
        source: 'text',
        rawText: parsed.rawText,
        meta: parsed.meta,
      };

      wx.redirectTo({ url: '/pages/ai-result/index' });
    } catch (e) {
      wx.hideLoading();
      console.error('[Jott] parseUserInput 失败:', e);
      wx.showToast({ title: e.message || '网络异常，请重试', icon: 'none' });
      this.setData({ parsing: false });
    }
  },
});
