/**
 * Jott — 统一小程序语音服务
 *
 * 目前实现为 WechatSI，页面只依赖本模块，不直接 requirePlugin。
 */

const VOICE_ERRORS = {
  PLUGIN_UNAVAILABLE: {
    code: 'PLUGIN_UNAVAILABLE',
    message: '语音暂不可用，可继续输入文字',
    recoverable: true,
  },
  PERMISSION_DENIED: {
    code: 'PERMISSION_DENIED',
    message: '请在微信设置中开启麦克风权限',
    recoverable: true,
  },
  NETWORK_ERROR: {
    code: 'NETWORK_ERROR',
    message: '网络异常，请重试或改用文字',
    recoverable: true,
  },
  AUDIO_STREAM_FAILED: {
    code: 'AUDIO_STREAM_FAILED',
    message: '没能收到语音，请重新按住说话',
    recoverable: true,
  },
  RATE_LIMITED: {
    code: 'RATE_LIMITED',
    message: '语音使用人数较多，请稍后再试',
    recoverable: true,
  },
  EMPTY_RESULT: {
    code: 'EMPTY_RESULT',
    message: '没听清，再试一次',
    recoverable: true,
  },
  TOO_SHORT: {
    code: 'TOO_SHORT',
    message: '按住多说一会儿',
    recoverable: true,
  },
  INTERRUPTED: {
    code: 'INTERRUPTED',
    message: '录音已中断，请重试',
    recoverable: true,
  },
  START_TIMEOUT: {
    code: 'START_TIMEOUT',
    message: '麦克风启动超时，请再试一次',
    recoverable: true,
  },
  TIMEOUT: {
    code: 'TIMEOUT',
    message: '语音识别超时，请重试',
    recoverable: true,
  },
  BUSY: {
    code: 'BUSY',
    message: '上一条语音还在收尾，请稍候',
    recoverable: true,
  },
  UNKNOWN: {
    code: 'UNKNOWN',
    message: '语音识别失败，请重试',
    recoverable: true,
  },
};

const CANCEL_THRESHOLD_RPX = 96;
const MIN_DURATION_MS = 500;
const MAX_DURATION_MS = 60000;
const TIMER_INTERVAL_MS = 200;
const STOP_GRACE_MS = 180;
const STARTUP_TIMEOUT_MS = 5000;
const CLEANUP_GRACE_MS = 350;
const PARTIAL_FALLBACK_MS = 2600;
const PROCESSING_TIMEOUT_MS = 5000;
const BUSY_RETRY_DELAYS_MS = [250, 500, 900, 1500];
const AUDIO_START_RETRY_MS = 250;
const RECORD_SCOPE = 'scope.record';
let recordPermission = null;
let recordPermissionRead;

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function preferredTranscript(finalText, partialText) {
  const finalValue = String(finalText || '').trim();
  const partialValue = String(partialText || '').trim();
  if (!finalValue) return partialValue;
  if (!partialValue) return finalValue;
  const normalize = value => value.replace(/[\s，。！？、,.!?；;：:]/g, '');
  const finalKey = normalize(finalValue);
  const partialKey = normalize(partialValue);
  if (partialKey.length > finalKey.length && partialKey.startsWith(finalKey)) return partialValue;
  return finalValue;
}

function errorFromCode(code, detail) {
  const base = VOICE_ERRORS[code] || VOICE_ERRORS.UNKNOWN;
  return {
    ...base,
    detail: detail || null,
  };
}

