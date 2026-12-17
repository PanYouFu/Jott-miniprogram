/**
 * Jott · 记一下 — 首页
 *
 * ============================================================================
 * 页面职责
 * ============================================================================
 * 首页是 Jott 唯一的"枢纽"页面，提供所有入口：
 *   1. 「记一下」大按钮 — 点按打字、长按说话
 *   2. 场景胶囊 — 出门/上班/购物，点击进入场景清单
 *   3. 「全部」入口 — 进入全部待办时间线
 *   4. 设置入口 — 右上角齿轮图标
 *
 * 设计原则：没有底部 Tab、没有待办计数徽章、没有分组筛选。
 *
 * ============================================================================
 * 数据流
 * ============================================================================
 * onShow() 每次页面显示时执行：
 *   1. 从 globalData 读取 presetScenes
 *   2. 调 getSceneStatus() 获取每个场景的待办数量
 *   → setData 更新视图
 *
 * 通过 taskCrud 云函数获取真实数据。onShow 时自动刷新。
 *
 * ============================================================================
 * 对应设计
 * ============================================================================
 * Stitch Screen: 22e49b2f（随记 - 场景卡片首页）
 * 交互详设: docs/Jott-interaction-data-model.md 第二章第 1 节
 */

const app = getApp();
const {
  createVoiceSession,
  ensureRecordPermission,
  formatDuration,
  showVoiceError,
} = require('../../utils/voice');
const {
  TEMPLATE_ID,
  defaultSettings,
  normalizeSettings,
  hasEnabledSlot,
  isReminderCardVisible,
  cacheSettings,
  readCachedSettings,
} = require('../../utils/reminder');

