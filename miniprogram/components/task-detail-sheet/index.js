/**
 * Jott — 待办详情浮层
 *
 * 展示态：轻点气泡完成 / 点遮罩关闭。
 * 编辑态（切片 2）：改内容与提醒时间，保存交给所在页面。
 */
const {
  toDateInput,
  toTimeInput,
  buildLocalDateTime,
} = require('../../utils/time');

Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  properties: {
    visible: { type: Boolean, value: false },
    task: { type: Object, value: {} },
    canEdit: { type: Boolean, value: false },
    canDelete: { type: Boolean, value: false },
    saving: { type: Boolean, value: false },
  },

  data: {
    leaving: false,
    mode: 'view',            // view | edit
    draftContent: '',
    draftDate: '',
    draftTime: '',
    hasTime: false,
    errorText: '',
  },

  observers: {
    'visible, task'(visible, task) {
      clearTimeout(this._timer);
      this._timer = null;
      this._closing = false;

      if (visible) {
        this._initDraft(task);
        if (this.data.leaving) this.setData({ leaving: false });
      } else if (this.data.mode !== 'view' || this.data.leaving) {
        this.setData({ mode: 'view', leaving: false, errorText: '' });
      }
    },
  },

  lifetimes: {
    detached() {
      clearTimeout(this._timer);
    },
  },

  methods: {
    _initDraft(task) {
      const item = task || {};
      const dateStr = item.remind_at ? toDateInput(item.remind_at) : '';
      const timeStr = item.remind_at ? toTimeInput(item.remind_at) : '';
      const hasTime = !!(dateStr && timeStr);

      this.setData({
        mode: 'view',
        leaving: false,
        errorText: '',
        draftContent: item.content || '',
        draftDate: dateStr,
        draftTime: timeStr,
        hasTime,
      });
    },

    onBackdrop() {
      // 编辑态先退出编辑，不直接关整个浮层
      if (this.data.mode === 'edit') {
        this.onCancel();
        return;
      }
      this._finish('close', {});
    },

    onCardTap() {
      if (this.data.mode !== 'view') return;
      if (!this.properties.task || !this.properties.task._id) return;
      this._finish('complete', { taskId: this.properties.task._id });
    },

    /** 动作区/编辑区阻止冒泡 */
    onStop() {},

    onEdit() {
      if (!this.properties.canEdit) return;
      this.setData({ mode: 'edit', errorText: '' });
    },

    onCancel() {
      this._initDraft(this.properties.task);
    },

    onContentInput(e) {
      this.setData({ draftContent: e.detail.value, errorText: '' });
    },

    onDateChange(e) {
      const date = e.detail.value;
      this.setData({
        draftDate: date,
        draftTime: this.data.draftTime || '00:00',
        hasTime: true,
        errorText: '',
      });
    },

    onTimeChange(e) {
      const time = e.detail.value;
      this.setData({
        draftDate: this.data.draftDate || toDateInput(new Date()),
        draftTime: time,
        hasTime: true,
        errorText: '',
      });
    },

    onClearTime() {
      this.setData({
        draftDate: '',
        draftTime: '',
        hasTime: false,
        errorText: '',
      });
    },

    onSave() {
      if (this.properties.saving) return;

      const content = (this.data.draftContent || '').trim();
      if (!content) {
        this.setData({ errorText: '写点什么' });
        return;
      }

      let remindAt = null;
      if (this.data.hasTime) {
        remindAt = buildLocalDateTime(this.data.draftDate, this.data.draftTime);
        if (!remindAt) {
          this.setData({ errorText: '时间不完整' });
          return;
        }
      }

      this.triggerEvent('save', {
        taskId: this.properties.task._id,
        content,
        remindAt,
      });
    },

    onDelete() {
      if (!this.properties.canDelete) return;
      if (!this.properties.task || !this.properties.task._id) return;

      this.triggerEvent('delete', { taskId: this.properties.task._id });
    },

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
