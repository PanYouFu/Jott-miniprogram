/**
 * F3 语音输入 — 无头自测
 *
 * 运行：node scripts/check-f3.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

async function okAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function makeManager(options = {}) {
  const manager = {
    onStart: null,
    onStop: null,
    onError: null,
    onRecognize: null,
    options: null,
    startCalls: 0,
    stopCalls: 0,
    start(settings) {
      this.startCalls += 1;
      this.options = settings;
      if (options.autoStart !== false && this.onStart) this.onStart({ msg: 'Ok' });
    },
    stop() {
      this.stopCalls += 1;
      if (options.autoStop !== false && this.onStop) {
        this.onStop({
          duration: options.duration === undefined ? 1200 : options.duration,
          result: options.result === undefined ? '明天买牛奶' : options.result,
        });
      }
    },
  };
  if (options.noPartial) delete manager.onRecognize;
  return manager;
}

async function main() {
  global.wx = {
    vibrateShort: () => {},
    cloud: {
      callFunction: null,
    },
  };

  const voice = require(path.join(ROOT, 'miniprogram/utils/voice.js'));
  const createVoiceSession = voice.createVoiceSession;
  voice.createVoiceSession = (callbacks, options = {}) => createVoiceSession(callbacks, {
    stopGraceMs: 0,
    ...options,
  });

  console.log('[check-f3] voice adapter');

  ok('formatDuration', () => {
    assert.strictEqual(voice.formatDuration(0), '00:00');
    assert.strictEqual(voice.formatDuration(1250), '00:01');
    assert.strictEqual(voice.formatDuration(61000), '01:01');
  });

  ok('插件不可用时返回标准错误', () => {
    global.requirePlugin = undefined;
    let error = null;
    const session = voice.createVoiceSession({
      onError: (value) => { error = value; },
    });
    assert.strictEqual(session.start(), false);
    assert.strictEqual(error.code, 'PLUGIN_UNAVAILABLE');
  });

  await okAsync('正常开始录音并传递 60 秒参数', async () => {
    const manager = makeManager();
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    const states = [];
    const session = voice.createVoiceSession({
      onState: (state) => states.push(state.state),
    });

    assert.strictEqual(session.start(), true);
    assert.deepStrictEqual(manager.options, {
      duration: 60000,
      lang: 'zh_CN',
    });
    assert.ok(states.includes('listening'));
    assert.strictEqual(states[0], 'listening');
    session.destroy();
  });

  await okAsync('onStart 前松手排队停止，启动后立即收尾', async () => {
    const manager = makeManager({ autoStart: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let finalResult = null;
    const session = voice.createVoiceSession({
      onFinal: (value) => { finalResult = value; },
    });
    session.start();
    session.stop();
    assert.strictEqual(session.getState(), 'processing');
    assert.strictEqual(manager.stopCalls, 0);

    manager.onStart({ msg: 'Ok' });
    assert.strictEqual(manager.stopCalls, 1);
    assert.strictEqual(finalResult.text, '明天买牛奶');
    session.destroy();
  });

  await okAsync('启动超时后迟到的 onStart 仍会释放麦克风', async () => {
    const manager = makeManager({ autoStart: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let error = null;
    const session = voice.createVoiceSession({
      onError: (value) => { error = value; },
    }, {
      partialFallbackMs: 20,
      processingTimeoutMs: 40,
    });

    session.start();
    session.stop();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.strictEqual(error.code, 'TIMEOUT');

    session.reset();
    manager.onStart({ msg: 'Ok' });
    assert.strictEqual(manager.stopCalls, 1);
    assert.strictEqual(session.getState(), 'idle');
    session.destroy();
  });

  await okAsync('启动前取消也会在迟到 onStart 后释放麦克风', async () => {
    const manager = makeManager({ autoStart: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let canceled = false;
    const session = voice.createVoiceSession({
      onCancel: () => { canceled = true; },
    });

    session.start();
    session.cancel('gesture');
    assert.strictEqual(canceled, true);
    assert.strictEqual(manager.stopCalls, 0);

    manager.onStart({ msg: 'Ok' });
    assert.strictEqual(manager.stopCalls, 1);
    session.destroy();
  });

  await okAsync('取消后立即再录会排队启动而不是报忙', async () => {
    const manager = makeManager({ autoStart: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let error = null;
    const session = voice.createVoiceSession({
      onError: (value) => { error = value; },
    }, {
      pendingCleanupMs: 20,
      deferredStartMs: 10,
    });

    session.start();
    session.cancel('gesture');
    assert.strictEqual(session.start(), true);
    assert.strictEqual(session.getState(), 'requesting');
    assert.strictEqual(error, null);

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.strictEqual(manager.startCalls, 2);
    assert.strictEqual(session.getState(), 'listening');
    assert.strictEqual(error, null);
    session.destroy();
  });

  await okAsync('-30012 停止竞态不向用户报错', async () => {
    const manager = makeManager({ autoStart: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let error = null;
    const states = [];
    const session = voice.createVoiceSession({
      onError: (value) => { error = value; },
      onState: (state) => states.push(state.state),
    });
    session.start();
    manager.onError({ retcode: -30012, msg: 'no active task' });
    assert.strictEqual(error, null);
    assert.strictEqual(session.getState(), 'idle');
    assert.strictEqual(states[states.length - 1], 'idle');
    session.destroy();
  });

  await okAsync('requesting 状态下重复 start 返回 BUSY 且不重复调用插件', async () => {
    const manager = makeManager({ autoStart: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let error = null;
    const session = voice.createVoiceSession({
      onError: (value) => { error = value; },
    });
    session.start();
    assert.strictEqual(session.start(), false);
    assert.strictEqual(error.code, 'BUSY');
    assert.strictEqual(manager.startCalls, 1);
    session.destroy();
  });

  await okAsync('第二次启动遇到 -30011 时自动清理并重试', async () => {
    const manager = makeManager({ autoStart: false });
    manager.start = function start(settings) {
      this.startCalls += 1;
      this.options = settings;
      if (this.startCalls === 1) {
        if (this.onError) this.onError({ retcode: -30011, msg: 'busy' });
        return;
      }
      if (this.onStart) this.onStart({ msg: 'Ok' });
    };
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let error = null;
    const session = voice.createVoiceSession({
      onError: (value) => { error = value; },
    }, {
      busyRetryDelaysMs: [10],
    });

    session.start();
    assert.strictEqual(session.getState(), 'requesting');
    assert.strictEqual(error, null);
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.strictEqual(manager.startCalls, 2);
    assert.strictEqual(manager.stopCalls, 1);
    assert.strictEqual(session.getState(), 'listening');
    session.destroy();
  });

  await okAsync('中间识别结果写入 partialText', async () => {
    const manager = makeManager();
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    const states = [];
    const session = voice.createVoiceSession({
      onState: (state) => states.push(state),
    });
    session.start();
    manager.onRecognize({ result: '明天下午' });
    assert.strictEqual(states[states.length - 1].partialText, '明天下午');
    session.destroy();
  });

  await okAsync('上滑超过阈值进入 cancelArmed，取消后迟到结果被忽略', async () => {
    const manager = makeManager({ result: '不应提交', autoStart: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let finalText = null;
    let canceled = false;
    const states = [];
    const session = voice.createVoiceSession({
      onState: (state) => states.push(state.state),
      onFinal: (result) => { finalText = result.text; },
      onCancel: () => { canceled = true; },
    });

    session.touchStart({ touches: [{ clientY: 500 }] }, { cancelPx: 40 });
    session.start();
    session.touchMove({ touches: [{ clientY: 450 }] });
    assert.strictEqual(session.getState(), 'cancelArmed');
    session.touchEnd();

    assert.strictEqual(canceled, true);
    assert.strictEqual(session.getState(), 'idle');
    assert.strictEqual(finalText, null);
    assert.ok(states.includes('cancelArmed'));

    manager.onStart({ msg: 'Ok' });
    assert.strictEqual(manager.stopCalls, 1);
    session.destroy();
  });

  await okAsync('录音过短返回 TOO_SHORT', async () => {
    const manager = makeManager({ duration: 300, result: '太短' });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let error = null;
    const session = voice.createVoiceSession({
      onError: (value) => { error = value; },
    });
    session.start();
    session.stop();
    assert.strictEqual(error.code, 'TOO_SHORT');
    assert.strictEqual(manager.stopCalls, 1);
    session.destroy();
  });

  await okAsync('空识别结果返回 EMPTY_RESULT', async () => {
    const manager = makeManager({ duration: 1000, result: '   ' });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let error = null;
    const session = voice.createVoiceSession({
      onError: (value) => { error = value; },
    });
    session.start();
    session.stop();
    assert.strictEqual(error.code, 'EMPTY_RESULT');
    session.destroy();
  });

  await okAsync('有效结果触发 onFinal', async () => {
    const manager = makeManager({ duration: 1600, result: '关空调，带钥匙' });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let finalResult = null;
    const session = voice.createVoiceSession({
      onFinal: (value) => { finalResult = value; },
    });
    session.start();
    session.stop();
    assert.strictEqual(finalResult.text, '关空调，带钥匙');
    assert.strictEqual(finalResult.provider, 'wechat_si');
    session.destroy();
  });

  await okAsync('松手后保留短暂收尾时间，接住最后几个字', async () => {
    const manager = makeManager({ result: '' });
    global.requirePlugin = () => ({ getRecordRecognitionManager: () => manager });
    let finalResult = null;
    const session = voice.createVoiceSession({
      onFinal: (value) => { finalResult = value; },
    }, { stopGraceMs: 30, partialFallbackMs: 100, processingTimeoutMs: 300 });
    session.start();
    manager.onRecognize({ result: '明天带伞' });
    session.stop();
    assert.strictEqual(manager.stopCalls, 0, '松手后尚未截断音频');
    manager.onRecognize({ result: '明天带伞别忘了' });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.strictEqual(manager.stopCalls, 1);
    assert.strictEqual(finalResult.text, '明天带伞别忘了');
    session.destroy();
  });

  await okAsync('最终结果比中间结果短时保留完整的尾句', async () => {
    const manager = makeManager({ autoStop: false });
    global.requirePlugin = () => ({ getRecordRecognitionManager: () => manager });
    let finalResult = null;
    const session = voice.createVoiceSession({ onFinal: value => { finalResult = value; } });
    session.start();
    manager.onRecognize({ result: '明天带伞别忘了' });
    session.stop();
    manager.onStop({ duration: 1200, result: '明天带伞。' });
    assert.strictEqual(finalResult.text, '明天带伞别忘了');
    session.destroy();
  });

  await okAsync('停止回调延迟时使用最新中间文字兜底', async () => {
    const manager = makeManager({ autoStop: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let finalResult = null;
    const session = voice.createVoiceSession({
      onFinal: (value) => { finalResult = value; },
    }, {
      partialFallbackMs: 20,
      processingTimeoutMs: 100,
    });

    session.start();
    manager.onRecognize({ result: '明天下午取快递' });
    session.stop();
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.strictEqual(finalResult.text, '明天下午取快递');
    assert.strictEqual(finalResult.partialFallback, true);
    session.destroy();
  });

  await okAsync('没有最终结果和中间文字时超时退出处理态', async () => {
    const manager = makeManager({ autoStop: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    let error = null;
    const session = voice.createVoiceSession({
      onError: (value) => { error = value; },
    }, {
      partialFallbackMs: 20,
      processingTimeoutMs: 40,
    });

    session.start();
    session.stop();
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.strictEqual(error.code, 'TIMEOUT');
    session.destroy();
  });

  await okAsync('回到页面时主动清理空闲插件任务', async () => {
    const manager = makeManager({ autoStart: false });
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    const session = voice.createVoiceSession({});

    session.start();
    session.reset();
    session.release();
    assert.strictEqual(manager.stopCalls, 1);
    session.destroy();
  });

  ok('WechatSI 错误码映射', () => {
    assert.strictEqual(voice.mapPluginError({ retcode: -30001 }).code, 'PERMISSION_DENIED');
    assert.strictEqual(voice.mapPluginError({ retcode: -30011 }).code, 'BUSY');
    assert.strictEqual(voice.mapPluginError({ retcode: -30008 }).code, 'NETWORK_ERROR');
    assert.strictEqual(voice.mapPluginError({ retcode: -40001 }).code, 'RATE_LIMITED');
    const unknown = voice.mapPluginError({ retcode: -30013, msg: 'plugin denied' });
    assert.strictEqual(unknown.code, 'UNKNOWN');
    assert.strictEqual(unknown.retcode, -30013);
    assert.strictEqual(unknown.pluginMessage, 'plugin denied');
  });

  ok('开发环境错误报告包含 retcode 和插件消息', () => {
    const report = voice.buildVoiceErrorReport({
      message: '语音识别失败，请重试',
      retcode: -30013,
      pluginMessage: 'plugin denied',
    }, { develop: true });
    assert.strictEqual(report.debug, true);
    assert.ok(report.content.includes('-30013'));
    assert.ok(report.content.includes('plugin denied'));
  });

  await okAsync('首次语音先完成授权提示，不打断正在录音', async () => {
    let authorizeCalls = 0;
    let toastTitle = '';
    global.wx.getSetting = ({ success }) => success({ authSetting: {} });
    global.wx.showModal = ({ success }) => success({ confirm: true });
    global.wx.authorize = ({ scope, success }) => {
      assert.strictEqual(scope, 'scope.record');
      authorizeCalls += 1;
      success({});
    };
    global.wx.showToast = ({ title }) => { toastTitle = title; };

    const allowed = await voice.ensureRecordPermission();
    assert.strictEqual(allowed, false);
    assert.strictEqual(authorizeCalls, 1);
    assert.ok(toastTitle.includes('再次长按'));
  });

  await okAsync('已有麦克风权限时直接允许录音', async () => {
    global.wx.getSetting = ({ success }) => success({
      authSetting: { 'scope.record': true },
    });
    const allowed = await voice.ensureRecordPermission();
    assert.strictEqual(allowed, true);
  });

  console.log('[check-f3] app and page wiring');

  ok('app.json 声明 WechatSI、录音权限和语音层组件', () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'miniprogram/app.json'), 'utf8')
    );
    assert.strictEqual(appJson.plugins.WechatSI.provider, 'wx069ba97219f66d99');
    assert.strictEqual(appJson.plugins.WechatSI.version, '0.0.7');
    assert.ok(appJson.permission['scope.record'].desc);
    assert.ok(appJson.usingComponents['voice-capture']);
  });

  ok('首页绑定长按、触摸取消和 voice-capture', () => {
    const wxml = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/home/index.wxml'),
      'utf8'
    );
    assert.ok(wxml.includes('bindlongpress="onLongPressJot"'));
    assert.ok(wxml.includes('capture-bind:touchmove="onVoiceTouchMove"'));
    assert.ok(wxml.includes('capture-bind:touchend="onVoiceTouchEnd"'));
    assert.ok(wxml.includes('bindtouchend="onVoiceTouchEnd"'));
    assert.ok(wxml.includes('<voice-capture'));
    assert.ok(wxml.includes('aria-label="一级空间切换"'));
    assert.ok(wxml.includes("tab==='now'"));
    assert.ok(wxml.includes("tab==='checklists'"));
    assert.ok(wxml.includes('<capture-sheet'));
    assert.ok(wxml.includes('<item-sheet'));
    assert.ok(wxml.includes('wx:if="{{undoVisible}}"'));
    assert.strictEqual(wxml.includes('reminderCardVisible'), false);
    assert.strictEqual(wxml.includes('场景'), false);
    assert.strictEqual(wxml.includes('showScenes'), false);

    const js = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/home/index.js'),
      'utf8'
    );
    assert.ok(js.includes("api.task('getHomeView')"));
    assert.ok(js.includes("api.task('getChecklists')"));
    assert.ok(js.includes("context:'checklistCreate'"));
    assert.strictEqual(js.includes('getSceneView'), false);
    assert.strictEqual(js.includes('loadReminderCard'), false);
    assert.strictEqual(js.includes('getSceneStatus'), false);

    const {getHomeView} = require('../cloudfunctions/taskCrud/task-views');
    const tasks = Array.from({length:7},(_,i)=>({_id:String(i),uid:'a',kind:'oneoff',status:'pending'}));
    const home = getHomeView(tasks,new Date());
    assert.strictEqual(home.total,7);
    assert.strictEqual(home.items.length,7);
    assert.strictEqual(getHomeView(tasks,new Date(),5).items.length,5);
  });

  ok('语音层按 P05a 展示状态、取消区与麦克风底座', () => {
    const wxml = fs.readFileSync(
      path.join(ROOT, 'miniprogram/components/voice-capture/index.wxml'),
      'utf8'
    );
    assert.ok(wxml.includes('state-{{state}}'));
    assert.ok(wxml.includes('cancel-chip'));
    assert.ok(wxml.includes('voice-pad'));
    assert.ok(wxml.includes('pad-bars'));
    assert.ok(wxml.includes('voice-hints'));
    assert.strictEqual(wxml.includes('离线'), false);
    assert.strictEqual(wxml.includes('partial-text'), false);
    const wxss = fs.readFileSync(
      path.join(ROOT, 'miniprogram/components/voice-capture/index.wxss'),
      'utf8'
    );
    assert.ok(wxss.includes('@keyframes voice-ripple'));
    assert.ok(wxss.includes('.voice-pedestal'));
    assert.ok(wxss.includes('.pad-bar'));
    assert.ok(wxss.includes('.reduced-motion'));
    assert.ok(wxss.includes('white-space:nowrap'));
  });

  ok('语音能力明确标记 amplitude=false', async () => {
    const manager = makeManager();
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    const session = voice.createVoiceSession({});
    const capabilities = session.capabilities;
    assert.strictEqual(capabilities.amplitude, false);
    session.destroy();
  });

  console.log(`[check-f3] ${passed} passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
