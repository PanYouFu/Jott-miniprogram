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

  const voicePath = path.join(ROOT, 'miniprogram/utils/voice.js');
  const voice = require(voicePath);
  let pluginLoader;
  let createVoiceSession = voice.createVoiceSession;
  voice.createVoiceSession = (callbacks, options = {}) => {
    if (pluginLoader !== global.requirePlugin) {
      pluginLoader = global.requirePlugin;
      delete require.cache[voicePath];
      createVoiceSession = require(voicePath).createVoiceSession;
    }
    return createVoiceSession(callbacks, {stopGraceMs: 0, ...options});
  };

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

  await okAsync('发起录音时展示零秒并震动一次，插件确认时不再震动', async () => {
    const manager = makeManager({autoStart:false});
    global.requirePlugin = () => ({
      getRecordRecognitionManager: () => manager,
    });
    const states = [];
    let haptics = 0;
    global.wx.vibrateShort = () => { haptics++; };
    const session = voice.createVoiceSession({
      onState: (state) => states.push(state),
    });

    assert.strictEqual(session.start(), true);
    assert.deepStrictEqual(manager.options, {
      duration: 60000,
      lang: 'zh_CN',
    });
    assert.strictEqual(states[0].state, 'requesting');
    assert.strictEqual(states[0].durationMs, 0);
    assert.strictEqual(haptics, 1);
    manager.onStart();
    assert.strictEqual(session.getState(), 'listening');
    assert.strictEqual(haptics, 1);
    session.destroy();
    global.wx.vibrateShort = () => {};
  });

  await okAsync('插件晚 3 秒确认时，计时从 00:00 连续走过，不跳秒或归零', async () => {
    const manager = makeManager({autoStart:false});
    global.requirePlugin = () => ({getRecordRecognitionManager: () => manager});
    const states = [];
    const session = voice.createVoiceSession({onState: state => states.push(state)});
    const realNow = Date.now;
    const realSetInterval = global.setInterval;
    const realClearInterval = global.clearInterval;
    let now = realNow();
    let tick;
    Date.now = () => now;
    global.setInterval = callback => { tick = callback; return 1; };
    global.clearInterval = () => { tick = undefined; };
    try {
      for (const confirm of [
        () => manager.onStart(),
        () => manager.onRecognize({result:'1,2,3'})
      ]) {
        session.start();
        assert.strictEqual(voice.formatDuration(states.at(-1).durationMs), '00:00');
        assert.strictEqual(typeof tick, 'function', '启动回调之前计时器就应工作');
        for (const second of [1,2,3]) {
          now += 1000;
          tick();
          assert.strictEqual(voice.formatDuration(states.at(-1).durationMs), '00:0'+second);
        }
        confirm();
        assert.strictEqual(states.at(-1).state, 'listening');
        assert.strictEqual(voice.formatDuration(states.at(-1).durationMs), '00:03');
        session.stop();
        assert.strictEqual(tick, undefined);
      }
    } finally {
      session.destroy();
      Date.now = realNow;
      global.setInterval = realSetInterval;
      global.clearInterval = realClearInterval;
    }
  });

  await okAsync('onStart 前松手取消，迟到启动立即收尾且不提交文字', async () => {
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
    assert.strictEqual(session.getState(), 'idle');
    assert.strictEqual(manager.stopCalls, 0);

    manager.onStart({ msg: 'Ok' });
    assert.strictEqual(manager.stopCalls, 1);
    assert.strictEqual(finalResult, null);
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
      startupTimeoutMs: 40,
    });

    session.start();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.strictEqual(error.code, 'START_TIMEOUT');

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
    assert.strictEqual(session.getState(), 'waiting');
    assert.strictEqual(error, null);

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.strictEqual(manager.startCalls, 2);
    assert.strictEqual(session.getState(), 'requesting');
    manager.onStart();
    assert.strictEqual(session.getState(), 'listening');
    assert.strictEqual(error, null);
    session.destroy();
  });

  await okAsync('上一轮迟到的 -30012 不会关闭正在启动的录音', async () => {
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
    assert.strictEqual(session.getState(), 'requesting');
    manager.onStart();
    assert.strictEqual(states[states.length - 1], 'listening');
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
    assert.strictEqual(session.getState(), 'waiting');
    assert.strictEqual(error, null);
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.strictEqual(manager.startCalls, 2);
    assert.strictEqual(manager.stopCalls, 1);
    assert.strictEqual(session.getState(), 'listening');
    session.destroy();
  });

  await okAsync('按住时遇到启动 -30003 只重试一次，成功后继续录音', async () => {
    const manager = makeManager({autoStart:false});
    global.requirePlugin = () => ({getRecordRecognitionManager: () => manager});
    const errors = [], results = [];
    let haptics = 0;
    global.wx.vibrateShort = () => { haptics++; };
    const session = voice.createVoiceSession({
      onError: error => errors.push(error), onFinal: result => results.push(result.text)
    }, {audioStartRetryMs:10});
    session.start();
    assert.strictEqual(haptics, 1);
    manager.onError({retcode:-30003,msg:'语音启动失败'});
    assert.strictEqual(session.getState(), 'waiting');
    assert.deepStrictEqual(errors, []);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.strictEqual(manager.startCalls, 2);
    manager.onStart();
    assert.strictEqual(haptics, 1, '自动重试与确认不重复震动');
    session.stop();
    assert.deepStrictEqual(results, ['明天买牛奶']);

    session.start();
    assert.strictEqual(haptics, 2, '新一次录音仍有启动反馈');
    manager.onError({retcode:-30003});
    await new Promise(resolve => setTimeout(resolve, 30));
    manager.onError({retcode:-30003});
    assert.strictEqual(manager.startCalls, 4);
    assert.strictEqual(errors[0].code, 'AUDIO_STREAM_FAILED');
    assert.strictEqual(errors[0].retcode, -30003);
    session.destroy();
    global.wx.vibrateShort = () => {};
  });

  await okAsync('启动失败后立即松手会取消 -30003 的自动重试', async () => {
    const manager = makeManager({autoStart:false});
    global.requirePlugin = () => ({getRecordRecognitionManager: () => manager});
    const errors = [], results = [];
    const session = voice.createVoiceSession({
      onError: error => errors.push(error), onFinal: result => results.push(result.text)
    }, {audioStartRetryMs:10});
    session.start();
    manager.onError({retcode:-30003});
    session.touchEnd();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.strictEqual(manager.startCalls, 1);
    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(results, []);
    assert.strictEqual(session.getState(), 'idle');
    session.destroy();
  });

  await okAsync('有效的中间转写可以确认录音已启动，即使 onStart 晚到', async () => {
    const manager = makeManager({autoStart:false,result:''});
    global.requirePlugin = () => ({getRecordRecognitionManager: () => manager});
    const results = [];
    const session = voice.createVoiceSession({onFinal: result => results.push(result.text)});
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      session.start();
      manager.onRecognize({result:'上一轮迟到的中间转写'});
      assert.strictEqual(session.getState(), 'requesting');
      now += 600;
      manager.onRecognize({result:'明天取快递'});
      assert.strictEqual(session.getState(), 'listening');
      session.stop();
      assert.deepStrictEqual(results, ['明天取快递']);
    } finally {
      session.destroy();
      Date.now = realNow;
    }
  });

  await okAsync('启动回调未到时说完 1 到 5，松手仍能拿到完整原话', async () => {
    const manager = makeManager({autoStart:false, result:'1,2,3,4,5'});
    global.requirePlugin = () => ({getRecordRecognitionManager: () => manager});
    const results = [];
    const session = voice.createVoiceSession({onFinal: result => results.push(result.text)});
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      session.start();
      assert.strictEqual(session.getState(), 'requesting');
      now += 800;
      session.stop();
      assert.strictEqual(manager.stopCalls, 1);
      assert.deepStrictEqual(results, ['1,2,3,4,5']);
    } finally {
      session.destroy();
      Date.now = realNow;
    }
  });

  await okAsync('松手时插件尚未开始，迟到的启动回调会完成停止', async () => {
    const manager = makeManager({autoStart:false});
    manager.stop = function () {
      this.stopCalls++;
      if (this.stopCalls === 1) this.onError({retcode:-30012});
      else this.onStop({result:'明天买牛奶'});
    };
    global.requirePlugin = () => ({getRecordRecognitionManager: () => manager});
    const states = [], results = [];
    const session = voice.createVoiceSession({
      onState: state => states.push(state.state), onFinal: result => results.push(result.text)
    });
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      session.start();
      now += 800;
      session.stop();
      assert.strictEqual(session.getState(), 'processing');
      manager.onStart();
      assert.strictEqual(manager.stopCalls, 2);
      assert.ok(!states.includes('listening'));
      assert.deepStrictEqual(results, ['明天买牛奶']);
    } finally {
      session.destroy();
      Date.now = realNow;
    }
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

  await okAsync('首页和记录弹层共用插件回调，交替录音和卸载互不干扰', async () => {
    const manager = makeManager({autoStart:false, autoStop:false});
    let managerReads = 0;
    global.requirePlugin = () => ({getRecordRecognitionManager() { managerReads++; return manager; }});
    const homeResults = [], sheetResults = [], sheetErrors = [];
    const home = voice.createVoiceSession({onFinal: value => homeResults.push(value.text)});
    const sheet = voice.createVoiceSession({
      onFinal: value => sheetResults.push(value.text), onError: err => sheetErrors.push(err.code)
    });
    assert.strictEqual(home.preload(), true);
    const onStart = manager.onStart;
    assert.strictEqual(sheet.preload(), true);
    assert.strictEqual(manager.onStart, onStart);
    assert.strictEqual(managerReads, 1);
    assert.strictEqual(home.start(), true);
    assert.strictEqual(sheet.start(), false);
    assert.deepStrictEqual(sheetErrors, ['BUSY']);
    assert.strictEqual(manager.startCalls, 1);
    manager.onStart();
    home.stop();
    manager.onStop({duration:1200,result:'首页录音'});

    assert.strictEqual(sheet.start(), true);
    manager.onStop({duration:1200,result:'迟到的首页录音'});
    manager.onRecognize({result:'迟到的首页转写'});
    manager.onStart();
    home.destroy();
    assert.strictEqual(manager.stopCalls, 1);
    sheet.stop();
    manager.onStop({duration:1200,result:'弹层录音'});
    assert.deepStrictEqual(homeResults, ['首页录音']);
    assert.deepStrictEqual(sheetResults, ['弹层录音']);
    sheet.destroy();
  });

  await okAsync('关闭正在启动的入口后，下一个入口等待麦克风收尾', async () => {
    const manager = makeManager({autoStart:false});
    global.requirePlugin = () => ({getRecordRecognitionManager: () => manager});
    const results = [];
    const first = voice.createVoiceSession({onFinal: value => results.push(value.text)}, {pendingCleanupMs:10});
    const second = voice.createVoiceSession({onFinal: value => results.push(value.text)}, {deferredStartMs:10});
    manager.stop = function () { this.stopCalls++; this.onError({retcode:-30012}); };
    first.start();
    first.destroy();
    assert.strictEqual(second.start(), true);
    assert.strictEqual(manager.startCalls, 1);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.strictEqual(manager.stopCalls, 1, '主动清理的 -30012 不能当作迟到启动已结束');
    assert.strictEqual(manager.startCalls, 1);
    manager.onStart();
    assert.strictEqual(manager.stopCalls, 2);
    assert.deepStrictEqual(results, []);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.strictEqual(manager.startCalls, 2);
    manager.onStart();
    manager.stop = function () { this.onStop({duration:1200,result:'明天买牛奶'}); };
    second.stop();
    assert.deepStrictEqual(results, ['明天买牛奶']);
    second.destroy();
  });

  await okAsync('中间结果兜底后，上一轮最终结果仍由原录音收尾', async () => {
    const manager = makeManager({autoStop:false});
    global.requirePlugin = () => ({getRecordRecognitionManager: () => manager});
    const firstResults = [], secondResults = [];
    const first = voice.createVoiceSession({onFinal: value => firstResults.push(value.text)},
      {partialFallbackMs:15, processingTimeoutMs:250, pendingCleanupMs:10});
    const second = voice.createVoiceSession({onFinal: value => secondResults.push(value.text)}, {deferredStartMs:10});
    first.start();
    manager.onRecognize({result:'带上钥匙'});
    first.stop();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.deepStrictEqual(firstResults, ['带上钥匙']);
    second.start();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.strictEqual(manager.startCalls, 1, '原录音收尾期间不要提前申请麦克风');
    manager.onStop({duration:1200,result:'带上钥匙和充电宝'});
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.strictEqual(manager.startCalls, 2);
    second.stop();
    manager.onStop({duration:1200,result:'关空调'});
    assert.deepStrictEqual(firstResults, ['带上钥匙']);
    assert.deepStrictEqual(secondResults, ['关空调']);
    first.destroy();
    second.destroy();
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

  await okAsync('权限预读只查询状态，长按可以复用已经在途的授权查询', async () => {
    delete require.cache[voicePath];
    const permissions = require(voicePath);
    let reads = 0, prompts = 0, returnSetting;
    global.wx.getSetting = ({success}) => { reads++; returnSetting = success; };
    global.wx.authorize = () => { prompts++; };
    const first = permissions.prefetchRecordPermission();
    returnSetting({authSetting:{}});
    await first;
    assert.strictEqual(prompts, 0);

    const warmed = permissions.refreshRecordPermission();
    const pressed = permissions.ensureRecordPermission();
    returnSetting({authSetting:{'scope.record':true}});
    await warmed;
    assert.strictEqual(await pressed, true);
    assert.strictEqual(await permissions.ensureRecordPermission(), true);
    assert.strictEqual(reads, 2);
    assert.strictEqual(prompts, 0);
  });

  await okAsync('回前台静默刷新授权，旧的查询回执不能覆盖撤权结果', async () => {
    delete require.cache[voicePath];
    const permissions = require(voicePath);
    const reads = [], modals = [], toasts = [];
    global.wx.getSetting = ({success}) => reads.push(success);
    global.wx.showModal = options => { modals.push(options.confirmText); options.success({confirm:false}); };
    global.wx.showToast = ({title}) => toasts.push(title);
    let app;
    global.App = definition => { app = definition; };
    require('../miniprogram/app');

    app.onShow();
    const first = permissions.prefetchRecordPermission();
    reads[0]({authSetting:{'scope.record':true}});
    assert.strictEqual(await first, 'granted');
    app.onShow();
    const stale = permissions.prefetchRecordPermission();
    app.onShow();
    const current = permissions.prefetchRecordPermission();
    assert.strictEqual(reads.length, 3);
    reads[2]({authSetting:{'scope.record':false}});
    assert.strictEqual(await current, 'denied');
    reads[1]({authSetting:{'scope.record':true}});
    assert.strictEqual(await stale, 'denied');
    assert.deepStrictEqual(modals, []);
    assert.deepStrictEqual(toasts, []);
    assert.strictEqual(await permissions.ensureRecordPermission(), false);
    assert.deepStrictEqual(modals, ['去设置']);
    assert.strictEqual(reads.length, 3);
  });

  await okAsync('设置后开启权限提示再次长按，仍关闭则等用户下次长按', async () => {
    delete require.cache[voicePath];
    const permissions = require(voicePath);
    let granted = false, settingsResult;
    const modals = [], toasts = [];
    global.wx.getSetting = ({success}) => success({authSetting:{'scope.record':granted}});
    global.wx.showModal = options => { modals.push(options.confirmText); options.success({confirm:true}); };
    global.wx.showToast = ({title}) => toasts.push(title);
    global.wx.openSetting = ({success}) => { settingsResult = success; };

    assert.strictEqual(await permissions.ensureRecordPermission(), false);
    await settingsResult();
    assert.deepStrictEqual(modals, ['去设置']);
    assert.deepStrictEqual(toasts, []);

    assert.strictEqual(await permissions.ensureRecordPermission(), false);
    granted = true;
    await settingsResult();
    assert.deepStrictEqual(modals, ['去设置','去设置']);
    assert.deepStrictEqual(toasts, ['麦克风已开启，请再次长按']);
    assert.strictEqual(await permissions.ensureRecordPermission(), true);
  });

  await okAsync('录音权限错误会清掉旧授权，等下次录音再出权限弹窗', async () => {
    delete require.cache[voicePath];
    const permissions = require(voicePath);
    const manager = makeManager({autoStart:false});
    global.requirePlugin = () => ({getRecordRecognitionManager:() => manager});
    let granted = true;
    const modals = [];
    global.wx.getSetting = ({success}) => success({authSetting:{'scope.record':granted}});
    global.wx.showModal = options => { modals.push(options.confirmText); options.success({confirm:false}); };
    const session = permissions.createVoiceSession();
    try {
      assert.strictEqual(await permissions.ensureRecordPermission(), true);
      session.start();
      granted = false;
      manager.onError({retcode:-30001});
      assert.strictEqual(await permissions.prefetchRecordPermission(), 'denied');
      assert.deepStrictEqual(modals, []);
      assert.strictEqual(await permissions.ensureRecordPermission(), false);
      assert.deepStrictEqual(modals, ['去设置']);
    } finally {
      session.destroy();
    }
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

  ok('发起录音即可提示按住说话，等待麦克风时显示准备状态', () => {
    let voiceCapture;
    global.Component = definition => { voiceCapture = definition; };
    require('../miniprogram/components/voice-capture/index');
    const ui = {setData(patch){Object.assign(this,patch);}};
    const copyFor = state => {
      voiceCapture.observers.state.call(ui,state);
      return ui.copy;
    };
    assert.strictEqual(copyFor('requesting').status, '按住说话');
    assert.deepStrictEqual(copyFor('requesting'), copyFor('listening'));
    assert.strictEqual(copyFor('waiting').status, '正在准备麦克风…');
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
    assert.ok(!wxml.includes("wx:if=\"{{state !== 'processing'}}\""),'识别态应保留取消提示和计时区域的布局占位');
    assert.strictEqual(wxml.includes('离线'), false);
    assert.strictEqual(wxml.includes('partial-text'), false);
    const wxss = fs.readFileSync(
      path.join(ROOT, 'miniprogram/components/voice-capture/index.wxss'),
      'utf8'
    );
    assert.ok(wxss.includes('@keyframes voice-ripple'));
    assert.ok(wxss.includes('.voice-pedestal'));
    assert.ok(!wxss.includes('.state-requesting .voice-timer'),'录音请求发出后计时器立即可见');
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
