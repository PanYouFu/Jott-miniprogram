/**
 * Jott — 待办行（左滑完成）
 *
 * F5 全部待办专用。左滑超过 100px 完成；点击行不绑定动作（详情留 F6）。
 */
const THRESHOLD = 100;
const MAX_DRAG = 200;
const FLY_DURATION = 250;

Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  properties: {
    task: { type: Object, value: {} },
    disabled: { type: Boolean, value: false },
  },

  data: {
    dx: 0,
    dir: '',
    dragging: false,
    leaving: false,
  },

  lifetimes: {
    detached() {
      clearTimeout(this._timer);
      clearTimeout(this._suppressTimer);
    },
  },

  methods: {
    onTouchStart(e) {
      if (this.properties.disabled || this.data.leaving) return;

      this._sx = e.touches[0].clientX;
      this._sy = e.touches[0].clientY;
      this._horizontal = false;
      this._suppressTap = false;
      clearTimeout(this._suppressTimer);
    },

    onTouchMove(e) {
      if (this._sx == null) return;

      const dx = e.touches[0].clientX - this._sx;
      const dy = e.touches[0].clientY - this._sy;

      // 先判断意图：纵向优先时交给页面滚动
      if (!this._horizontal) {
        if (Math.abs(dy) > Math.abs(dx) && Math.abs(dx) < 12) return;
        if (Math.abs(dx) <= 12 || Math.abs(dx) <= Math.abs(dy)) return;
        this._horizontal = true;
        this.setData({ dragging: true });
      }

      // 只允许左滑
      const next = Math.min(0, Math.max(-MAX_DRAG, dx));
      this.setData({
        dx: next,
        dir: next < -20 ? 'left' : '',
      });
    },

    onTouchEnd() {
      if (this._sx == null) return;

      this._sx = null;
      this._sy = null;
      const dx = this.data.dx;
      const horizontal = this._horizontal;
      this._horizontal = false;

      if (!horizontal) return;

      // 滑动结束后抑制随后的 tap，避免误开详情
      this._suppressTapFor(350);

      if (dx <= -THRESHOLD) {
        this._fly();
      } else {
        this.setData({ dragging: false, dx: 0, dir: '' });
      }
    },

    /** 手势被页面滚动/系统中断接管：只回弹，绝不完成 */
    onTouchCancel() {
      this._sx = null;
      this._sy = null;
      this._horizontal = false;
      this._suppressTapFor(300);

      if (this.data.dx !== 0 || this.data.dragging) {
        this.setData({ dragging: false, dx: 0, dir: '' });
      }
    },

    onTap() {
      if (this._suppressTap || this.data.leaving || this.properties.disabled) return;

      this.triggerEvent('detail', { taskId: this.properties.task._id });
    },

    onLongPress() {
      if (this.properties.disabled || this.data.leaving || this._horizontal) return;

      this._suppressTapFor(500);
      this.triggerEvent('detail', { taskId: this.properties.task._id });
    },

    _suppressTapFor(ms) {
      this._suppressTap = true;
      clearTimeout(this._suppressTimer);
      this._suppressTimer = setTimeout(() => {
        this._suppressTap = false;
      }, ms);
    },

    _fly() {
      if (this._animating) return;
      this._animating = true;

      try {
        wx.vibrateShort({ type: 'light' });
      } catch (e) {
        // 部分设备不支持，忽略
      }

      this.setData({ dragging: false, leaving: true, dx: -400 });

      this._timer = setTimeout(() => {
        this.triggerEvent('complete', { taskId: this.properties.task._id });
      }, FLY_DURATION);
    },
  },
});
