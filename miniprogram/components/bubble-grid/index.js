/**
 * Jott — 气泡网格
 *
 * 只展示 pending 项。点按 = 完成（动画结束后抛 complete 事件）。
 * 槽位在本次会话内固定：完成释放的是「映射」而不是位置，恢复时回到原槽位。
 */
/**
 * 槽位坐标（rpx）
 *
 * 画布 = 670rpx 宽（750 - 左右各 40rpx padding）× 900rpx 高；气泡直径 220rpx。
 * 坐标按「圆心距 ≥ 240rpx」手算，留出悬浮动画 ±10rpx 的余量，保证任何两项都不重叠。
 * 顺序即分配顺序：前 5 个是默认气泡模式的主布局，6–8 供手动切气泡时补充。
 */
const SLOTS = [
  { top: 40, left: 20 },    // 1 左上（略低）
  { top: 10, left: 420 },   // 2 右上（略高）
  { top: 290, left: 60 },   // 3 中左
  { top: 350, left: 450 },  // 4 中右（略低，制造斜向节奏）
  { top: 590, left: 210 },  // 5 下中偏左
  { top: 590, left: 450 },  // 6 下右
];

// 槽位坐标的设计画布尺寸（rpx），运行时按实际容器等比缩放
const DESIGN_W = 670;
const DESIGN_H = 900;
const BUBBLE_RPX = 220;
const TEXT_RPX = 28;

function systemWidth() {
  try {
    const info = wx.getSystemInfoSync();
    if (info && info.windowWidth) return info.windowWidth;
  } catch (e) {
    // 取不到时用常见的 375
  }
  return 375;
}

/** 按画布真实尺寸等比缩放设计稿坐标 */
function computeMetrics(width, height, unit) {
  const wRpx = width / unit;
  const hRpx = height / unit;
  const scale = Math.min(wRpx / DESIGN_W, hRpx / DESIGN_H, 1);

  return {
    unit,
    scale,
    offsetX: (wRpx - DESIGN_W * scale) / 2,
    offsetY: (hRpx - DESIGN_H * scale) / 2,
  };
}

Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  properties: {
    items: { type: Array, value: [] },
    version: { type: Number, value: 0 },
  },

  data: {
    renderItems: [],
    leavingId: '',
  },

  observers: {
    'items, version'(items, version) {
      this._ensureState();

      if (version !== this._lastVersion) {
        this._lastVersion = version;
        this._slotMap = {};
        this._free = SLOTS.map((_, i) => i);
      }

      this._render(items);
    },
  },

  lifetimes: {
    attached() {
      this._ensureState();
      this._render(this.properties.items);
    },

    // 画布高度会被 flex 压缩，必须量出真实尺寸后再按比例摆放
    ready() {
      this._measure();
    },

    detached() {
      clearTimeout(this._timer);
    },
  },

  methods: {
    _ensureState() {
      if (!this._slotMap) {
        this._slotMap = {};
        this._free = SLOTS.map((_, i) => i);
        this._lastVersion = this.properties.version;
      }
    },

    _measure() {
      this.createSelectorQuery()
        .select('.bubble-canvas')
        .boundingClientRect()
        .exec((res) => {
          const rect = res && res[0];
          if (!rect || !rect.width || !rect.height) return;

          const unit = systemWidth() / 750;
          const metrics = computeMetrics(rect.width, rect.height, unit);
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

      const size = BUBBLE_RPX * scale * unit;
      const font = Math.max(22 * unit, TEXT_RPX * scale * unit);
      const pad = Math.max(10 * unit, 24 * scale * unit);

      const renderItems = (items || []).map((item) => {
        let slot = this._slotMap[item._id];

        if (slot === undefined) {
          slot = this._free.shift();
          if (slot === undefined) slot = 0; // 超过槽位数的兜底
          this._slotMap[item._id] = slot;
        }

        const pos = SLOTS[slot];

        return {
          ...item,
          slot,
          x: (offsetX + pos.left * scale) * unit,
          y: (offsetY + pos.top * scale) * unit,
          size,
          font,
          pad,
        };
      });

      this.setData({ renderItems });
    },

    onTap(e) {
      const id = e.currentTarget.dataset.id;
      if (!id || this._leaving) return;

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
module.exports = { SLOTS, computeMetrics };