function mapPluginError(err) {
  const retcode = Number(err && (err.retcode || err.errCode));
  const pluginMessage = String(
    (err && (err.msg || err.errMsg || err.message)) || ''
  ).trim();
  let mapped;

  if (retcode === -30001) mapped = errorFromCode('PERMISSION_DENIED', err);
  else if (retcode === -30011) mapped = errorFromCode('BUSY', err);
  else if (retcode === -30004 || retcode === -30008 || retcode === -30010) {
    mapped = errorFromCode('NETWORK_ERROR', err);
  } else if (retcode === -30003) mapped = errorFromCode('AUDIO_STREAM_FAILED', err);
  else if (retcode === -40001) mapped = errorFromCode('RATE_LIMITED', err);
  else if (retcode === -30002 || retcode === -30012) mapped = errorFromCode('INTERRUPTED', err);
  else mapped = errorFromCode('UNKNOWN', err);

  return {
    ...mapped,
    retcode: Number.isFinite(retcode) ? retcode : null,
    pluginMessage: pluginMessage || null,
  };
}

function lightHaptic() {
  if (typeof wx === 'undefined' || typeof wx.vibrateShort !== 'function') return;
  wx.vibrateShort({
    type: 'light',
    fail: () => {},
  });
}

function isDevelopmentVoiceEnv() {
  try {
    const account = wx.getAccountInfoSync();
    return account.miniProgram.envVersion !== 'release';
  } catch (err) {
    return true;
  }
}

function buildVoiceErrorReport(error, options = {}) {
  const develop = options.develop === undefined
    ? isDevelopmentVoiceEnv()
    : options.develop;

  if (!develop) {
    return {
      title: error.message || VOICE_ERRORS.UNKNOWN.message,
      content: '',
      debug: false,
    };
  }

  const retcode = error.retcode === null || error.retcode === undefined
    ? ''
    : `错误码：${error.retcode}`;
  const pluginMessage = error.pluginMessage
    ? `插件信息：${error.pluginMessage}`
    : '';

  return {
    title: error.message || VOICE_ERRORS.UNKNOWN.message,
    content: [retcode, pluginMessage].filter(Boolean).join('\n') || '未返回错误码',
    debug: true,
  };
}

function showVoiceError(error) {
  const report = buildVoiceErrorReport(error);
  const hasPluginDetail = report.debug && (
    error.retcode !== null && error.retcode !== undefined
    || Boolean(error.pluginMessage)
  );
  if (hasPluginDetail && typeof wx.showModal === 'function') {
    wx.showModal({
      title: '语音识别失败',
      content: `${report.title}\n${report.content}`,
      showCancel: false,
      confirmText: '知道了',
    });
    return;
  }

  wx.showToast({
    title: report.title,
    icon: 'none',
  });
}

function getSettingAsync() {
  return new Promise((resolve, reject) => {
    wx.getSetting({
      success: resolve,
      fail: reject,
    });
  });
}

function authorizeRecordAsync() {
  return new Promise((resolve, reject) => {
    wx.authorize({
      scope: RECORD_SCOPE,
      success: resolve,
      fail: reject,
    });
  });
}

function showModalAsync(options) {
  return new Promise((resolve) => {
    wx.showModal({
      ...options,
      success: (res) => resolve(Boolean(res && res.confirm)),
      fail: () => resolve(false),
    });
  });
}

async function getRecordPermissionState() {
  try {
    const setting = await getSettingAsync();
    const authSetting = (setting && setting.authSetting) || {};
    if (authSetting[RECORD_SCOPE] === true) return 'granted';
    if (authSetting[RECORD_SCOPE] === false) return 'denied';
    return 'prompt';
  } catch (err) {
    return 'unknown';
  }
}

function setRecordPermission(permission) {
  recordPermission = permission;
  recordPermissionRead = null;
}

async function prefetchRecordPermission() {
  if (recordPermission) return recordPermission;
  if (!recordPermissionRead) {
    const read = getRecordPermissionState().then(permission => {
      // 回前台后，上一轮查询的回执须服从当前权限状态。
      if (recordPermissionRead !== read) return prefetchRecordPermission();
      setRecordPermission(permission === 'unknown' ? null : permission);
      return permission;
    });
    recordPermissionRead = read;
  }
  return recordPermissionRead;
}

function refreshRecordPermission() {
  setRecordPermission(null);
  return prefetchRecordPermission();
}

