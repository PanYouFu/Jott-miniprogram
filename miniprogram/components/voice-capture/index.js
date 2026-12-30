/**
 * Jott — P05a 语音记录阶段
 *
 * 只负责展示状态；插件、手势和业务由页面与 utils/voice.js 处理。
 */
const SPEAK_COPY = {
  status: '按住说话',
  pad: '松手结束',
  cancel: '上滑取消',
  primary: '松手后自动识别并整理',
  secondary: ''
};

const COPY = {
  waiting: {
    status: '正在准备麦克风…',
    pad: '请继续按住',
    cancel: '上滑取消',
    primary: '',
    secondary: ''
  },
  requesting: SPEAK_COPY,
  listening: SPEAK_COPY,
  cancelArmed: {
    status: '准备取消',
    pad: '松开取消',
    cancel: '松开手指，取消记录',
    primary: '松手后不会保存这段语音',
    secondary: '下移返回继续记录'
  },
  processing: {
    status: '正在识别语音…',
    pad: '识别中',
    cancel: '',
    primary: '正在把语音转成文字',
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
