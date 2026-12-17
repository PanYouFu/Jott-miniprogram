/**
 * Jott · 记一下 — AI 解析结果页
 *
 * 职责：展示 AI 解析后的待办清单，支持审核、编辑、添加、确认入库。
 *
 * 数据来源：text-input 页通过 eventChannel 传入 { items, source, rawText }。
 * 入库：确认后调用 taskCrud.batchAdd 云函数批量写入。
 */

const { resolveSceneId } = require('../../utils/scene');
const { toDateInput, toLocalWall, toAbsoluteIso } = require('../../utils/time');
const { parseText } = require('../../utils/parse-input');
const {
  buildAiReview,
  createReviewId,
  getLimitNotices,
  recordAiReview,
} = require('../../utils/ai-behavior');

const app = getApp();

// ─── 工具函数 ────────────────────────────────────────────────

/** 时间字符串 → "8月3日 15:30"（按手机本地时间） */
function formatTime(str) {
  if (!str) return null;
  const d = new Date(str);
  if (isNaN(d.getTime())) return null;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 日期字符串 → "8月3日" */
function dateLabel(dateStr) {
  const parts = dateStr.split('-');
  return `${parseInt(parts[1])}月${parseInt(parts[2])}日`;
}

/** 拼日期+时间为本地 ISO 字符串（无时区） */
function buildLocalTime(dateStr, timeStr) {
  return `${dateStr}T${timeStr}:00`;
}

/** 从 AI 返回的 item 构建 UI 状态 */
function enrichItem(item, index) {
  // 统一成本地墙上时间，后续展示/编辑/入库都用它
  const normalizedTime = toLocalWall(item.time);
  const display = formatTime(normalizedTime);
  const hasTime = !!(normalizedTime && display && display.includes(':'));
  const parts = hasTime ? display.split(' ') : [display];
  const originalIconName = item.icon_name || item.iconName || null;
  return {
    ...item,
    time: normalizedTime,
    timeDisplay: display,
    _hasTime: hasTime,
    _datePart: parts[0] || '',
    _timePart: parts[1] || '',
    iconName: item.icon_name || null,
    iconEmoji: item.icon_name ? null : (item.emoji || '📋'),
    _editDate: normalizedTime ? normalizedTime.slice(0, 10) : '',
    _editTime: normalizedTime ? normalizedTime.slice(11, 16) : '',
    status: 'pending',
    _isAiSuggestion: true,
    _suggestionIndex: index,
    _originalContent: String(item.content || '').trim(),
    _originalTime: normalizedTime,
    _originalHasTime: hasTime,
    _originalIconName: originalIconName,
    _originalSceneId: resolveSceneId(item.scene, app.globalData.presetScenes),
    _edited: false,
    _translateX: 0,
    _transition: 'none',
    _swipeDir: '',
  };
}

// ─── 常量 ────────────────────────────────────────────────────

const SWIPE_THRESHOLD = 80;     // 滑动触发阈值（px）
const SWIPE_MAX_OFFSET = 200;   // 最大偏移
const DEFAULT_ICON = 'pencil';  // 手动添加条目的默认图标

// ─── 添加栏重置状态 ──────────────────────────────────────────

const ADD_RESET = {
  addInputText: '',
  addTime: null,
  addTimeDisplay: '',
  addTimeDate: '',
  addTimeTime: '',
  _addHasTime: false,
  addDatePart: '',
  addTimePart: '',
};

// ══════════════════════════════════════════════════════════════
// 页面
// ══════════════════════════════════════════════════════════════

Page({
  data: {
    source: 'text',
    rawText: '',
    items: [],
    totalCount: 0,
    parsing: false,
    parseError: false,
    limitNotices: [],
    showSheet: false,
    editingIndex: -1,
    statusBarHeight: 0,
    ...ADD_RESET,
  },

  // =========================================================================
  // 生命周期
  // =========================================================================

  onLoad() {
    const sysInfo = wx.getSystemInfoSync();
    this._statusBarHeight = sysInfo.statusBarHeight;
    this._reviewId = '';

    // 场景上下文快照：提交时用它覆盖 AI 的场景判断
    this._currentScene = app.globalData.currentScene;

    // 场景空状态 → ai-result 走 redirectTo，用 globalData 传数据
    const pending = app.globalData.pendingParse;
    if (pending) {
      app.globalData.pendingParse = null;
      this._applyData(pending);
      return;
    }

    // 文字输入页走 eventChannel
    const channel = this.getOpenerEventChannel();
    if (channel && typeof channel.on === 'function') {
      channel.on('transferData', (data) => this._applyData(data));
    }
  },

  onUnload() {
    // 页面已离开时不要再执行延迟跳转
    clearTimeout(this._navTimer);
    this._voiceParseToken = (this._voiceParseToken || 0) + 1;
  },

  /** 把解析结果写入页面数据（两个来源共用） */
  _applyData(data) {
    const items = (data.items || []).map(enrichItem);
    const meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
    if (data.parseOnLoad !== true) this._reviewId = createReviewId();
    this.setData({
      source: data.source || 'text',
      rawText: data.rawText || '',
      items,
      totalCount: items.length,
      parsing: data.parseOnLoad === true,
      parseError: false,
      limitNotices: data.parseOnLoad === true ? [] : getLimitNotices(meta),
      statusBarHeight: this._statusBarHeight,
    });

    if (data.parseOnLoad === true && data.rawText) {
      this._parseVoiceText(data.rawText);
    }
  },

  async _parseVoiceText(rawText) {
    const token = (this._voiceParseToken || 0) + 1;
    this._voiceParseToken = token;
    this.setData({ parsing: true, parseError: false });

    try {
      const parsed = await parseText(rawText, { source: 'voice' });
      if (token !== this._voiceParseToken) return;

      if (!parsed.items.length) {
        throw new Error('没理解出待办，换个说法试试');
      }

      const items = parsed.items.map(enrichItem);
      this._reviewId = createReviewId();
      this.setData({
        items,
        totalCount: items.length,
        parsing: false,
        parseError: false,
        limitNotices: getLimitNotices(parsed.meta),
      });
    } catch (err) {
      if (token !== this._voiceParseToken) return;
      console.error('[Jott] 语音结果页解析失败:', err);
      this.setData({
        items: [],
        totalCount: 0,
        parsing: false,
        parseError: true,
        limitNotices: [],
      });
      wx.showToast({
        title: err.message || 'AI 解析失败，请重试',
        icon: 'none',
      });
    }
  },

  onRetryVoiceParse() {
    if (this.data.parsing || !this.data.rawText) return;
    this._parseVoiceText(this.data.rawText);
  },

  // =========================================================================
  // 滑动交互（左滑=移除）
  // =========================================================================

  onTouchStart(e) {
    this._sx = e.touches[0].clientX;
  },

  onTouchMove(e) {
    if (this._sx == null) return;
    const dx = e.touches[0].clientX - this._sx;
    if (dx > 10) return;  // 只响应左滑
    const idx = e.currentTarget.dataset.index;
    this.setData({
      [`items[${idx}]._translateX`]: Math.max(dx, -SWIPE_MAX_OFFSET),
      [`items[${idx}]._transition`]: 'none',
      [`items[${idx}]._swipeDir`]: dx < -20 ? 'left' : '',
    });
  },

  onTouchEnd(e) {
    if (this._sx == null) return;
    const idx = e.currentTarget.dataset.index;
    const dx = e.changedTouches[0].clientX - this._sx;
    this._sx = null;

    const item = this.data.items[idx];
    if (!item || item.status !== 'pending') return;

    if (dx < -SWIPE_THRESHOLD) {
      this._reject(idx);
    } else {
      this._snapBack(idx);
    }
  },

  /** 标记移除 + 更新计数 */
  _reject(idx) {
    const key = `items[${idx}]`;
    const newCount = this.data.items.filter(i => i.status !== 'rejected').length - 1;
    this.setData({
      [`${key}.status`]: 'rejected',
      [`${key}._translateX`]: 0,
      [`${key}._transition`]: 'transform 0.3s ease',
      [`${key}._swipeDir`]: '',
      totalCount: Math.max(newCount, 0),
    });
  },

  /** 弹回原位 */
  _snapBack(idx) {
    this.setData({
      [`items[${idx}]._translateX`]: 0,
      [`items[${idx}]._transition`]: 'transform 0.3s ease',
      [`items[${idx}]._swipeDir`]: '',
    });
  },

  /** 撤回移除 */
  onUndoReject(e) {
    const idx = e.currentTarget.dataset.index;
    this.setData({ [`items[${idx}].status`]: 'pending' });
    this.setData({ totalCount: this.data.items.filter(i => i.status === 'pending').length });
  },

  // =========================================================================
  // 编辑（点击卡片即编辑，无"修改"按钮）
  // =========================================================================

  onStartEditText(e) {
    this.setData({ editingIndex: e.currentTarget.dataset.index });
  },

  onEditItemContent(e) {
    this.setData({ [`items[${e.currentTarget.dataset.index}].content`]: e.detail.value });
  },

  onFinishEditItem(e) {
    const datasetIndex = e && e.currentTarget && e.currentTarget.dataset
      ? e.currentTarget.dataset.index
      : -1;
    const idx = Number.isInteger(Number(datasetIndex)) && Number(datasetIndex) >= 0
      ? Number(datasetIndex)
      : this.data.editingIndex;
    const item = this.data.items[idx];
    const patch = { editingIndex: -1 };
    if (item) {
      const content = String(item.content || '').trim();
      const edited = item._edited === true
        || content !== String(item._originalContent || '');
      patch[`items[${idx}].content`] = content;
      patch[`items[${idx}]._edited`] = edited;
    }
    this.setData(patch);
  },

  /** 编辑日期 */
  onEditDateChange(e) {
    const idx = e.currentTarget.dataset.index;
    const dateStr = e.detail.value;
    const label = dateLabel(dateStr);
    const item = this.data.items[idx];
    const tp = item._editTime || '';
    const display = tp ? `${label} ${tp}` : label;
    const patch = {
      [`items[${idx}].timeDisplay`]: display,
      [`items[${idx}]._datePart`]: label,
      [`items[${idx}]._editDate`]: dateStr,
      [`items[${idx}]._edited`]: true,
    };
    // 已有时间时，改日期必须同步 time，否则入库还是旧日期
    if (item._hasTime && tp) {
      const local = buildLocalTime(dateStr, tp);
      const parts = display.split(' ');
      patch[`items[${idx}].time`] = local;
      patch[`items[${idx}]._datePart`] = parts[0];
      patch[`items[${idx}]._timePart`] = parts[1];
    }
    this.setData(patch);
  },

  /** 编辑时间（保留已有日期，或默认今天） */
  onEditTimeChange(e) {
    const idx = e.currentTarget.dataset.index;
    const timeStr = e.detail.value;
    const item = this.data.items[idx];
    const dateStr = item._editDate || toDateInput(new Date());
    const local = buildLocalTime(dateStr, timeStr);
    const display = formatTime(local);
    const parts = display.split(' ');
    this.setData({
      [`items[${idx}].time`]: local,
      [`items[${idx}].timeDisplay`]: display,
      [`items[${idx}]._datePart`]: parts[0],
      [`items[${idx}]._timePart`]: parts[1],
      [`items[${idx}]._editTime`]: timeStr,
      [`items[${idx}]._hasTime`]: true,
      [`items[${idx}]._edited`]: true,
    });
  },

  // =========================================================================
  // 底部抽屉菜单
  // =========================================================================

  onOpenSheet()  { this.setData({ showSheet: true }); },
  onCloseSheet() { this.setData({ showSheet: false }); },
  onStopPropagation() {},

  onClearAll() {
    const items = this.data.items.map(i => ({ ...i, status: 'rejected' }));
    this.setData({ items, totalCount: 0, showSheet: false });
  },

  onRecognitionSettings() {
    this.setData({ showSheet: false });
    wx.showToast({ title: '识别设置即将上线', icon: 'none' });
  },

  // =========================================================================
  // 内联添加事项
  // =========================================================================

  onAddInputChange(e) {
    this.setData({ addInputText: e.detail.value });
  },

  onAddDateChange(e) {
    const dateStr = e.detail.value;
    const label = dateLabel(dateStr);
    const tp = this.data.addTimeTime;
    const display = tp ? `${label} ${tp}` : label;
    const patch = {
      addTimeDate: dateStr,
      addTimeDisplay: display,
      addDatePart: label,
    };
    // 先选时间再改日期时，同步 addTime
    if (tp) {
      patch.addTime = buildLocalTime(dateStr, tp);
      patch.addTimePart = tp;
    }
    this.setData(patch);
  },

  onAddTimeOnlyChange(e) {
    const timeStr = e.detail.value;
    const dateStr = this.data.addTimeDate || toDateInput(new Date());
    const local = buildLocalTime(dateStr, timeStr);
    const display = formatTime(local);
    const parts = display.split(' ');
    this.setData({
      addTimeTime: timeStr,
      addTimeDate: dateStr,
      addTime: local,
      addTimeDisplay: display,
      addDatePart: parts[0],
      addTimePart: parts[1],
      _addHasTime: true,
    });
  },

  /** 确认添加一条（回车或点✓） */
  onConfirmAddItem() {
    const text = this.data.addInputText.trim();
    if (!text) return;

    const item = {
      content: text,
      _manual: true,
      _isAiSuggestion: false,
      _suggestionIndex: -1,
      _edited: false,
      time: this.data.addTime || null,
      timeDisplay: this.data.addTimeDisplay || '',
      scene: null,
      iconName: DEFAULT_ICON,
      emoji: '📋',
      _hasTime: this.data._addHasTime || false,
      _datePart: this.data._addHasTime ? (this.data.addTimeDisplay || '').split(' ')[0] : '',
      _timePart: this.data._addHasTime ? (this.data.addTimeDisplay || '').split(' ')[1] : '',
      _editDate: this.data.addTimeDate || '',
      _editTime: this.data.addTimeTime || '',
      status: 'pending',
      _translateX: 0,
      _transition: 'none',
      _swipeDir: '',
    };

    const items = [...this.data.items, item];
    const pending = items.filter(i => i.status !== 'rejected');
    this.setData({ items, totalCount: pending.length, ...ADD_RESET });
  },

  // =========================================================================
  // 确认入库
  // =========================================================================

  async onConfirmAll() {
    const kept = this.data.items.filter(i => i.status !== 'rejected');
    const scene = this._currentScene;
    const review = buildAiReview({
      reviewId: this._reviewId || createReviewId(),
      source: this.data.source,
      sceneId: scene ? scene.sceneId : null,
      items: this.data.items,
    });
    if (!kept.length) {
      if (review.shown > 0) recordAiReview(review);
      wx.showToast({ title: '没有要添加的事项', icon: 'none' });
      return;
    }

    wx.showLoading({ title: '添加中...', mask: true });
    try {
      const presetScenes = app.globalData.presetScenes;

      const res = await wx.cloud.callFunction({
        name: 'taskCrud',
        data: {
          action: 'batchAdd',
          tasks: kept.map(t => ({
            content: t.content,
            icon_name: t.icon_name || t.iconName || null,
            emoji: t.emoji || t.iconEmoji || null,
            remind_at: t.time ? toAbsoluteIso(t.time) : null,
            // 场景流程下用当前场景覆盖 AI 的判断
            scene_id: scene ? scene.sceneId : resolveSceneId(t.scene, presetScenes),
            list_id: scene ? scene.listId : null,
            created_by: t._manual ? 'user' : 'ai_suggest',
          })),
        },
      });
      wx.hideLoading();

      if (res.result && res.result.success) {
        if (review.shown > 0) recordAiReview(review);
        wx.showToast({ title: `已添加 ${kept.length} 项`, icon: 'success' });

        // 建清单链路：redirectTo 直接用 checklist 替换当前页
        const redirectUrl = scene && scene.flow === 'create'
          ? `/pages/scene-checklist/index?sceneId=${scene.sceneId}`
            + `&sceneName=${encodeURIComponent(scene.name)}`
            + `&sceneIcon=${encodeURIComponent(scene.icon)}`
          : null;

        this._navTimer = setTimeout(() => {
          app.globalData.currentScene = null;
          if (redirectUrl) {
            wx.redirectTo({ url: redirectUrl });
          } else {
            wx.navigateBack({ delta: 2 });
          }
        }, 800);
      } else {
        wx.showToast({ title: '添加失败，请重试', icon: 'none' });
      }
    } catch (e) {
      wx.hideLoading();
      console.error('[Jott] batchAdd 失败:', e);
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    }
  },

  // =========================================================================
  // 导航
  // =========================================================================

  onClose() {
    wx.navigateBack();
  },
});