function showRecordPermissionGranted() {
  wx.showToast({title:'麦克风已开启，请再次长按', icon:'none'});
}

async function ensureRecordPermission() {
  if (recordPermission === 'granted') return true;
  const permission = await prefetchRecordPermission();
  if (permission === 'granted' || permission === 'unknown') return true;

  if (permission === 'denied') {
    const openSettings = await showModalAsync({
      title: '开启麦克风权限',
      content: '语音记一下需要麦克风权限，请在设置中开启后再次长按。',
      confirmText: '去设置',
      cancelText: '暂不开启',
    });
    if (openSettings && typeof wx.openSetting === 'function') {
      wx.openSetting({
        success: async () => {
          if (await refreshRecordPermission() === 'granted') showRecordPermissionGranted();
        },
        fail: () => {},
      });
    }
    return false;
  }

  try {
    await authorizeRecordAsync();
    setRecordPermission('granted');
    showRecordPermissionGranted();
  } catch (err) {
    refreshRecordPermission();
    wx.showToast({
      title: '未获得麦克风权限',
      icon: 'none',
    });
  }
  return false;
}

let sharedRecorder;

function getRecorder() {
  if (sharedRecorder) return sharedRecorder;
  let manager;
  try {
    manager = requirePlugin('WechatSI').getRecordRecognitionManager();
  } catch (err) {
    throw errorFromCode('PLUGIN_UNAVAILABLE', err);
  }
  if (!manager || typeof manager.start !== 'function' || typeof manager.stop !== 'function') {
    throw errorFromCode('PLUGIN_UNAVAILABLE');
  }

  let owner = null;
  let cleanup = null;

  function finishCleanup(closing) {
    if (cleanup !== closing) return;
    clearTimeout(closing.timer);
    cleanup = null;
  }

  function stopDiscarded(closing) {
    clearTimeout(closing.timer);
    const deadline = closing.awaitingStart ? closing.startDeadline : closing.stopDeadline;
    const waitMs = Math.max(closing.waitMs, deadline - Date.now());
    closing.timer = setTimeout(() => finishCleanup(closing), waitMs);
    try {
      manager.stop();
    } catch {
      // 等待迟到的启动或停止回调，再把麦克风交给下一次录音。
    }
  }

  manager.onStart = () => {
    if (owner) {
      owner.onStart();
      return;
    }
    // 取消或超时后才实际启动，立即停止且丢弃这次结果。
    if (!cleanup) cleanup = {waitMs:CLEANUP_GRACE_MS, processingTimeoutMs:PROCESSING_TIMEOUT_MS};
    cleanup.awaitingStart = false;
    cleanup.stopDeadline = Date.now() + cleanup.processingTimeoutMs;
    stopDiscarded(cleanup);
  };
  manager.onStop = result => {
    if (cleanup) finishCleanup(cleanup);
    else owner?.onStop(result);
  };
  manager.onRecognize = result => owner?.onRecognize(result);
  manager.onError = error => {
    if (cleanup) {
      const noRecording = Number(error && (error.retcode || error.errCode)) === -30012;
      if (!cleanup.awaitingStart || !noRecording) finishCleanup(cleanup);
    } else owner?.onError(error);
  };

  sharedRecorder = {
    claim(session) {
      if (cleanup) return 'draining';
      if (owner) return 'busy';
      owner = session;
      return 'ready';
    },
    start(session) {
      if (owner === session) manager.start({duration:MAX_DURATION_MS, lang:'zh_CN'});
    },
    stop(session) {
      if (owner === session) manager.stop();
    },
    release(session) {
      if (owner === session) owner = null;
    },
    discard(session, waitMs, processingTimeoutMs) {
      if (owner !== session) return;
      owner = null;
      const closing = {
        awaitingStart:!session.started,
        startDeadline:session.startDeadline,
        stopDeadline:(session.stopAt ?? Date.now()) + processingTimeoutMs,
        processingTimeoutMs,
        waitMs
      };
      cleanup = closing;
      if (closing.awaitingStart) {
        closing.timer = setTimeout(() => stopDiscarded(closing), waitMs);
      } else if (session.stopIssued) {
        closing.timer = setTimeout(() => finishCleanup(closing), Math.max(waitMs, closing.stopDeadline - Date.now()));
      } else {
        stopDiscarded(closing);
      }
    }
  };
  return sharedRecorder;
}

