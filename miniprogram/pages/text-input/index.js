/**
 * Jott · 记一下 — 文字输入页
 *
 * 打字/粘贴 → 调 AI 解析 → 跳转 ai-result。
 * 相同文本 5 分钟内走缓存，不重复消耗 API。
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

Page({
  data: {
    inputText: '',
    inputLength: 0,
    maxInputLength: MAX_INPUT_CHARS,
    statusBarHeight: 0,
    voiceVisible: false,
    voiceState: 'idle',
    voiceDurationText: '00:00',
  },

  onLoad() {
    const sysInfo = wx.getSystemInfoSync();
    const pendingText = limitInputText(app.globalData.pendingText || '');
    app.globalData.pendingText = null;
    this.setData({
      statusBarHeight: sysInfo.statusBarHeight,
      inputText: pendingText,
      inputLength: countUnicodeChars(pendingText),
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

  onInput(e) {
    const inputText = limitInputText(e.detail.value);
    this.setData({
      inputText,
      inputLength: countUnicodeChars(inputText),
    });
  },

  /** 粘贴剪贴板内容 */
  async onPaste() {
    try {
      const data = await wx.getClipboardData();
      if (data && data.data) {
        const inputText = limitInputText(this.data.inputText + data.data);
        this.setData({
          inputText,
          inputLength: countUnicodeChars(inputText),
        });
      }
    } catch (e) {
      wx.showToast({ title: '粘贴失败', icon: 'none' });
    }
  },

  onClose() {
    wx.navigateBack();
  },

  onSwitchToVoice() {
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
    this._navigateToResult([], 'voice', result.text, true);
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

  /** 调 AI 解析，带缓存 */
  async onParse() {
    const text = this.data.inputText.trim();
    if (!text) {
      wx.showToast({ title: '请输入内容', icon: 'none' });
      return;
    }

    wx.showLoading({ title: 'AI 正在理解...', mask: true });
    try {
      const parsed = await parseText(text, { source: 'text' });
      wx.hideLoading();
      this._navigateToResult(parsed.items, 'text', parsed.rawText, false, parsed.meta);
    } catch (e) {
      wx.hideLoading();
      console.error('[Jott] parseUserInput 失败:', e);
      wx.showToast({ title: e.message || '网络异常，请重试', icon: 'none' });
    }
  },

  /** 跳转到 ai-result，通过 eventChannel 传数据 */
  _navigateToResult(items, source, rawText, parseOnLoad = false, meta = null) {
    wx.navigateTo({
      url: '/pages/ai-result/index',
      success: (navRes) => {
        navRes.eventChannel.emit('transferData', {
          items,
          source,
          rawText,
          parseOnLoad,
          meta,
        });
      },
    });
  },
});
