/**
 * Jott — 历史记录
 *
 * 只读展示完成满 7 个自然日的任务。
 * 服务端负责窗口和分页；页面只做分组、合并和状态展示。
 */
const {
  normalizeHistoryRecord,
  mergeHistoryPage,
  groupHistory,
} = require('../../utils/history');

const PAGE_SIZE = 30;

Page({
  data: {
    statusBarHeight: 0,
    loading: true,
    loadError: false,
    groups: [],
    empty: false,
    hasMore: false,
    loadingMore: false,
    loadMoreError: false,
    skeletonRows: [1, 2, 3, 4],
  },

  onLoad() {
    const sys = wx.getSystemInfoSync();
    this._records = [];
    this._counts = null;
    this._nextSkip = 0;
    this._requestToken = 0;
    this._unloaded = false;

    this.setData({ statusBarHeight: sys.statusBarHeight || 0 });
    this._loadPage(true);
  },

  onUnload() {
    this._unloaded = true;
    this._requestToken += 1;
  },

  onReachBottom() {
    if (this.data.loadMoreError) return;
    this._loadPage(false);
  },

  onRetry() {
    if (this.data.loading) return;
    this._loadPage(true);
  },

  onLoadMoreTap() {
    if (this.data.loadMoreError) {
      this._loadPage(false);
    }
  },

  onBack() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: '/pages/home/index' });
    }
  },

  _loadPage(reset) {
    if (this._unloaded) return;
    if (!reset && (!this.data.hasMore || this.data.loadingMore)) return;

    const token = ++this._requestToken;
    const skip = reset ? 0 : this._nextSkip;

    if (reset) {
      this.setData({
        loading: true,
        loadError: false,
        loadMoreError: false,
      });
    } else {
      this.setData({
        loadingMore: true,
        loadMoreError: false,
      });
    }

    wx.cloud.callFunction({
      name: 'taskCrud',
      data: {
        action: 'getHistory',
        limit: PAGE_SIZE,
        skip,
      },
    }).then((res) => {
      if (token !== this._requestToken || this._unloaded) return;

      const result = res && res.result;
      if (!result || !result.success) {
        throw new Error((result && result.error) || 'getHistory failed');
      }

      this._ingest(result, reset);
    }).catch((err) => {
      if (token !== this._requestToken || this._unloaded) return;

      console.error('[Jott] getHistory 失败:', err);
      this.setData({
        loading: false,
        loadingMore: false,
        loadError: reset,
        loadMoreError: !reset,
      });
    });
  },

  _ingest(result, reset) {
    if (this._unloaded) return;

    const scenes = (getApp().globalData.presetScenes) || [];
    const incoming = (result.records || [])
      .map((record) => normalizeHistoryRecord(record, { scenes }))
      .filter(Boolean);

    if (reset) {
      this._records = [];
      this._counts = result.counts || null;
    }

    this._records = mergeHistoryPage(this._records, incoming);
    this._nextSkip = Number(result.nextSkip);
    if (!Number.isFinite(this._nextSkip)) {
      this._nextSkip = this._records.length;
    }

    const groups = groupHistory(this._records, this._counts, new Date());

    this.setData({
      loading: false,
      loadError: false,
      loadingMore: false,
      loadMoreError: false,
      groups,
      empty: this._records.length === 0,
      hasMore: result.hasMore === true,
    });
  },
});
