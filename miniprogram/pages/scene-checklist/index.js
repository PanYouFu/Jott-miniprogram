/**
 * Jott · 记一下 — 场景清单页
 *
 * 一个场景同时只有一轮进行中的清单。
 * 页面只主展示 pending；done 收在底部折叠区，可展开恢复。
 * 全部完成后离开页面即关闭本轮清单，场景回到空状态。
 */
const app = getApp();
const { timestamp, formatRemindTime, formatBadgeTime, formatBubbleTime } = require('../../utils/time');
const { createToggleQueue } = require('../../utils/toggle-queue');
const { enrichTask } = require('../../utils/task-group');
const { recordTaskSkip } = require('../../utils/ai-behavior');

const PREF_PREFIX = 'jott:f4:pref:';
const CARD_HINT_KEY = 'jott:f4:cardHint';
const BUBBLE_MAX = 6;

/** 安全解码 URL 参数 */
function decode(value, fallback) {
  if (!value) return fallback;
  try {
    return decodeURIComponent(value);
  } catch (e) {
    return value;
  }
}

/** 给任务补上展示字段 */
function enrich(task) {
  return {
    ...task,
    iconName: task.icon_name || null,
    iconEmoji: task.emoji || '📋',
    // 已完成项展示「完成时间」，未完成项展示提醒时间
    timeLabel: formatRemindTime(
      task.status === 'done' ? (task.completed_at || task.remind_at) : task.remind_at
    ),
    badgeText: formatBadgeTime(task.remind_at),
    bubbleText: formatBubbleTime(task.remind_at),
  };
}

/** pending 排序：due = 提醒时间升序（无时间最后）；created = 创建时间升序 */
function sortPending(list, sortMode) {
  const withTs = list.map(t => ({ ...t, _ts: timestamp(t.remind_at) }));
  return withTs.sort((a, b) => {
    if (sortMode === 'created') {
      return +new Date(a.created_at) - +new Date(b.created_at);
    }
    if (a._ts !== b._ts) return a._ts - b._ts;
    return +new Date(a.created_at) - +new Date(b.created_at);
  });
}

