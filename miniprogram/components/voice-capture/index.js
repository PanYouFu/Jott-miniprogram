/**
 * Jott — 全屏语音视觉层
 *
 * 只负责展示状态；插件、手势和业务由页面与 utils/voice.js 处理。
 */
Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  properties: {
    visible: { type: Boolean, value: false },
    state: { type: String, value: 'listening' },
    durationText: { type: String, value: '00:00' },
    reducedMotion: { type: Boolean, value: false },
  },

  methods: {
    onBlock() {},
  },
});
