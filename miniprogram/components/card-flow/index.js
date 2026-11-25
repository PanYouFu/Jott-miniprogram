/**
 * Jott — 卡片流
 *
 * 只处理 pending 项：右滑完成、左滑跳过。
 * 组件自持牌堆快照（_deck），父级完成一项导致 items 收缩时不会让 index 错位。
 * 只有 version 变化才重置牌堆。
 */
const THRESHOLD = 100;
const FLY_DURATION = 400;

Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  properties: {
    items: { type: Array, value: [] },
    version: { type: Number, value: 0 },
    doneCount: { type: Number, value: 0 },
    totalCount: { type: Number, value: 0 },
  },

  data: {
    visible: [],
    dx: 0,
    rotate: 0,
    dir: '',
    dragging: false,
    dots: [],
    position: 0,
    deckTotal: 0,
  },

  observers: {
    'items, version'(items, version) {
      this._ensureState();

      if (version !== this._lastVersion) {
        this._lastVersion = version;
        this._reset(items);
      }
    },

    'doneCount, totalCount'() {
      this._buildDots();
    },
  },

  lifetimes: {
    attached() {
      this._ensureState();
      this._reset(this.properties.items);
      this._buildDots();
    },

    detached() {
      clearTimeout(this._flyTimer);
    },
  },

  methods: {
    _ensureState() {
      if (!this._deck) {
        this._deck = [];
        this._index = 0;
        this._lastVersion = this.properties.version;
      }
    },

    _reset(items) {
      this._deck = (items || []).slice();
      this._index = 0;

      // 先关掉过渡，避免重置时从上一张的位置滑回来
      this.setData({ dragging: true, dx: 0, rotate: 0, dir: '' });
      this._render();
      setTimeout(() => this.setData({ dragging: false }), 30);
    },

    _render() {
      const visible = this._deck.slice(this._index, this._index + 3);
      const total = this._deck.length;

      this.setData({
        visible,
        deckTotal: total,
        position: total ? Math.min(this._index + 1, total) : 0,
      });
    },

    _buildDots() {
      const total = Math.min(this.properties.totalCount || 0, 20);
      const done = Math.min(this.properties.doneCount || 0, total);
      const dots = [];

      for (let i = 0; i < total; i++) {
        dots.push({ i, on: i < done });
      }

      this.setData({ dots });
    },

    onTouchStart(e) {
      if (this._animating) return;
      this._sx = e.touches[0].clientX;
      this._sy = e.touches[0].clientY;
      this._moved = false;
      this.setData({ dragging: true });
    },

    onTouchMove(e) {
      if (this._sx == null) return;

      const dx = e.touches[0].clientX - this._sx;
      const dy = e.touches[0].clientY - this._sy;

      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
        this._moved = true;
      }

      // 纵向意图更强时不动卡片
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dx) < 20) return;

      this.setData({
        dx,
        rotate: dx / 20,
        dir: dx > 20 ? 'right' : dx < -20 ? 'left' : '',
      });
    },

    onTouchEnd() {
      if (this._sx == null) return;

      const dx = this.data.dx;
      this._sx = null;
      this.setData({ dragging: false });

      if (dx > THRESHOLD) {
        this._fly('right');
      } else if (dx < -THRESHOLD) {
        this._fly('left');
      } else {
        this.setData({ dx: 0, rotate: 0, dir: '' });
      }
    },

    /** 长按顶卡 → 详情；拖动过就不算长按 */
    onLongPress() {
      if (this._moved || this._animating) return;

      const task = this._deck && this._deck[this._index];
      if (!task) return;

      this.triggerEvent('detail', { taskId: task._id });
    },

    _fly(direction) {
      if (this._animating) return;

      this._animating = true;

      if (direction === 'right') {
        try {
          wx.vibrateShort({ type: 'light' });
        } catch (err) {
          // 部分设备不支持，忽略
        }
      }

      this.setData({
        dx: direction === 'right' ? 600 : -600,
        rotate: direction === 'right' ? 45 : -45,
        dir: direction,
      });

      this._flyTimer = setTimeout(() => {
        const task = this._deck[this._index];
        this._index += 1;
        this._animating = false;

        // 关闭过渡后再换下一张，避免新卡片从屏幕外滑回
        this.setData({ dragging: true, dx: 0, rotate: 0, dir: '' });
        this._render();
        setTimeout(() => this.setData({ dragging: false }), 30);

        if (task) {
          this.triggerEvent(
            direction === 'right' ? 'complete' : 'skip',
            { taskId: task._id }
          );
        }

        if (this._index >= this._deck.length) {
          this.triggerEvent('deckend');
        }
      }, FLY_DURATION);
    },
  },
});
