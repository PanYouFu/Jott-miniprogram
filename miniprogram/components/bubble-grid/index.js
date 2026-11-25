/**
 * Jott — 气泡网格
 *
 * F4：场景清单（≤6 个 pending，粘性槽位，恢复回原槽位）
 * F5：全部待办（layout=f5，maxVisible=6，第 7 位显示「+N」溢出气泡）
 *
 * 点按真实气泡 = 完成（动画结束后抛 complete）；点「+N」抛 overflowtap。
 */
const {
  LAYOUTS,
  SLOTS,
  computeMetrics,
  assignSlots,
} = require('../../utils/bubble-layout');

const BUBBLE_RPX = 220;
const TEXT_RPX = 28;
const OVERFLOW_ID = '__overflow__';

function systemWidth() {
  try {
    const info = wx.getSystemInfoSync();
    if (info && info.windowWidth) return info.windowWidth;
  } catch (e) {
    // 取不到时用常见的 375
  }
  return 375;
}

Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  properties: {
    items: { type: Array, value: [] },
    version: { type: Number, value: 0 },
    // 0 = 不限制（F4）；>0 = 最多显示多少个普通气泡（F5 = 6）
    maxVisible: { type: Number, value: 0 },
    layout: { type: String, value: 'f4' },
  },

  data: {
    renderItems: [],
    leavingId: '',
    canvasHeight: LAYOUTS.f4.height,
  },

  observers: {
    'items, version, maxVisible, layout'(items, version, maxVisible, layout) {
      this._ensureState();

      if (version !== this._lastVersion || layout !== this._lastLayout) {
        this._lastVersion = version;
        this._lastLayout = layout;
        this._slotMap = {};
        this._free = [];
        this._render(items);
        // 版本变化通常伴随容器高度变化（分段/模式/已完成区出现），下一帧重新量
        clearTimeout(this._measureTimer);
        this._measureTimer = setTimeout(() => this._measure(), 0);
        return;
      }

      this._render(items);
    },
  },

  lifetimes: {
    attached() {
      this._ensureState();
      this._syncCanvasHeight();
      this._render(this.properties.items);
    },

    // 画布高度会被 flex 压缩，必须量出真实尺寸后再按比例摆放
    ready() {
      this._measure();
    },

    detached() {
      clearTimeout(this._timer);
      clearTimeout(this._measureTimer);
      clearTimeout(this._longPressTimer);
    },
  },

  methods: {
    _ensureState() {
      if (!this._slotMap) {
        this._slotMap = {};
        this._free = [];
        this._lastVersion = this.properties.version;
        this._lastLayout = this.properties.layout;
      }
    },

    _layoutConfig() {
      return LAYOUTS[this.properties.layout] || LAYOUTS.f4;
    },

    _syncCanvasHeight() {
      const cfg = this._layoutConfig();
      if (this.data.canvasHeight !== cfg.height) {
        this.setData({ canvasHeight: cfg.height });
      }
    },

    _measure() {
      this._syncCanvasHeight();

      this.createSelectorQuery()
        .select('.bubble-canvas')
        .boundingClientRect()
        .exec((res) => {
          const rect = res && res[0];
          if (!rect || !rect.width || !rect.height) return;

          const unit = systemWidth() / 750;
          const metrics = computeMetrics(
            rect.width,
            rect.height,
            unit,
            this.properties.layout
          );
          if (!metrics.scale) return;

          this._metrics = metrics;
          this._render(this.properties.items);
        });
    },

    _render(items) {
      const metrics = this._metrics || {
        unit: systemWidth() / 750,
        scale: 1,
        offsetX: 0,
        offsetY: 0,
      };
      const { unit, scale, offsetX, offsetY } = metrics;

      const cfg = this._layoutConfig();
      const maxVisible = this.properties.maxVisible || 0;
      const recycle = this.properties.layout === 'f5';

      const all = items || [];
      const visible = maxVisible > 0 ? all.slice(0, maxVisible) : all;
      const ids = visible.map((item) => item._id);

      const slotState = assignSlots(
        ids,
        { map: this._slotMap, free: this._free },
        { maxVisible, recycle }
      );
      this._slotMap = slotState.map;
      this._free = slotState.free;

      const size = BUBBLE_RPX * scale * unit;
      const font = Math.max(22 * unit, TEXT_RPX * scale * unit);
      const pad = Math.max(10 * unit, 24 * scale * unit);
      const overflowFont = Math.max(20 * unit, 24 * scale * unit);

      const renderItems = visible.map((item) => {
        const pos = cfg.slots[this._slotMap[item._id]] || cfg.slots[0];

        return {
          ...item,
          x: (offsetX + pos.left * scale) * unit,
          y: (offsetY + pos.top * scale) * unit,
          size,
          font,
          pad,
        };
      });

      if (maxVisible > 0 && all.length > maxVisible) {
        const pos = cfg.slots[maxVisible];
        if (pos) {
          renderItems.push({
            _id: OVERFLOW_ID,
            _overflow: true,
            count: all.length - maxVisible,
            x: (offsetX + pos.left * scale) * unit,
            y: (offsetY + pos.top * scale) * unit,
            size,
            font: overflowFont,
            pad,
          });
        }
      }

      this.setData({ renderItems });
    },

    onLongPress(e) {
      const id = e.currentTarget.dataset.id;
      if (!id || id === OVERFLOW_ID || this._leaving) return;

      // 长按后抑制同一次手势的 tap，避免又触发完成
      this._longPressed = id;
      clearTimeout(this._longPressTimer);
      this._longPressTimer = setTimeout(() => {
        this._longPressed = '';
      }, 500);

      this.triggerEvent('detail', { taskId: id });
    },

    onTap(e) {
      const id = e.currentTarget.dataset.id;
      if (!id) return;

      if (this._longPressed === id) {
        this._longPressed = '';
        return;
      }

      if (id === OVERFLOW_ID) {
        const item = (this.data.renderItems || []).find((it) => it._id === OVERFLOW_ID);
        this.triggerEvent('overflowtap', { count: item ? item.count : 0 });
        return;
      }

      if (this._leaving) return;
      this._leaving = id;

      try {
        wx.vibrateShort({ type: 'light' });
      } catch (err) {
        // 部分设备不支持，忽略
      }

      this.setData({ leavingId: id });

      this._timer = setTimeout(() => {
        if (this._leaving !== id) return;
        this._leaving = null;
        this.setData({ leavingId: '' });
        this.triggerEvent('complete', { taskId: id });
      }, 300);
    },
  },
});

// 供无头自测校验槽位几何（小程序框架不读取该导出）
module.exports = { SLOTS, computeMetrics, LAYOUTS };