Page({

  // =========================================================================
  // 页面数据
  // =========================================================================
  data: {
    // 状态栏高度（自定义导航栏用）
    statusBarHeight: 0,

    // 呼吸动画是否启用（检测 reduced-motion 偏好后决定）
    breathingEnabled: true,

    // 场景胶囊列表
    // 每个场景的状态由 getSceneStatus() 计算：
    //   pendingCount > 0 → 显示 "N项待确认"（琥珀色）
    //   pendingCount = 0 且有历史 → 显示 "✅"（绿色）
    //   从未创建 → 显示 "空"（浅灰）
    scenes: [
      { id: 'goout', name: '出门', icon: '🚪', status: '', statusType: '', pendingCount: 0 },
      { id: 'work',  name: '上班', icon: '💼', status: '', statusType: '', pendingCount: 0 },
      { id: 'shop',  name: '购物', icon: '🛒', status: '', statusType: '', pendingCount: 0 },
    ],

    // "全部"入口显示的待办总数
    // 如果 >0，页面上的"全部"标签可以高亮
    totalPending: 0,

    // F7 首次进入的提醒提示卡
    reminderCardVisible: false,

    // F3 语音层
    voiceVisible: false,
    voiceState: 'idle',
    voiceDurationText: '00:00',
  },

  // =========================================================================
  // 生命周期
  // =========================================================================

  onLoad() {
    const sysInfo = wx.getSystemInfoSync();
    const h = new Date().getHours();
    const greeting = h < 12 ? '上午好' : h < 18 ? '下午好' : '晚上好';
    this.setData({ statusBarHeight: sysInfo.statusBarHeight, greeting });
    this._voiceCancelPx = 96 * sysInfo.windowWidth / 750;
    this._voiceTapSuppressUntil = 0;
    this._voiceFinalToken = 0;
    this._voiceTouchHeld = false;
    this._voiceStarting = false;
    this._voiceUsed = false;
    this._unloaded = false;
    this._initVoice();

    // 检测用户是否开启了"减弱动态效果"（prefers-reduced-motion）
    // 微信小程序通过 wx.getSystemInfoSync() 获取不到此偏好，
    // 这里默认启用呼吸动画。若后续微信支持此 API，替换为实际检测。
    // 当前 breathingEnabled 默认为 true，由 WXML 中 class 绑定控制。
  },

  /**
   * onShow 每次页面显示时触发（从其他页面返回也会触发）
   * 确保场景胶囊和总数总是最新的
   */
  onShow() {
    // 首页可见 = 不在任何场景流程里，清掉可能残留的场景上下文
    app.globalData.currentScene = null;

    clearTimeout(this._doneRetryTimer);
    this._doneRetryCount = 0;

    this.loadSceneStatus();
    this.loadReminderCard();
    if (this._voiceUsed && this._voiceSession) {
      this._voiceSession.release();
    }
  },

  onHide() {
    this._voiceTouchHeld = false;
    clearTimeout(this._doneRetryTimer);
    if (this._voiceSession && this._voiceSession.isGestureActive()) {
      this._voiceSession.cancel('hide');
    }
  },

  onUnload() {
    this._unloaded = true;
    this._voiceFinalToken += 1;
    clearTimeout(this._doneRetryTimer);
    if (this._voiceSession) this._voiceSession.destroy();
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
    app.globalData.currentScene = null;
    wx.navigateTo({
      url: '/pages/ai-result/index',
      success: (navRes) => {
        navRes.eventChannel.emit('transferData', {
          items: [],
          source: 'voice',
          rawText: result.text,
          parseOnLoad: true,
        });
      },
    });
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

  // =========================================================================
  // 数据加载（云函数调用）
  // =========================================================================

  /**
   * 加载场景状态
   *
   * 调用 taskCrud.getSceneStatus 获取每个场景的待办数量和历史状态，
   * 映射为首页场景胶囊的展示数据。
   */
  loadSceneStatus() {
    const token = (this._sceneStatusToken || 0) + 1;
    this._sceneStatusToken = token;
    const sceneIds = this.data.scenes.map(s => s.id);

    wx.cloud.callFunction({
      name: 'taskCrud',
      data: { action: 'getSceneStatus', sceneIds },
    }).then((res) => {
      if (token !== this._sceneStatusToken) return;
      const result = res.result;
      if (!result || !result.success) { return; }

      // sceneId → 云函数返回的场景状态
      const statusMap = {};
      (result.scenes || []).forEach((s) => {
        statusMap[s.sceneId] = s;
      });

      const scenes = this.data.scenes.map((scene) => {
        const status = statusMap[scene.id];

        // 没有进行中清单 = 空；完成即关闭，不再看历史记录
        if (!status || !status.hasActiveList) {
          return { ...scene, status: '空', statusType: 'empty', pendingCount: 0 };
        }

        if (status.pendingCount > 0) {
          return {
            ...scene,
            status: `${status.pendingCount}项待确认`,
            statusType: 'pending',
            pendingCount: status.pendingCount,
          };
        }

        return { ...scene, status: '✅', statusType: 'done', pendingCount: 0 };
      });

      const scenePending = (result.scenes || []).reduce(
        (sum, s) => sum + (s.pendingCount || 0),
        0
      );
      const totalPending = Number.isFinite(result.totalPending)
        ? result.totalPending
        : scenePending;

      this.setData({ scenes, totalPending });
      this._scheduleDoneRecheck(scenes);
    }).catch((err) => {
      if (token !== this._sceneStatusToken) return;
      console.error('[Jott] loadSceneStatus 失败:', err);
    });
  },

  /**
   * ✅ 是瞬态：清单页关闭 list 是异步的，首页 onShow 可能先读到「有清单但 pending=0」。
   * 命中 ✅ 时短轮询重算，等 closeList 落库后自然变「空」。
   */
  _scheduleDoneRecheck(scenes) {
    const hasDone = scenes.some(s => s.statusType === 'done');

    if (!hasDone) {
      this._doneRetryCount = 0;
      return;
    }

    if (this._doneRetryCount >= 3) return;

    this._doneRetryCount += 1;
    clearTimeout(this._doneRetryTimer);
    this._doneRetryTimer = setTimeout(() => this.loadSceneStatus(), 800);
  },

  /**
   * F7 首次进入提示卡
   * 先用缓存决定是否立刻显示，再用云端设置校正。
   */
  loadReminderCard() {
    if (this._reminderCardFailed) return;

    const token = (this._reminderLoadToken || 0) + 1;
    this._reminderLoadToken = token;

    const cached = readCachedSettings();
    if (cached) {
      this.setData({ reminderCardVisible: isReminderCardVisible(cached) });
    }

    wx.cloud.callFunction({
      name: 'remind',
      data: { action: 'getSettings' },
    }).then((res) => {
      if (token !== this._reminderLoadToken) return;

      const result = res && res.result;
      if (!result || !result.success) {
        this.setData({ reminderCardVisible: false });
        return;
      }

      const settings = normalizeSettings(result);
      cacheSettings(settings);
      this.setData({ reminderCardVisible: isReminderCardVisible(settings) });
    }).catch((err) => {
      if (token !== this._reminderLoadToken) return;
      this.setData({ reminderCardVisible: false });
      console.error('[Jott] loadReminderCard 失败:', err);
    });
  },

  onEnableReminder() {
    if (typeof wx.requestSubscribeMessage !== 'function') {
      wx.showToast({ title: '当前微信版本不支持订阅消息', icon: 'none' });
      return;
    }

    wx.requestSubscribeMessage({
      tmplIds: [TEMPLATE_ID],
      success: (res) => {
        const accepted = !!(res && res[TEMPLATE_ID] === 'accept');
        this._saveReminderCard(accepted);
        if (!accepted) {
          wx.showToast({ title: '随时可在“我的”里开启', icon: 'none' });
        }
      },
      fail: (err) => {
        console.error('[Jott] requestSubscribeMessage 失败:', err);
        // 技术失败不写 prompted，避免把“没弹出来”当成用户拒绝；
        // 本次会话先隐藏，下次启动还能再试。
        this._reminderLoadToken = (this._reminderLoadToken || 0) + 1;
        this._reminderCardFailed = true;
        this.setData({ reminderCardVisible: false });
        wx.showToast({ title: '未开启提醒，可稍后再试', icon: 'none' });
      },
    });
  },

  onDismissReminder() {
    this._saveReminderCard(false);
  },

  _saveReminderCard(enabled) {
    // 作废可能在途的 getSettings，避免旧响应把卡片又显示回来
    this._reminderLoadToken = (this._reminderLoadToken || 0) + 1;
    this.setData({ reminderCardVisible: false });

    const current = readCachedSettings() || defaultSettings();
    let times = current.times;
    if (!hasEnabledSlot(times)) times = defaultSettings().times;

    const next = {
      ...current,
      enabled,
      times,
      prompted_at: current.prompted_at || new Date().toISOString(),
    };
    cacheSettings(next);

    wx.cloud.callFunction({
      name: 'remind',
      data: {
        action: 'saveSettings',
        enabled,
        times,
        prompted: true,
      },
    }).then((res) => {
      const result = res && res.result;
      if (result && result.success && result.settings) {
        cacheSettings(result.settings);
      }
    }).catch((err) => {
      console.error('[Jott] saveSettings 失败:', err);
    });
  },

  // =========================================================================
  // 事件处理
  // =========================================================================

  /**
   * 点按「记一下」→ 跳转文字输入页
   */
  onTapJot() {
    if (Date.now() < this._voiceTapSuppressUntil) return;
    if (this._voiceSession && this._voiceSession.isGestureActive()) return;
    app.globalData.currentScene = null;
    wx.navigateTo({ url: '/pages/text-input/index' });
  },

  /**
   * 长按「记一下」→ 唤起语音录制
   *
   * 长按后先检查麦克风授权，再立即进入聆听态。
   * 实时转写只用于内部兜底，不在语音层持续展示。
   */
  onLongPressJot() {
    this._voiceTapSuppressUntil = Date.now() + 800;
    this._requestVoiceStart();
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

  /**
   * 点击场景胶囊
   * 根据场景状态决定跳转目标：
   *   - 从未创建（空） → scene-empty（引导创建）
   *   - 有活跃或已完成 → scene-checklist（展示清单）
   */
  onTapScene(e) {
    const { id, name, icon, statusType } = e.currentTarget.dataset;

    if (statusType === 'empty') {
      // 首次使用，引导创建
      wx.navigateTo({
        url: `/pages/scene-empty/index?sceneId=${id}&sceneName=${name}&sceneIcon=${icon}`,
      });
    } else {
      // 有活跃清单或已完成，进入场景清单页
      wx.navigateTo({
        url: `/pages/scene-checklist/index?sceneId=${id}&sceneName=${name}&sceneIcon=${icon}`,
      });
    }
  },

  /**
   * 点击「全部」入口 → 全部待办时间线
   */
  onTapAll() {
    wx.navigateTo({ url: '/pages/all-tasks/index' });
  },

  /**
   * 点击设置图标 → 我的页面
   */
  onTapSettings() {
    wx.navigateTo({ url: '/pages/settings/index' });
  },
});
