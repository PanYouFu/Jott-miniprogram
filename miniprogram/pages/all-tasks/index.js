/**
 * Jott · 记一下 — 全部待办
 *
 * 场景清单 + 零散待办的时间线；列表 / 气泡分组双视图。
 * 完成语义与 F4 一致：乐观更新 + 3 秒撤销 + 队列同步；
 * 清单最后一项完成后，撤销窗口结束再关闭该清单。
 */
const {
  classifyRemind,
  groupPending,
  filterTodayDone,
  sortDone,
  countPendingByList,
  enrichTask,
} = require('../../utils/task-group');
const { createToggleQueue } = require('../../utils/toggle-queue');

const MODE_KEY = 'jott:f5:mode';
const UNDO_MS = 3000;
const CLOSE_DELAY = 3100;
const CLOSE_TIMEOUT = 2500;

const PROGRESS_LABELS = {
  today: '今日进度',
  overdue: '过期处理',
  tomorrow: '明日进度',
  later: '更晚进度',
  anytime: '随时进度',
};

const FIXED_TAB_KEYS = ['today', 'tomorrow', 'later'];

function dayKey(now = new Date()) {
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

function localTodayStart(now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

Page({
  data: {
    statusBarHeight: 0,
    loading: true,
    loadError: false,
    mode: 'list',             // list | bubble

    groups: [],
    visibleGroups: [],
    tabGroups: [],
    activeTab: 'today',
    activeItems: [],
    activeDone: 0,
    activeTotal: 0,
    progressPercent: 0,
    progressLabel: '今日进度',

    done: [],
    doneCount: 0,
    showPageDone: true,
    doneExpanded: false,
    bodyLockHeight: 0,

    undoVisible: false,
    undoText: '',
    empty: false,
    hasMore: false,
    loadingMore: false,
    bubbleVersion: 0,

    detailVisible: false,
    detailTask: null,
    detailSaving: false,
  },

  // =========================================================================
  // 生命周期
  // =========================================================================

  onLoad() {
    const sys = wx.getSystemInfoSync();

    let mode = 'list';
    try {
      if (wx.getStorageSync(MODE_KEY) === 'bubble') mode = 'bubble';
    } catch (e) {
      // 本地存储不可用，用默认值
    }

    this._rawPending = [];
    this._rawDone = [];
    this._rawFetched = 0;
    this._armed = new Map();      // listId -> timer
    this._closing = new Set();    // listId
    this._undoTimer = null;
    this._undoTaskId = null;
    this._loadedOnce = false;
    this._unloaded = false;
    this._backing = false;
    this._dayKey = dayKey();
    this._loadToken = 0;
    this._closedLists = new Set();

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
          throw e;
        }
      },
    });

    this.setData({ statusBarHeight: sys.statusBarHeight, mode });
  },

  onShow() {
    const key = dayKey();

    if (!this._loadedOnce) {
      this._loadedOnce = true;
      this._dayKey = key;
      this.load();
      return;
    }

    // 跨零点回来：重新拉一次
    if (key !== this._dayKey) {
      this._dayKey = key;
      this.load();
    }
  },

  onHide() {
    this._queue.flush();
  },

  onUnload() {
    this._unloaded = true;
    clearTimeout(this._undoTimer);

    const armedIds = [...this._armed.keys()];
    armedIds.forEach((listId) => this._cancelClose(listId));

    this._queue.dispose({ drain: true });
    armedIds.forEach((listId) => this._finalizeClose(listId));
  },

  // =========================================================================
  // 加载
  // =========================================================================

  load(skip = 0) {
    if (this._unloaded) return;

    const token = ++this._loadToken;

    if (skip === 0) {
      this.setData({ loading: true, loadError: false });
    } else {
      this.setData({ loadingMore: true });
    }

    wx.cloud.callFunction({
      name: 'taskCrud',
      data: {
        action: 'getAllTasks',
        limit: 100,
        skip,
        todayStart: localTodayStart(),
      },
    }).then((res) => {
      if (token !== this._loadToken || this._unloaded) return;

      const result = res.result;
      if (!result || !result.success) {
        throw new Error((result && result.error) || 'getAllTasks failed');
      }
      this._ingest(result, skip);
    }).catch((err) => {
      if (token !== this._loadToken || this._unloaded) return;

      console.error('[Jott] getAllTasks 失败:', err);
      this.setData({
        loading: false,
        loadingMore: false,
        loadError: skip === 0,
      });
      if (skip === 0) {
        wx.showToast({ title: '加载失败，请重试', icon: 'none' });
      }
    });
  },

  _ingest(result, skip) {
    if (this._unloaded) return;

    const tasks = result.tasks || [];

    if (skip === 0) {
      this._rawPending = [];
      this._rawDone = [];
      this._rawFetched = 0;
    }

    const seen = new Set();
    [...this._rawPending, ...this._rawDone].forEach((task) => seen.add(task._id));

    tasks.forEach((task) => {
      if (!task || !task._id || seen.has(task._id)) return;
      // 已在本会话关闭的清单，不接受任何（可能是过期的）回包
      if (task.list_id && this._closedLists.has(task.list_id)) return;

      if (task.status === 'pending') {
        this._rawPending.push(task);
      } else if (task.status === 'done') {
        this._rawDone.push(task);
      }
    });

    this._rawDone = filterTodayDone(this._rawDone);
    this._rawFetched = skip + tasks.length;

    this.setData({
      loading: false,
      loadingMore: false,
      loadError: false,
      hasMore: !!result.hasMore,
      bubbleVersion: skip === 0
        ? this.data.bubbleVersion + 1
        : this.data.bubbleVersion,
    });

    this._recompute({ fresh: skip === 0 });

    // 全量加载完后，补关「早已全部完成但还没关闭」的清单
    if (!result.hasMore) this._armAllDoneLists();
  },

  onRetry() {
    this.load();
  },

  onLoadMore() {
    if (this._unloaded || this.data.loadingMore || !this.data.hasMore) return;

    // 先让服务端追上乐观更新，再翻页
    this._queue.flush().then(() => {
      if (!this._unloaded) this.load(this._rawFetched);
    });
  },

  // =========================================================================
  // 派生状态
  // =========================================================================

  _recompute({ fresh = false, focusGroup = null } = {}) {
    if (this._unloaded) return;

    const now = new Date();
    const scenes = (getApp().globalData.presetScenes) || [];

    const enrichedPending = this._rawPending.map((task) => enrichTask(task, { scenes, now }));
    const groups = groupPending(enrichedPending, now);
    const done = sortDone(
      filterTodayDone(this._rawDone).map((task) => enrichTask(task, { scenes, now }))
    );
    const visibleGroups = groups.filter((group) => group.items.length > 0);
    // 今天/明天/更晚固定保留；过期/随时只在该组有内容时出现
    const tabGroups = groups.filter(
      (group) => FIXED_TAB_KEYS.includes(group.key) || group.items.length > 0
    );

    let activeTab = this.data.activeTab;
    if (fresh || !activeTab) {
      // 非空的今天优先；否则第一个非空组；全空则今天
      const todayVisible = visibleGroups.find((group) => group.key === 'today');
      activeTab = todayVisible ? 'today' : (visibleGroups[0] ? visibleGroups[0].key : 'today');
    }
    if (focusGroup) activeTab = focusGroup;
    if (!tabGroups.some((group) => group.key === activeTab)) {
      const todayVisible = visibleGroups.find((group) => group.key === 'today');
      activeTab = todayVisible ? 'today' : (visibleGroups[0] ? visibleGroups[0].key : 'today');
    }

    const activeGroup = groups.find((group) => group.key === activeTab) || groups[0];
    const activeItems = activeGroup ? activeGroup.items : [];
    const activeDone = done.filter((task) => task.groupKey === activeTab).length;
    const activeTotal = activeItems.length + activeDone;
    const progressPercent = activeTotal
      ? Math.round((activeDone / activeTotal) * 100)
      : 0;
    // 只统计当前已加载的完成项，避免头部数量与展开内容不一致
    const doneCount = done.length;
    const empty = !this._rawPending.length && !done.length;

    // 气泡模式下「已完成」区出现/消失会改变画布高度，触发组件重新测量
    const prevHadDone = this.data.doneCount > 0;
    const nextHadDone = doneCount > 0;
    const needRemeasure = this.data.mode === 'bubble' && prevHadDone !== nextHadDone;

    // 空组 ↔ 有气泡之间切换时，已完成区的位置会变（内嵌 ↔ 页面底部），收起以免锁高残留
    const prevInline = this.data.mode === 'bubble' && this.data.activeItems.length === 0;
    const nextInline = this.data.mode === 'bubble' && activeItems.length === 0;
    const resetDone = prevInline !== nextInline && this.data.doneExpanded;
    const showPageDone = !nextInline;

    this.setData({
      groups,
      visibleGroups,
      tabGroups,
      activeTab,
      activeItems,
      activeDone,
      activeTotal,
      progressPercent,
      progressLabel: PROGRESS_LABELS[activeTab] || '本组进度',
      done,
      doneCount,
      showPageDone,
      empty,
      bubbleVersion: needRemeasure
        ? this.data.bubbleVersion + 1
        : this.data.bubbleVersion,
      ...(resetDone ? { doneExpanded: false, bodyLockHeight: 0 } : {}),
    });
  },

  // =========================================================================
  // 完成 / 恢复 / 撤销
  // =========================================================================

  onComplete(e) {
    const taskId = e.detail && e.detail.taskId;
    if (!taskId) return;

    const idx = this._rawPending.findIndex((task) => task._id === taskId);
    if (idx < 0) return;

    const task = this._rawPending[idx];
    const listId = task.list_id;
    const remaining = listId
      ? (countPendingByList(this._rawPending).get(listId) || 0)
      : 0;

    this._rawPending.splice(idx, 1);
    this._rawDone.unshift({
      ...task,
      status: 'done',
      completed_at: new Date().toISOString(),
    });

    this._recompute();
    this._showUndo(task);
    this._queue.set(taskId, 'done');

    if (listId && remaining === 1 && !this.data.hasMore) {
      this._armClose(listId);
    }
  },

  onRestore(e) {
    this._restoreTask(e.currentTarget.dataset.id);
  },

  onUndo() {
    const taskId = this._undoTaskId;
    this._hideUndo();
    if (taskId) this._restoreTask(taskId);
  },

  _restoreTask(taskId) {
    if (!taskId) return;

    const idx = this._rawDone.findIndex((task) => task._id === taskId);
    if (idx < 0) return;

    const task = this._rawDone[idx];
    if (task.list_id && this._closing.has(task.list_id)) {
      wx.showToast({ title: '正在归档，请稍后', icon: 'none' });
      return;
    }
    if (task.list_id) this._cancelClose(task.list_id);

    this._rawDone.splice(idx, 1);
    this._rawPending.push({ ...task, status: 'pending', completed_at: null });

    this._hideUndo();
    this._recompute({ focusGroup: classifyRemind(task.remind_at) });
    this._queue.set(taskId, 'pending');
  },

  _showUndo(task) {
    if (!task) return;

    this._undoTaskId = task._id;
    this.setData({ undoVisible: true, undoText: task.content || '' });

    clearTimeout(this._undoTimer);
    this._undoTimer = setTimeout(() => this._hideUndo(), UNDO_MS);
  },

  _hideUndo() {
    clearTimeout(this._undoTimer);
    this._undoTimer = null;
    this._undoTaskId = null;

    if (this.data.undoVisible) {
      this.setData({ undoVisible: false, undoText: '' });
    }
  },

  // =========================================================================
  // 清单关闭（撤销窗口结束后 / 离开页面）
  // =========================================================================

  _armClose(listId) {
    if (!listId || this._armed.has(listId)) return;
    if (this._closing.has(listId) || this._closedLists.has(listId)) return;

    const timer = setTimeout(() => {
      this._armed.delete(listId);
      this._finalizeClose(listId);
    }, CLOSE_DELAY);

    this._armed.set(listId, timer);
  },

  /** 全量数据到位后，补关「有今天完成项、但已无 pending」的清单 */
  _armAllDoneLists() {
    const counts = countPendingByList(this._rawPending);
    const listIds = new Set();

    this._rawDone.forEach((task) => {
      if (task.list_id) listIds.add(task.list_id);
    });

    listIds.forEach((listId) => {
      if ((counts.get(listId) || 0) === 0) this._armClose(listId);
    });
  },

  _cancelClose(listId) {
    const timer = this._armed.get(listId);
    if (!timer) return;

    clearTimeout(timer);
    this._armed.delete(listId);
  },

  async _finalizeClose(listId) {
    if (!listId || this._closing.has(listId)) return false;
    this._closing.add(listId);

    try {
      const idle = await this._queue.whenIdle({ timeout: CLOSE_TIMEOUT });
      if (!idle || this._queue.hasPending()) return false;

      const res = await wx.cloud.callFunction({
        name: 'taskCrud',
        data: { action: 'closeList', listId },
      });

      if (res.result && res.result.success) {
        if (!this._unloaded) this._pruneList(listId);
        return true;
      }
      return false;
    } catch (e) {
      console.warn('[Jott] closeList 失败', e);
      return false;
    } finally {
      this._closing.delete(listId);
    }
  },

  _pruneList(listId) {
    this._closedLists.add(listId);

    this._rawPending = this._rawPending.filter((task) => task.list_id !== listId);
    this._rawDone = this._rawDone.filter((task) => task.list_id !== listId);

    if (this._undoTaskId) {
      const stillExists = this._rawDone.some((task) => task._id === this._undoTaskId)
        || this._rawPending.some((task) => task._id === this._undoTaskId);
      if (!stillExists) this._hideUndo();
    }

    this._recompute();
  },

  async _closeArmedNow() {
    const ids = [...this._armed.keys()];
    if (!ids.length) return true;

    const results = await Promise.all(ids.map((listId) => {
      this._cancelClose(listId);
      return this._finalizeClose(listId);
    }));

    return results.every(Boolean);
  },

  async onBack() {
    if (this.data.detailVisible) {
      this.onDetailClose();
      return;
    }

    if (this._backing) return;
    this._backing = true;

    this._hideUndo();
    const ok = await this._closeArmedNow();
    if (!ok) {
      wx.showToast({ title: '同步失败，稍后重试', icon: 'none' });
    }

    if (getCurrentPages().length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: '/pages/home/index' });
    }
  },

  // =========================================================================
  // 视图切换
  // =========================================================================

  onToggleMode() {
    const next = this.data.mode === 'list' ? 'bubble' : 'list';

    if (next === 'bubble') {
      const visible = this.data.visibleGroups;
      const hasTab = visible.some((group) => group.key === this.data.activeTab);
      const tab = hasTab ? this.data.activeTab : (visible[0] ? visible[0].key : 'today');

      this.setData({
        mode: next,
        doneExpanded: false,
        bodyLockHeight: 0,
        bubbleVersion: this.data.bubbleVersion + 1,
      });
      this._recompute({ focusGroup: tab });
    } else {
      this.setData({
        mode: next,
        doneExpanded: false,
        bodyLockHeight: 0,
        bubbleVersion: this.data.bubbleVersion + 1,
      });
    }

    this._saveMode(next);
  },

  onSwitchTab(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.activeTab) return;

    this.setData({
      bubbleVersion: this.data.bubbleVersion + 1,
      doneExpanded: false,
      bodyLockHeight: 0,
    });
    this._recompute({ focusGroup: key });
  },

  onOverflow() {
    this.setData({
      mode: 'list',
      doneExpanded: false,
      bodyLockHeight: 0,
      bubbleVersion: this.data.bubbleVersion + 1,
    });
    this._saveMode('list');
  },

  _saveMode(mode) {
    try {
      wx.setStorageSync(MODE_KEY, mode);
    } catch (e) {
      // 本地存储失败不影响使用
    }
  },

  onToggleDone() {
    const inline = this.data.mode === 'bubble' && this.data.activeItems.length === 0;

    if (this.data.doneExpanded) {
      this.setData({ doneExpanded: false, bodyLockHeight: 0 }, () => {
        // 气泡有内容时收起后滚回顶部；空组内嵌、列表模式保留当前位置
        if (this.data.mode === 'bubble' && !inline) {
          wx.pageScrollTo({ scrollTop: 0, duration: 0 });
        }
      });
      return;
    }

    if (this.data.mode === 'bubble' && !inline) {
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
      return;
    }

    // 列表模式 / 气泡空组：直接在当前位置展开
    this.setData({ doneExpanded: true });
  },

  onGoHome() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: '/pages/home/index' });
    }
  },

  // =========================================================================
  // 详情浮层
  // =========================================================================

  onOpenDetail(e) {
    const taskId = e.detail && e.detail.taskId;
    if (!taskId) return;

    const raw = this._rawPending.find((task) => task._id === taskId);
    if (!raw) return;

    const scenes = (getApp().globalData.presetScenes) || [];
    const task = enrichTask(raw, { scenes, now: new Date() });

    this.setData({
      detailTask: task,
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

      const raw = this._rawPending.find((task) => task._id === taskId);
      if (raw) {
        raw.content = content;
        raw.remind_at = remindAt;
      }

      this.setData({
        detailSaving: false,
        detailVisible: false,
        detailTask: null,
      });
      this._recompute({ focusGroup: classifyRemind(remindAt) });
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

    const raw = this._rawPending.find((task) => task._id === taskId);
    if (!raw) return;

    const listId = raw.list_id || null;
    const remaining = listId
      ? (countPendingByList(this._rawPending).get(listId) || 0)
      : 0;

    wx.showModal({
      title: '删除这条待办？',
      content: '删除后不可恢复',
      confirmText: '删除',
      confirmColor: '#a73b21',
      success: (res) => {
        if (!res.confirm) return;
        this._deleteDetailTask(taskId, listId, remaining);
      },
    });
  },

  _deleteDetailTask(taskId, listId, remaining) {
    wx.cloud.callFunction({
      name: 'taskCrud',
      data: { action: 'deleteTask', taskId },
    }).then((res) => {
      const result = res.result;
      if (!result || !result.success) {
        throw new Error((result && result.error) || 'deleteTask failed');
      }

      this._rawPending = this._rawPending.filter((task) => task._id !== taskId);
      this._rawDone = this._rawDone.filter((task) => task._id !== taskId);

      this.setData({ detailVisible: false, detailTask: null });
      this._recompute();

      // 删除最后一项 pending：清单没有可完成的项，立即关闭（无撤销）
      if (listId && remaining === 1) {
        this._finalizeClose(listId);
      }

      wx.showToast({ title: '已删除', icon: 'none' });
    }).catch((err) => {
      console.error('[Jott] deleteTask 失败:', err);
      if (this._unloaded) return;

      wx.showToast({ title: '删除失败，请重试', icon: 'none' });
    });
  },
});