function createVoiceSession(callbacks = {}, options = {}) {
  let recorder;
  let state = 'idle';
  let session = null;
  let destroyed = false;
  let durationTimer;
  let startupTimer;
  let startRetryTimer;
  let stopGraceTimer;
  let partialFallbackTimer;
  let processingTimeoutTimer;
  let startY = null;
  let cancelPx = 48;
  let partialSupported = false;

  const startupTimeoutMs = Number(options.startupTimeoutMs) || STARTUP_TIMEOUT_MS;
  const partialFallbackMs = Number(options.partialFallbackMs) || PARTIAL_FALLBACK_MS;
  const processingTimeoutMs = Math.max(
    Number(options.processingTimeoutMs) || PROCESSING_TIMEOUT_MS,
    partialFallbackMs + 10
  );
  const busyRetryDelays = Array.isArray(options.busyRetryDelaysMs) ? options.busyRetryDelaysMs : BUSY_RETRY_DELAYS_MS;
  const audioStartRetryMs = options.audioStartRetryMs ?? AUDIO_START_RETRY_MS;
  const cleanupMs = Number(options.pendingCleanupMs) || CLEANUP_GRACE_MS;
  const deferredStartMs = Number(options.deferredStartMs) || 120;
  const stopGraceMs = options.stopGraceMs ?? STOP_GRACE_MS;

  function elapsedMs(current) {
    if (current?.startRequestedAt == null) return 0;
    return Math.max(0, (current.stopAt ?? Date.now()) - current.startRequestedAt);
  }

  function emit(extra = {}) {
    callbacks.onState?.({
      state,
      durationMs: elapsedMs(session),
      partialText: session?.partialText || '',
      cancelArmed: session?.cancelArmed || false,
      partialSupported,
      ...extra
    });
  }

  function endSession(nativeEnded = false) {
    clearInterval(durationTimer);
    clearTimeout(startupTimer);
    clearTimeout(startRetryTimer);
    clearTimeout(stopGraceTimer);
    clearTimeout(partialFallbackTimer);
    clearTimeout(processingTimeoutTimer);
    const previous = session;
    session = null;
    state = 'idle';
    startY = null;
    if (previous) {
      if (nativeEnded) recorder.release(previous);
      else recorder.discard(previous, cleanupMs, processingTimeoutMs);
    }
  }

  function fail(error, nativeEnded) {
    endSession(nativeEnded);
    if (error.code === 'PERMISSION_DENIED') refreshRecordPermission();
    state = 'error';
    emit({error});
    callbacks.onError?.(error);
  }

  function reset() {
    endSession();
    emit();
  }

  function cancel(reason = 'manual') {
    const wasActive = Boolean(session);
    reset();
    if (wasActive) callbacks.onCancel?.({reason});
  }

  function complete(text, duration, nativeEnded) {
    endSession(nativeEnded);
    try {
      callbacks.onFinal?.({
        text,
        duration,
        provider: 'wechat_si',
        ...(!nativeEnded && {partialFallback:true})
      });
    } finally {
      // 先准备整理内容，再隐藏语音层，避免首页闪出一帧。
      emit();
    }
  }

  function confirmStart(current) {
    if (session !== current || current.started || current.retrying) return;
    clearTimeout(startupTimer);
    current.started = true;
    if (current.stopAt !== null) {
      requestStop(current);
      return;
    }
    state = current.cancelArmed ? 'cancelArmed' : 'listening';
    emit();
  }

  function onStop(current, result) {
    if (session !== current || (!current.started && !current.stopIssued)) return;
    if (current.cancelArmed) {
      endSession(true);
      emit();
      callbacks.onCancel?.({reason:'gesture'});
      return;
    }
    const duration = Number(result && result.duration) || elapsedMs(current);
    const text = preferredTranscript(result && result.result, current.partialText);
    if (duration < MIN_DURATION_MS) fail(errorFromCode('TOO_SHORT'), true);
    else if (!text) fail(errorFromCode('EMPTY_RESULT'), true);
    else complete(text, duration, true);
  }

  function onRecognize(current, result) {
    if (session !== current || current.retrying || current.startRequestedAt === null) return;
    // 未收到启动回调时，太早到达的转写可能是上一轮收尾。
    if (!current.started && elapsedMs(current) < MIN_DURATION_MS) return;
    const text = String((result && result.result) || '').trim();
    if (!text) return;
    partialSupported = true;
    current.partialText = text;
    if (!current.started) confirmStart(current);
    if (session !== current) return;
    if (current.stopAt !== null && Date.now() - current.stopAt >= partialFallbackMs) {
      complete(text, elapsedMs(current), false);
    } else {
      emit();
    }
  }

  function startRecorder(current) {
    current.startRequestedAt = Date.now();
    state = current.cancelArmed ? 'cancelArmed' : 'requesting';
    durationTimer = setInterval(() => emit(), TIMER_INTERVAL_MS);
    emit({durationMs:0});
    try {
      recorder.start(current);
    } catch (err) {
      fail(mapPluginError(err), true);
      return false;
    }
    if (session === current && !current.retrying && !current.cancelArmed && !current.startHapticSent) {
      current.startHapticSent = true;
      lightHaptic();
    }
    return true;
  }

  function retryStart(current, delay) {
    clearInterval(durationTimer);
    current.retrying = true;
    state = current.cancelArmed ? 'cancelArmed' : 'waiting';
    emit();
    startRetryTimer = setTimeout(() => {
      if (session !== current) return;
      if (current.cancelArmed) {
        cancel('gesture');
        return;
      }
      current.retrying = false;
      startRecorder(current);
    }, delay);
    try {
      recorder.stop(current);
    } catch {
      // 插件里可能已没有可清理的录音任务。
    }
  }

  function onError(current, rawError) {
    if (session !== current || current.retrying) return;
    const retcode = Number(rawError && (rawError.retcode || rawError.errCode));
    const starting = !current.started && current.stopAt === null;
    if (retcode === -30011 && starting) {
      const delay = busyRetryDelays[current.busyRetries++];
      if (delay === undefined) {
        fail(mapPluginError(rawError), false);
        return;
      }
      retryStart(current, delay);
      return;
    }
    if (retcode === -30003 && starting && !current.audioStartRetried && !current.cancelArmed) {
      current.audioStartRetried = true;
      retryStart(current, audioStartRetryMs);
      return;
    }
    if (retcode === -30012) {
      if (!current.stopIssued) return;
      if (!current.started) {
        // 插件尚未开始，等启动回调到达后再停止。
        current.stopIssued = false;
        return;
      }
    }
    fail(mapPluginError(rawError), !current.started);
  }

  function claim(current) {
    if (session !== current) return false;
    const result = recorder.claim(current);
    if (result === 'draining') {
      if (!current.cancelArmed && state !== 'waiting') {
        state = 'waiting';
        emit();
      }
      startRetryTimer = setTimeout(() => claim(current), deferredStartMs);
      return true;
    }
    if (result === 'busy') {
      fail(errorFromCode('BUSY'));
      return false;
    }
    current.startDeadline = Date.now() + startupTimeoutMs;
    startupTimer = setTimeout(() => fail(errorFromCode('START_TIMEOUT')), startupTimeoutMs);
    return startRecorder(current);
  }

  function preload() {
    try {
      recorder = getRecorder();
      return true;
    } catch {
      return false;
    }
  }

  function start() {
    if (destroyed) return false;
    if (session) {
      callbacks.onError?.(errorFromCode('BUSY'));
      return false;
    }
    if (!preload()) {
      fail(errorFromCode('PLUGIN_UNAVAILABLE'));
      return false;
    }
    const current = {
      started: false,
      startRequestedAt: null,
      stopAt: null,
      stopIssued: false,
      partialText: '',
      cancelArmed: false,
      startHapticSent: false,
      retrying: false,
      busyRetries: 0,
      audioStartRetried: false,
      onStart: () => confirmStart(current),
      onStop: result => onStop(current, result),
      onRecognize: result => onRecognize(current, result),
      onError: error => onError(current, error)
    };
    session = current;
    return claim(current);
  }

  function requestStop(current) {
    if (session !== current || current.stopIssued) return;
    clearTimeout(stopGraceTimer);
    current.stopIssued = true;
    try {
      recorder.stop(current);
    } catch (err) {
      current.stopIssued = false;
      fail(mapPluginError(err));
    }
  }

  function stop() {
    const current = session;
    if (!current || current.stopAt !== null) return;
    const heldLongEnough = elapsedMs(current) >= MIN_DURATION_MS;
    if (current.cancelArmed || (!current.started && (!heldLongEnough || current.retrying))) {
      cancel(current.cancelArmed ? 'gesture' : 'early-release');
      return;
    }

    clearInterval(durationTimer);
    clearTimeout(startupTimer);
    current.stopAt = Date.now();
    state = 'processing';
    partialFallbackTimer = setTimeout(() => {
      if (session === current && current.partialText) {
        complete(current.partialText, elapsedMs(current), false);
      }
    }, partialFallbackMs);
    processingTimeoutTimer = setTimeout(() => fail(errorFromCode('TIMEOUT')), processingTimeoutMs);
    emit();

    if (stopGraceMs > 0) stopGraceTimer = setTimeout(() => requestStop(current), stopGraceMs);
    else requestStop(current);
  }

  function touchStart(event, options = {}) {
    if (options.cancelPx) cancelPx = Number(options.cancelPx) || cancelPx;
    if (event?.touches?.[0]) startY = Number(event.touches[0].clientY);
  }

  function touchMove(event) {
    const currentY = Number(event?.touches?.[0]?.clientY);
    if (!session || session.stopAt !== null || startY === null || !Number.isFinite(currentY)) return;
    const armed = startY - currentY >= cancelPx;
    if (armed === session.cancelArmed) return;
    session.cancelArmed = armed;
    const waiting = session.retrying || session.startRequestedAt === null;
    if (armed) state = 'cancelArmed';
    else if (waiting) state = 'waiting';
    else state = session.started ? 'listening' : 'requesting';
    if (armed) lightHaptic();
    emit();
  }

  function touchEnd() {
    stop();
    startY = null;
  }

  function touchCancel() {
    if (session) cancel('touchcancel');
    else startY = null;
  }

  function destroy() {
    destroyed = true;
    endSession();
  }

  return {
    preload,
    start,
    stop,
    cancel,
    reset,
    destroy,
    touchStart,
    touchMove,
    touchEnd,
    touchCancel,
    isGestureActive: () => state !== 'idle' || startY !== null,
    getState: () => state,
    capabilities: {
      get partialResult() { return partialSupported; },
      amplitude: false,
    },
  };
}

module.exports = {
  VOICE_ERRORS,
  CANCEL_THRESHOLD_RPX,
  MIN_DURATION_MS,
  MAX_DURATION_MS,
  PARTIAL_FALLBACK_MS,
  PROCESSING_TIMEOUT_MS,
  BUSY_RETRY_DELAYS_MS,
  RECORD_SCOPE,
  formatDuration,
  errorFromCode,
  mapPluginError,
  isDevelopmentVoiceEnv,
  buildVoiceErrorReport,
  showVoiceError,
  getRecordPermissionState,
  prefetchRecordPermission,
  refreshRecordPermission,
  ensureRecordPermission,
  createVoiceSession,
};