Page({
  data: {
    statusBarHeight: 0,
    sceneId: '',
    sceneName: '',
    sceneIcon: '',

    listId: '',
    mode: 'bubble',       // bubble | card
    sortMode: 'due',      // due | created

    pending: [],
    done: [],
    pendingCount: 0,
    doneCount: 0,
    totalCount: 0,
    aiCount: 0,

    doneExpanded: false,
    bodyLockHeight: 0,
    showCelebration: false,
    deckEnded: false,
    skippedCount: 0,
    loading: true,
    closeFailed: false,

    undoVisible: false,
    undoText: '',
    cardHintVisible: false,

    detailVisible: false,
    detailTask: null,
    detailSaving: false,

    bubbleVersion: 0,
    cardVersion: 0,
  },

  // =========================================================================
  // 生命周期
  // =========================================================================

  onLoad(options) {
    const sysInfo = wx.getSystemInfoSync();

    this._firstShow = true;
    this._needsReload = false;
    this._closed = false;
    this._backing = false;
    this._queue = createToggleQueue({
      call: async (taskId, status) => {
        try {
          const res = await wx.cloud.callFunction({
            name: 'taskCrud',
            data: { action: 'toggleTask', taskId, status },
          });
          if (!res || !res.result) throw new Error('empty cloud result');
          return res.result;
        } catch (e) {
          console.warn('[Jott] toggleTask 同步失败，稍后重试', e);
          throw e; // 传输失败交给队列重试；业务拒绝由 result.success 判定
        }
      },
    });
    this._ring = null;
    this._undoTimer = null;
    this._cardHintTimer = null;
    this._undoTaskId = null;

    this.setData({
      statusBarHeight: sysInfo.statusBarHeight,
      sceneId: options.sceneId || 'work',
      sceneName: decode(options.sceneName, '上班'),
      sceneIcon: decode(options.sceneIcon, '💼'),
    });
  },

  onShow() {
    if (this._firstShow) {
      this._firstShow = false;
      this.load();
      return;
    }

    // onHide 时已经关闭了清单（例如从后台回来）→ 重新加载并回空状态
    if (this._closed) {
      this._closed = false;
      this.load();
      return;
    }

    // 从「+ 添加」流程回来
    if (this._needsReload) {
      this._needsReload = false;
      this.load();
    }
  },

  onHide() {
    this._flush();
    this._maybeClose();
  },

  onUnload() {
    this._unloaded = true;
    clearTimeout(this._undoTimer);
    clearTimeout(this._cardHintTimer);
    this._queue.dispose({ drain: true });
    this._maybeClose();
  },

  // =========================================================================
  // 加载
  // =========================================================================

  async load() {
    this._hideUndo();
    this.setData({ loading: true, closeFailed: false });

    try {
      const res = await wx.cloud.callFunction({
        name: 'taskCrud',
        data: { action: 'getByScene', sceneId: this.data.sceneId },
      });
      const result = res.result;

      if (!result || !result.success) {
        wx.showToast({ title: '清单加载失败，请重试', icon: 'none' });
        this.setData({ loading: false });
        return;
      }

      const { listId, tasks = [] } = result;

      // 没有进行中的清单 → 回空状态
      if (!listId || !tasks.length) {
        wx.redirectTo({ url: this._sceneEmptyUrl() });
        return;
      }

      const enriched = tasks.map(enrich);
      const rawPending = enriched.filter(t => t.status === 'pending');

      // 全做完但没来得及关闭 → 先关闭再回空
      if (!rawPending.length) {
        await this._closeAndGoEmpty(listId);
        return;
      }

      const pref = this._readPref();
      const sortMode = pref.sortMode === 'created' ? 'created' : 'due';
      const pending = sortPending(rawPending, sortMode);

      const defaultMode = pending.length <= 5 ? 'bubble' : 'card';
      let mode = pref.mode === 'bubble' || pref.mode === 'card' ? pref.mode : defaultMode;
      if (mode === 'bubble' && pending.length > BUBBLE_MAX) mode = 'card';

      const done = enriched
        .filter(t => t.status === 'done')
        .sort((a, b) =>
          timestamp(b.completed_at || b.created_at) -
          timestamp(a.completed_at || a.created_at)
        );

      this.setData({
        listId,
        sortMode,
        mode,
        pending,
        done,
        pendingCount: pending.length,
        doneCount: done.length,
        totalCount: pending.length + done.length,
        aiCount: result.aiCount || 0,
        loading: false,
        doneExpanded: false,
        bodyLockHeight: 0,
        showCelebration: false,
        deckEnded: false,
        skippedCount: 0,
        undoVisible: false,
        undoText: '',
        cardHintVisible: false,
        bubbleVersion: this.data.bubbleVersion + 1,
        cardVersion: this.data.cardVersion + 1,
      }, () => {
        this._initRing();
        this._maybeShowCardHint();
      });
    } catch (e) {
      console.error('[Jott] getByScene 失败:', e);
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
      this.setData({ loading: false });
    }
  },

  /** 全完成但未关闭：关闭成功才回空状态 */
  async _closeAndGoEmpty(listId) {
    try {
      const res = await wx.cloud.callFunction({
        name: 'taskCrud',
        data: { action: 'closeList', listId },
      });
      if (res.result && res.result.success) {
        wx.redirectTo({ url: this._sceneEmptyUrl() });
        return;
      }
      console.warn('[Jott] closeList 被拒绝', res.result);
    } catch (e) {
      console.warn('[Jott] closeList 失败', e);
    }
    this.setData({ loading: false, closeFailed: true });
  },

  async onRetryClose() {
    this.load();
  },

  _sceneEmptyUrl() {
    const { sceneId, sceneName, sceneIcon } = this.data;
    return `/pages/scene-empty/index?sceneId=${sceneId}`
      + `&sceneName=${encodeURIComponent(sceneName)}`
      + `&sceneIcon=${encodeURIComponent(sceneIcon)}`;
  },

  // =========================================================================
  // 完成 / 恢复
  // =========================================================================

  onComplete(e) {
    if (this._closed) return;

    const { taskId } = e.detail;
    const idx = this.data.pending.findIndex(t => t._id === taskId);
    if (idx < 0) return;

    const pending = this.data.pending.slice();
    const [task] = pending.splice(idx, 1);
    const completedAt = new Date().toISOString();
    const done = [
      {
        ...task,
        status: 'done',
        completed_at: completedAt,
        timeLabel: formatRemindTime(completedAt),
      },
      ...this.data.done,
    ];

    this.setData({
      pending,
      done,
      pendingCount: pending.length,
      doneCount: done.length,
      showCelebration: pending.length === 0,
    }, () => this._drawRing());

    this._showUndo(task);
    this._queueToggle(taskId, 'done');
  },

  onRestore(e) {
    this._restoreTask(e.currentTarget.dataset.taskId);
  },

  /** 撤销刚完成的一项（撤销条入口） */
  onUndo() {
    const taskId = this._undoTaskId;
    this._hideUndo();
    if (taskId) this._restoreTask(taskId);
  },

  _restoreTask(taskId) {
    if (this._closed) return;

    const idx = this.data.done.findIndex(t => t._id === taskId);
    if (idx < 0) return;

    const done = this.data.done.slice();
    const [task] = done.splice(idx, 1);
    task.status = 'pending';
    delete task.completed_at;
    task.timeLabel = formatRemindTime(task.remind_at);
    task.badgeText = formatBadgeTime(task.remind_at);
    task.bubbleText = formatBubbleTime(task.remind_at);

    const pending = sortPending([...this.data.pending, task], this.data.sortMode);
    // 气泡模式最多 6 项；恢复后超限则切回卡片，避免槽位复用导致重叠
    const switchToCard = this.data.mode === 'bubble' && pending.length > BUBBLE_MAX;
    const mode = switchToCard ? 'card' : this.data.mode;

    this._hideUndo();
    this.setData({
      mode,
      pending,
      done,
      pendingCount: pending.length,
      doneCount: done.length,
      showCelebration: false,
      deckEnded: false,
      skippedCount: 0,
      bubbleVersion: switchToCard
        ? this.data.bubbleVersion + 1
        : this.data.bubbleVersion,
      cardVersion: mode === 'card'
        ? this.data.cardVersion + 1
        : this.data.cardVersion,
    }, () => {
      if (switchToCard) {
        this._ring = null;
        this._savePref();
        this._maybeShowCardHint();
      } else {
        this._drawRing();
      }
    });

    this._queueToggle(taskId, 'pending');
  },

  onToggleDone() {
    if (this.data.doneExpanded) {
      this.setData({ doneExpanded: false, bodyLockHeight: 0 }, () => {
        wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      });
      return;
    }

    // 展开前锁住主体高度：列表在下方增长、页面滚动，上面的气泡/卡片不被顶走
    this.createSelectorQuery()
      .select('.body')
      .boundingClientRect()
      .exec((res) => {
        const rect = res && res[0];
        this.setData({
          doneExpanded: true,
          bodyLockHeight: rect ? Math.round(rect.height) : 0,
        });
      });
  },

  // =========================================================================
  // 撤销条 / 首次手势提示
  // =========================================================================

  _showUndo(task) {
    if (!task) return;

    this._undoTaskId = task._id;
    this.setData({ undoVisible: true, undoText: task.content || '' });

    clearTimeout(this._undoTimer);
    this._undoTimer = setTimeout(() => this._hideUndo(), 3000);
  },

  _hideUndo() {
    clearTimeout(this._undoTimer);
    this._undoTimer = null;
    this._undoTaskId = null;

    if (this.data.undoVisible) {
      this.setData({ undoVisible: false, undoText: '' });
    }
  },

  /** 首次进入卡片模式时提示一次手势，之后不再打扰 */
  _maybeShowCardHint() {
    if (this.data.mode !== 'card' || this._cardHintShown) return;

    try {
      if (wx.getStorageSync(CARD_HINT_KEY)) return;
      wx.setStorageSync(CARD_HINT_KEY, true);
    } catch (e) {
      // 本地存储不可用时仍然展示，不影响功能
    }

    this._cardHintShown = true;
    this.setData({ cardHintVisible: true });

    clearTimeout(this._cardHintTimer);
    this._cardHintTimer = setTimeout(() => {
      this.setData({ cardHintVisible: false });
    }, 2200);
  },

  // =========================================================================
  // 卡片跳过 / 牌堆结束
  // =========================================================================

  onSkip(e) {
    this.setData({ skippedCount: this.data.skippedCount + 1 });
    const taskId = e && e.detail ? e.detail.taskId : '';
    if (taskId) recordTaskSkip(taskId);
  },

  onDeckEnd() {
    if (this.data.pendingCount > 0) {
      // 牌堆结束面板会遮住底部，撤销条让位
      this._hideUndo();
      this.setData({ deckEnded: true });
    }
  },

  onRetryDeck() {
    this._hideUndo();
    this.setData({
      deckEnded: false,
      skippedCount: 0,
      cardVersion: this.data.cardVersion + 1,
    });
  },

  // =========================================================================
  // 模式 / 排序
  // =========================================================================

  onToggleMode() {
    const next = this.data.mode === 'bubble' ? 'card' : 'bubble';

    if (next === 'bubble' && this.data.pending.length > BUBBLE_MAX) {
      wx.showToast({ title: `气泡模式最多 ${BUBBLE_MAX} 项`, icon: 'none' });
      return;
    }

    this._hideUndo();
    this.setData({
      mode: next,
      deckEnded: false,
      skippedCount: 0,
      cardHintVisible: next === 'card' ? this.data.cardHintVisible : false,
      bubbleVersion: this.data.bubbleVersion + 1,
      cardVersion: this.data.cardVersion + 1,
    }, () => {
      if (next === 'card') {
        // 卡片模式不渲染 canvas
        this._ring = null;
        this._maybeShowCardHint();
      } else {
        // 切回气泡时重新取节点
        this._ring = null;
        this._initRing();
      }
    });
    this._savePref();
  },

  onToggleSort() {
    const next = this.data.sortMode === 'due' ? 'created' : 'due';

    this._hideUndo();
    this.setData({
      sortMode: next,
      pending: sortPending(this.data.pending, next),
      bubbleVersion: this.data.bubbleVersion + 1,
      cardVersion: this.data.cardVersion + 1,
      deckEnded: false,
      skippedCount: 0,
    });
    this._savePref();
  },

  _readPref() {
    try {
      return wx.getStorageSync(PREF_PREFIX + this.data.sceneId) || {};
    } catch (e) {
      return {};
    }
  },

  _savePref() {
    try {
      wx.setStorageSync(PREF_PREFIX + this.data.sceneId, {
        mode: this.data.mode,
        sortMode: this.data.sortMode,
      });
    } catch (e) {
      // 本地偏好写不进去不影响使用
    }
  },

  // =========================================================================
  // 添加 / 新建清单
  // =========================================================================

  onAdd() {
    const { sceneId, sceneName, sceneIcon, listId } = this.data;

    this._hideUndo();
    app.globalData.currentScene = {
      sceneId,
      name: sceneName,
      icon: sceneIcon,
      listId,
      flow: 'add',
    };

    this._needsReload = true;
    wx.navigateTo({ url: '/pages/text-input/index' });
  },

  async onNewList() {
    this._hideUndo();
    const ok = await this._closeNow();
    if (ok) {
      this._closed = true;
      wx.redirectTo({ url: this._sceneEmptyUrl() });
    } else {
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    }
  },

  async onBack() {
    if (this.data.detailVisible) {
      this.onDetailClose();
      return;
    }

    if (this._backing) return;
    this._backing = true;

    this._hideUndo();

    // 完成态返回：先等 closeList 落库，避免首页 onShow 抢跑读到未关闭清单（显示 ✅）
    if (this.data.pendingCount === 0 && !this._closed) {
      const ok = await this._closeNow();
      if (ok) {
        this._closed = true;
      } else {
        wx.showToast({ title: '同步失败，稍后重试', icon: 'none' });
      }
    }

    wx.navigateBack();
  },

  // =========================================================================
  // 同步队列
  // =========================================================================

  _queueToggle(taskId, status) {
    this._queue.set(taskId, status);
  },

  _flush() {
    return this._queue.flush();
  },

  /** 关闭当前清单，返回是否成功 */
  async _closeNow() {
    if (!this.data.listId) return false;

    // 等队列清空（含 in-flight 的那一次），而不是在 drain 进行中直接返回
    if (!(await this._queue.whenIdle({ timeout: 2500 }))) return false;

    try {
      const res = await wx.cloud.callFunction({
        name: 'taskCrud',
        data: { action: 'closeList', listId: this.data.listId },
      });
      return !!(res.result && res.result.success);
    } catch (e) {
      console.warn('[Jott] closeList 失败', e);
      return false;
    }
  },

  async _maybeClose() {
    if (this._closed) return;
    if (this.data.pendingCount !== 0) return;

    const ok = await this._closeNow();
    if (ok) this._closed = true;
  },

  // =========================================================================
  // 详情浮层
  // =========================================================================

  onOpenDetail(e) {
    const taskId = e.detail && e.detail.taskId;
    if (!taskId) return;

    const task = this.data.pending.find((item) => item._id === taskId);
    if (!task) return;

    const scenes = (app.globalData.presetScenes) || [];
    const viewTask = enrichTask(task, { scenes, now: new Date() });

    this.setData({
      detailTask: viewTask,
      detailVisible: true,
    });
  },

  onDetailClose() {
    this.setData({ detailVisible: false, detailTask: null });
  },

  onDetailComplete(e) {
    const taskId = e.detail && e.detail.taskId;
    this.setData({ detailVisible: false, detailTask: null });
    if (taskId) this.onComplete({ detail: { taskId } });
  },

  onDetailSave(e) {
    const { taskId, content, remindAt } = e.detail || {};
    if (!taskId || this.data.detailSaving) return;

    this.setData({ detailSaving: true });

    wx.cloud.callFunction({
      name: 'taskCrud',
      data: { action: 'updateTask', taskId, content, remindAt },
    }).then((res) => {
      const result = res.result;
      if (!result || !result.success) {
        throw new Error((result && result.error) || 'updateTask failed');
      }

      const idx = this.data.pending.findIndex((item) => item._id === taskId);
      if (idx >= 0) {
        const pending = this.data.pending.slice();
        pending[idx] = {
          ...pending[idx],
          content,
          remind_at: remindAt,
          timeLabel: formatRemindTime(remindAt),
          badgeText: formatBadgeTime(remindAt),
          bubbleText: formatBubbleTime(remindAt),
        };
        const sorted = sortPending(pending, this.data.sortMode);

        this.setData({
          pending: sorted,
          pendingCount: sorted.length,
          cardVersion: this.data.mode === 'card'
            ? this.data.cardVersion + 1
            : this.data.cardVersion,
          detailSaving: false,
          detailVisible: false,
          detailTask: null,
        });
      } else {
        this.setData({
          detailSaving: false,
          detailVisible: false,
          detailTask: null,
        });
      }

      wx.showToast({ title: '已保存', icon: 'none' });
    }).catch((err) => {
      console.error('[Jott] updateTask 失败:', err);
      if (this._unloaded) return;

      this.setData({ detailSaving: false });
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
    });
  },

  onDetailDelete(e) {
    const taskId = e.detail && e.detail.taskId;
    if (!taskId) return;

    const task = this.data.pending.find((item) => item._id === taskId);
    if (!task) return;

    wx.showModal({
      title: '删除这条待办？',
      content: '删除后不可恢复',
      confirmText: '删除',
      confirmColor: '#a73b21',
      success: (res) => {
        if (!res.confirm) return;
        this._deleteDetailTask(taskId);
      },
    });
  },

  _deleteDetailTask(taskId) {
    wx.cloud.callFunction({
      name: 'taskCrud',
      data: { action: 'deleteTask', taskId },
    }).then((res) => {
      const result = res.result;
      if (!result || !result.success) {
        throw new Error((result && result.error) || 'deleteTask failed');
      }

      const pending = this.data.pending.filter((item) => item._id !== taskId);
      const pendingCount = pending.length;

      this.setData({
        detailVisible: false,
        detailTask: null,
        pending,
        pendingCount,
        cardVersion: this.data.mode === 'card'
          ? this.data.cardVersion + 1
          : this.data.cardVersion,
      });

      wx.showToast({ title: '已删除', icon: 'none' });

      // 删除最后一项 pending：关闭清单并回到空状态
      if (pendingCount === 0) {
        this._closeNow().then((ok) => {
          if (ok) {
            this._closed = true;
            wx.redirectTo({ url: this._sceneEmptyUrl() });
          } else {
            wx.showToast({ title: '关闭清单失败，请稍后重试', icon: 'none' });
          }
        });
      }
    }).catch((err) => {
      console.error('[Jott] deleteTask 失败:', err);
      if (this._unloaded) return;

      wx.showToast({ title: '删除失败，请重试', icon: 'none' });
    });
  },

  // =========================================================================
  // 进度环
  // =========================================================================

  _initRing() {
    this.createSelectorQuery()
      .select('#progressRing')
      .fields({ node: true, size: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) return;

        const canvas = res[0].node;
        const ctx = canvas.getContext('2d');
        const dpr = wx.getSystemInfoSync().pixelRatio;

        canvas.width = res[0].width * dpr;
        canvas.height = res[0].height * dpr;
        ctx.scale(dpr, dpr);

        this._ring = { ctx, size: res[0].width };
        this._drawRing();
      });
  },

  _drawRing() {
    if (!this._ring) return;

    const { ctx, size } = this._ring;
    const c = size / 2;
    const r = c - 3;
    const ratio = this.data.totalCount
      ? this.data.doneCount / this.data.totalCount
      : 0;

    ctx.clearRect(0, 0, size, size);
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';

    ctx.beginPath();
    ctx.strokeStyle = '#ece1d6';
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.stroke();

    if (ratio > 0) {
      ctx.beginPath();
      ctx.strokeStyle = '#9B6E35';
      ctx.arc(c, c, r, -Math.PI / 2, -Math.PI / 2 + ratio * Math.PI * 2);
      ctx.stroke();
    }
  },
});
