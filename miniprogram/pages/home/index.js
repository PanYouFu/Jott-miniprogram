/**
 * Jott · 记一下 — 首页
 *
 * ============================================================================
 * 页面职责
 * ============================================================================
 * 首页是 Jott 唯一的"枢纽"页面，提供所有入口：
 *   1. 「记一下」大按钮 — 点按打字、长按说话
 *   2. 场景块 — 出门/上班/购物，点击进入场景清单
 *   3. 「全部」入口 — 进入全部待办时间线
 *   4. 待办胶囊 — 底部淡色横条，展示最近 2-3 条
 *   5. 设置入口 — 右上角齿轮图标
 *
 * 设计原则：没有底部 Tab、没有待办计数徽章、没有分组筛选。
 *
 * ============================================================================
 * 数据流
 * ============================================================================
 * onShow() 每次页面显示时执行：
 *   1. 从 globalData 读取 presetScenes
 *   2. 调 getSceneStatus() 获取每个场景的待办数量
 *   3. 调 getRecentTasks() 获取最近待办（待办胶囊用）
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
const { formatRemindTime } = require('../../utils/time');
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

    // 场景块列表
    // 每个场景的状态由 getSceneStatus() 计算：
    //   pendingCount > 0 → 显示 "N项待确认"（琥珀色）
    //   pendingCount = 0 且有历史 → 显示 "✅"（绿色）
    //   从未创建 → 显示 "空"（浅灰）
    scenes: [
      { id: 'goout', name: '出门', icon: '🚪', status: '', statusType: '' },
      { id: 'work',  name: '上班', icon: '💼', status: '', statusType: '' },
      { id: 'shop',  name: '购物', icon: '🛒', status: '', statusType: '' },
    ],

    // 待办胶囊（最近 2-3 条）
    recentTasks: [],
    recentMoreCount: 0, // 超出胶囊展示上限(2条)的剩余条数，>0 时显示 "+N项"

    // "全部"入口显示的待办总数
    // 如果 >0，页面上的"全部"标签可以高亮
    totalPending: 0,

    // F7 首次进入的提醒提示卡
    reminderCardVisible: false,
  },

  // =========================================================================
  // 生命周期
  // =========================================================================

  onLoad() {
    const sysInfo = wx.getSystemInfoSync();
    const h = new Date().getHours();
    const greeting = h < 12 ? '上午好' : h < 18 ? '下午好' : '晚上好';
    this.setData({ statusBarHeight: sysInfo.statusBarHeight, greeting });

    // 检测用户是否开启了"减弱动态效果"（prefers-reduced-motion）
    // 微信小程序通过 wx.getSystemInfoSync() 获取不到此偏好，
    // 这里默认启用呼吸动画。若后续微信支持此 API，替换为实际检测。
    // 当前 breathingEnabled 默认为 true，由 WXML 中 class 绑定控制。
  },

  /**
   * onShow 每次页面显示时触发（从其他页面返回也会触发）
   * 确保场景状态和待办胶囊总是最新的
   */
  onShow() {
    // 首页可见 = 不在任何场景流程里，清掉可能残留的场景上下文
    app.globalData.currentScene = null;

    clearTimeout(this._doneRetryTimer);
    this._doneRetryCount = 0;

    this.loadSceneStatus();
    this.loadRecentTasks();
    this.loadReminderCard();
  },

  onHide() {
    clearTimeout(this._doneRetryTimer);
  },

  onUnload() {
    clearTimeout(this._doneRetryTimer);
  },

  // =========================================================================
  // 数据加载（云函数调用）
  // =========================================================================

  /**
   * 加载场景状态
   *
   * 调用 taskCrud.getSceneStatus 获取每个场景的待办数量和历史状态，
   * 映射为首页场景块的展示数据。
   */
  loadSceneStatus() {
    const sceneIds = this.data.scenes.map(s => s.id);

    wx.cloud.callFunction({
      name: 'taskCrud',
      data: { action: 'getSceneStatus', sceneIds },
    }).then((res) => {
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
          return { ...scene, status: '空', statusType: 'empty' };
        }

        if (status.pendingCount > 0) {
          return {
            ...scene,
            status: `${status.pendingCount}项待确认`,
            statusType: 'pending',
          };
        }

        return { ...scene, status: '✅', statusType: 'done' };
      });

      const totalPending = (result.scenes || []).reduce(
        (sum, s) => sum + (s.pendingCount || 0),
        0
      );

      this.setData({ scenes, totalPending });
      this._scheduleDoneRecheck(scenes);
    }).catch((err) => {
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
   * 加载最近待办（待办胶囊用）
   *
   * 调用 taskCrud.getRecentTasks 获取最近 N 条待办，
   * 首页胶囊最多展示 2 条，超出部分显示为 "+N项"。
   */
  loadRecentTasks() {
    wx.cloud.callFunction({
      name: 'taskCrud',
      data: { action: 'getRecentTasks', limit: 3 },
    }).then((res) => {
      const result = res.result;
      if (!result || !result.success) { return; }

      const tasks = (result.tasks || []).map((t) => ({
        content: t.content,
        remindTime: formatRemindTime(t.remind_at),
        sceneId: t.scene_id || null,
      }));

      // 首页胶囊最多展示 2 条，超出部分计为 "+N项"
      const displayTasks = tasks.slice(0, 2);
      const moreCount = tasks.length - 2;

      this.setData({
        recentTasks: displayTasks,
        recentMoreCount: moreCount > 0 ? moreCount : 0,
      });
    }).catch((err) => {
      console.error('[Jott] loadRecentTasks 失败:', err);
    });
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
    app.globalData.currentScene = null;
    wx.navigateTo({ url: '/pages/text-input/index' });
  },

  /**
   * 长按「记一下」→ 唤起语音录制
   *
   * 微信小程序语音识别流程：
   *   1. 长按开始录音 → 显示波形动画
   *   2. 松手停止 → 调微信语音识别 API
   *   3. 识别完成 → 带文本跳转到 ai-result 页面
   *
   * 当前阶段先搭好框架，语音识别 API 接入放在后续迭代。
   */
  onLongPressJot() {
    // TODO: 接入微信语音识别（wx.startRecord 或 wx.getRecorderManager）
    // 临时方案：直接跳 ai-result 页面，显示"请先在文字输入页打字"
    wx.showToast({
      title: '语音功能即将上线，请先打字录入',
      icon: 'none',
      duration: 2000,
    });

    // 正式接入后替换为：
    // const recorder = wx.getRecorderManager();
    // recorder.start({ format: 'mp3' });
    // recorder.onStop((res) => {
    //   // 调微信语音识别 API 或云函数
    //   wx.navigateTo({
    //     url: `/pages/ai-result/index?source=voice&text=${encodeURIComponent(recognizedText)}`
    //   });
    // });
  },

  /**
   * 点击场景块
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
   * 点击待办胶囊 → 全部待办时间线
   */
  onTapRecentTask() {
    wx.navigateTo({ url: '/pages/all-tasks/index' });
  },

  /**
   * 点击设置图标 → 我的页面
   */
  onTapSettings() {
    wx.navigateTo({ url: '/pages/settings/index' });
  },
});
