/**
 * Jott — 提醒设置底部弹窗（F7 1A）
 *
 * 只负责本地草稿与校验；授权、云函数保存由所在页面处理。
 * 事件：close / save({enabled, times}) / test
 */
const {
  SLOT_LABELS,
  SLOT_HINTS,
  normalizeTimes,
  validateTimes,
  hasEnabledSlot,
} = require('../../utils/reminder');

Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  properties: {
    visible: { type: Boolean, value: false },
    settings: { type: Object, value: {} },
    saving: { type: Boolean, value: false },
    showTest: { type: Boolean, value: true },
  },

  data: {
    draftEnabled: false,
    draftTimes: [],
    errorText: '',
  },

  observers: {
    'visible, settings'(visible, settings) {
      if (!visible) return;
      this._initDraft(settings);
    },
  },

  methods: {
    _initDraft(settings) {
      const source = settings || {};
      const times = normalizeTimes(source.times).map((item) => ({
        ...item,
        label: SLOT_LABELS[item.key] || item.key,
        hint: SLOT_HINTS[item.key] || '',
      }));

      this.setData({
        draftEnabled: source.enabled === true,
        draftTimes: times,
        errorText: '',
      });
    },

    onStop() {},

    onBackdrop() {
      this.onClose();
    },

    onClose() {
      if (this.properties.saving) return;
      this.triggerEvent('close', {});
    },

    onToggleEnabled(e) {
      this.setData({
        draftEnabled: e.detail.value === true,
        errorText: '',
      });
    },

    onToggleSlot(e) {
      if (!this.data.draftEnabled) return;
      const key = e.currentTarget.dataset.key;
      const times = this.data.draftTimes.map((item) =>
        item.key === key ? { ...item, enabled: e.detail.value === true } : item
      );
      this.setData({ draftTimes: times, errorText: '' });
    },

    onTimeChange(e) {
      const key = e.currentTarget.dataset.key;
      const time = e.detail.value;
      const times = this.data.draftTimes.map((item) =>
        item.key === key ? { ...item, time } : item
      );
      this.setData({ draftTimes: times, errorText: '' });
    },

    onSave() {
      if (this.properties.saving) return;

      const times = this.data.draftTimes.map((item) => ({
        key: item.key,
        time: item.time,
        enabled: item.enabled,
      }));

      const check = validateTimes(times);
      if (!check.ok) {
        this.setData({ errorText: check.error });
        wx.showToast({ title: check.error, icon: 'none' });
        return;
      }

      if (this.data.draftEnabled && !hasEnabledSlot(times)) {
        this.setData({ errorText: '至少开启一档' });
        wx.showToast({ title: '至少开启一档', icon: 'none' });
        return;
      }

      this.triggerEvent('save', {
        enabled: this.data.draftEnabled,
        times,
      });
    },

    onTest() {
      if (this.properties.saving) return;
      this.triggerEvent('test', {});
    },
  },
});
