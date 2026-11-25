/**
 * Jott — 待办详情浮层（切片 1：展示态）
 *
 * 只负责展示与「轻点气泡完成 / 点遮罩关闭」；云写入与页面状态由所在页面处理。
 */
Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  properties: {
    visible: { type: Boolean, value: false },
    task: { type: Object, value: {} },
  },

  data: {
    leaving: false,
  },

  observers: {
    'visible, task'(visible) {
      clearTimeout(this._timer);
      this._timer = null;
      this._closing = false;

      if (this.data.leaving) {
        this.setData({ leaving: false });
      }
    },
  },

  lifetimes: {
    detached() {
      clearTimeout(this._timer);
    },
  },

  methods: {
    onBackdrop() {
      this._finish('close', {});
    },

    onCardTap() {
      if (!this.properties.task || !this.properties.task._id) return;
      this._finish('complete', { taskId: this.properties.task._id });
    },

    /** 动作区/编辑区阻止冒泡（切片 2/3 使用） */
    onStop() {},

    _finish(name, detail) {
      if (this._closing || !this.properties.visible) return;
      this._closing = true;

      this.setData({ leaving: true });
      this._timer = setTimeout(() => {
        this.triggerEvent(name, detail);
      }, 160);
    },
  },
});
