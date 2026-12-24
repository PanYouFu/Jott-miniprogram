/**
 * Jott — P05a 语音记录阶段
 *
 * 只负责展示状态；插件、手势和业务由页面与 utils/voice.js 处理。
 */
const COPY = {
  requesting: {
    status: '正在准备麦克风…',
    pad: '请继续按住',
    cancel: '上滑取消',
    primary: '正在连接语音识别服务',
    secondary: '松开结束'
  },
  listening: {
    status: '正在聆听你的声音',
    pad: '松开结束',
    cancel: '上滑取消',
    primary: '松开后自动识别并整理成待办',
    secondary: '按住按钮向上滑动可取消本次记录'
  },
  cancelArmed: {
    status: '准备取消',
    pad: '松开取消',
    cancel: '松开手指，取消记录',
    primary: '松手后不会保存这段语音',
    secondary: '下移返回继续记录'
  },
  processing: {
    status: '正在整理你说的话…',
    pad: '整理中',
    cancel: '',
    primary: '稍等一下，马上帮你整理',
    secondary: ''
  }
};

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    visible: { type: Boolean, value: false },
    state: { type: String, value: 'listening' },
    durationText: { type: String, value: '00:00' },
    reducedMotion: { type: Boolean, value: false }
  },
  data: { copy: COPY.listening },
  observers: {
    state(state) {
      this.setData({ copy: COPY[state] || COPY.listening });
    }
  },
  methods: {
    onBlock() {}
  }
});
