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
const PARTIAL_FALLBACK_MS = 2600;
const PROCESSING_TIMEOUT_MS = 5000;
const BUSY_RETRY_DELAYS_MS = [250, 500, 900, 1500];
const RECORD_SCOPE = 'scope.record';
let recordPermissionGranted = false;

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
  } else if (retcode === -40001) mapped = errorFromCode('RATE_LIMITED', err);
  else if (retcode === -30002) mapped = errorFromCode('INTERRUPTED', err);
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

async function ensureRecordPermission() {
  if (recordPermissionGranted) return true;
  const permission = await getRecordPermissionState();
  if (permission === 'granted' || permission === 'unknown') {
    if (permission === 'granted') recordPermissionGranted = true;
    return true;
  }

  if (permission === 'denied') {
    const openSettings = await showModalAsync({
      title: '开启麦克风权限',
      content: '语音记一下需要麦克风权限，请在设置中开启后再次长按。',
      confirmText: '去设置',
      cancelText: '暂不开启',
    });
    if (openSettings && typeof wx.openSetting === 'function') {
      wx.openSetting({
        success: () => {},
        fail: () => {},
      });
    }
    return false;
  }

  try {
    await authorizeRecordAsync();
    recordPermissionGranted = true;
    wx.showToast({
      title: '麦克风已开启，请再次长按',
      icon: 'none',
    });
  } catch (err) {
    wx.showToast({
      title: '未获得麦克风权限',
      icon: 'none',
    });
  }
  return false;
}

function createVoiceSession(callbacks = {}, options = {}) {
  let manager = null;
  let state = 'idle';
  let activeSession = null;
  let durationTimer = null;
  let partialFallbackTimer = null;
  let processingTimeoutTimer = null;
  let stopGraceTimer = null;
  let busyRetryTimer = null;
  let busyRetryCount = 0;
  let pendingStartCleanupTimer = null;
  let deferredStartTimer = null;
  let deferredStart = false;
  let startY = null;
  let partialSupported = false;
  let cancelPx = 48;
  let lastIdleAt = 0;
  let pendingStartCleanup = false;
  const partialFallbackMs = Number(options.partialFallbackMs) || PARTIAL_FALLBACK_MS;
  const processingTimeoutMs = Math.max(
    Number(options.processingTimeoutMs) || PROCESSING_TIMEOUT_MS,
    partialFallbackMs + 10
  );
  const busyRetryDelays = Array.isArray(options.busyRetryDelaysMs)
    ? options.busyRetryDelaysMs
    : BUSY_RETRY_DELAYS_MS;
  const pendingCleanupMs = Number(options.pendingCleanupMs) || 350;
  const deferredStartMs = Number(options.deferredStartMs) || 120;
  const stopGraceMs = options.stopGraceMs === undefined
    ? STOP_GRACE_MS : Math.max(0, Number(options.stopGraceMs) || 0);

  function emit(extra = {}) {
    if (typeof callbacks.onState !== 'function') return;
    callbacks.onState({
      state,
      durationMs: activeSession ? Date.now() - activeSession.startedAt : 0,
      partialText: activeSession ? activeSession.partialText : '',
      cancelArmed: activeSession ? activeSession.cancelArmed : false,
      partialSupported,
      ...extra,
    });
  }

  function fail(error, options = {}) {
    const failedSession = activeSession;
    if (failedSession) failedSession.resultHandled = true;
    state = 'error';
    lastIdleAt = Date.now();
    clearDurationTimer();
    clearProcessingTimers();
    clearStopGrace();
    if (
      options.awaitStartCleanup === true
      && failedSession
      && !failedSession.started
      && !failedSession.canceled
    ) {
      schedulePendingStartCleanup();
    }
    try {
      if (
        options.skipManagerStop !== true
        && manager
        && failedSession
        && failedSession.started
        && !failedSession.canceled
      ) {
        manager.stop();
      }
    } catch (err) {
      // 错误态下停止失败不再覆盖原始错误
    }
    emit({ error });
    if (typeof callbacks.onError === 'function') callbacks.onError(error);
  }

  function clearDurationTimer() {
    if (durationTimer) {
      clearInterval(durationTimer);
      durationTimer = null;
    }
  }

  function clearProcessingTimers() {
    if (partialFallbackTimer) {
      clearTimeout(partialFallbackTimer);
      partialFallbackTimer = null;
    }
    if (processingTimeoutTimer) {
      clearTimeout(processingTimeoutTimer);
      processingTimeoutTimer = null;
    }
  }

  function clearStopGrace() {
    if (stopGraceTimer) {
      clearTimeout(stopGraceTimer);
      stopGraceTimer = null;
    }
  }

  function clearBusyRetry() {
    if (busyRetryTimer) {
      clearTimeout(busyRetryTimer);
      busyRetryTimer = null;
    }
    busyRetryCount = 0;
  }

  function clearPendingStartCleanup() {
    if (pendingStartCleanupTimer) {
      clearTimeout(pendingStartCleanupTimer);
      pendingStartCleanupTimer = null;
    }
    pendingStartCleanup = false;
  }

  function schedulePendingStartCleanup() {
    pendingStartCleanup = true;
    if (pendingStartCleanupTimer) clearTimeout(pendingStartCleanupTimer);
    pendingStartCleanupTimer = setTimeout(() => {
      pendingStartCleanupTimer = null;
      if (!pendingStartCleanup) return;
      pendingStartCleanup = false;
      state = 'idle';
      lastIdleAt = Date.now();
      try {
        if (manager) manager.stop();
      } catch (err) {
        // 超时清理只做尽力停止，新的启动会继续走 -30011 自动重试。
      }
      emit();
    }, pendingCleanupMs);
  }

  function clearDeferredStart() {
    if (deferredStartTimer) {
      clearTimeout(deferredStartTimer);
      deferredStartTimer = null;
    }
    deferredStart = false;
  }

  function scheduleDeferredStart() {
    deferredStart = true;
    state = 'requesting';
    emit();
    if (deferredStartTimer) clearTimeout(deferredStartTimer);
    deferredStartTimer = setTimeout(() => {
      deferredStartTimer = null;
      if (!deferredStart) return;
      start();
    }, deferredStartMs);
  }

  function reset() {
    clearDurationTimer();
    clearProcessingTimers();
    clearStopGrace();
    clearBusyRetry();
    clearDeferredStart();
    manager = manager || null;
    state = 'idle';
    lastIdleAt = Date.now();
    activeSession = null;
    startY = null;
    emit();
  }

  function ensureManager() {
    if (manager) return manager;
    if (typeof requirePlugin !== 'function') {
      throw errorFromCode('PLUGIN_UNAVAILABLE');
    }

    let plugin;
    try {
      plugin = requirePlugin('WechatSI');
    } catch (err) {
      throw errorFromCode('PLUGIN_UNAVAILABLE', err);
    }

    try {
      manager = plugin.getRecordRecognitionManager();
    } catch (err) {
      throw errorFromCode('PLUGIN_UNAVAILABLE', err);
    }

    if (!manager || typeof manager.start !== 'function' || typeof manager.stop !== 'function') {
      throw errorFromCode('PLUGIN_UNAVAILABLE');
    }

    manager.onStart = () => {
      if (pendingStartCleanup) {
        clearPendingStartCleanup();
        clearDurationTimer();
        clearProcessingTimers();
        activeSession = null;
        state = 'idle';
        lastIdleAt = Date.now();
        try {
          manager.stop();
        } catch (err) {
          // 迟到的启动无法停止时，只能结束本地状态，避免界面继续卡住。
        }
        emit();
        return;
      }
      if (!activeSession) {
        try {
          manager.stop();
        } catch (err) {
          // 没有活动会话的 onStart 属于迟到任务，尽力停止即可。
        }
        return;
      }
      if (activeSession.canceled) return;
      clearBusyRetry();
      activeSession.busyCleanupPending = false;
      activeSession.started = true;
      if (activeSession.pendingStop) {
        state = 'processing';
        clearDurationTimer();
        emit();
        scheduleGracefulStop(activeSession);
        return;
      }
      state = 'listening';
      beginTimer(activeSession.id);
      emit();
    };
    manager.onStop = (res) => {
      if (pendingStartCleanup) clearPendingStartCleanup();
      handleStop(res);
    };
    manager.onError = (err) => {
      const retcode = Number(err && (err.retcode || err.errCode));
      if (pendingStartCleanup) {
        clearPendingStartCleanup();
        clearDurationTimer();
        clearProcessingTimers();
        activeSession = null;
        state = 'idle';
        lastIdleAt = Date.now();
        emit();
        return;
      }
      if (!activeSession || activeSession.canceled) return;
      console.error('[Jott] WechatSI onError:', err);
      if (retcode === -30011) {
        retryAfterBusy(activeSession.id, err);
        return;
      }
      if (retcode === -30012) {
        if (activeSession.busyCleanupPending && !activeSession.started) {
          scheduleBusyRetry(activeSession.id, err);
          return;
        }
        // stop 发生在 onStart 之前的竞态，不向用户暴露。
        activeSession.canceled = true;
        activeSession = null;
        clearDurationTimer();
        clearProcessingTimers();
        state = 'idle';
        lastIdleAt = Date.now();
        emit();
        return;
      }
      fail(mapPluginError(err));
    };
    manager.onRecognize = (res) => {
      if (!activeSession || activeSession.canceled) return;
      const text = String((res && res.result) || '').trim();
      if (!text) return;
      partialSupported = true;
      activeSession.partialText = text;
      if (
        state === 'processing'
        && activeSession.stopAt
        && Date.now() - activeSession.stopAt >= partialFallbackMs
      ) {
        completeResult(
          text,
          Date.now() - activeSession.startedAt,
          { partialFallback: true }
        );
        return;
      }
      emit();
    };

    return manager;
  }

  function beginTimer(token) {
    clearDurationTimer();
    durationTimer = setInterval(() => {
      if (!activeSession || activeSession.id !== token || state !== 'listening') return;
      emit();
    }, TIMER_INTERVAL_MS);
  }

  function preload() {
    try {
      ensureManager();
      return true;
    } catch (err) {
      return false;
    }
  }

  function start() {
    if (pendingStartCleanup) {
      scheduleDeferredStart();
      return true;
    }
    if (!deferredStart && (
      state === 'requesting'
      || state === 'listening'
      || state === 'cancelArmed'
      || state === 'processing'
    )) {
      const error = errorFromCode('BUSY');
      if (typeof callbacks.onError === 'function') callbacks.onError(error);
      return false;
    }
    clearDeferredStart();

    let activeManager;
    try {
      activeManager = ensureManager();
    } catch (err) {
      fail(err.code ? err : errorFromCode('PLUGIN_UNAVAILABLE', err));
      return false;
    }

    const token = Date.now() + Math.random();
    clearProcessingTimers();
    clearBusyRetry();
    activeSession = {
      id: token,
      startedAt: Date.now(),
      started: false,
      canceled: false,
      cancelArmed: false,
      partialText: '',
      resultHandled: false,
      pendingStop: false,
      busyCleanupPending: false,
      busyError: null,
      stopGraceMs,
    };
    state = 'listening';
    lightHaptic();
    beginTimer(activeSession.id);
    emit();

    try {
      activeManager.start({
        duration: MAX_DURATION_MS,
        lang: 'zh_CN',
      });
      return true;
    } catch (err) {
      fail(mapPluginError(err));
      return false;
    }
  }

  function stop() {
    const session = activeSession;
    if (!session) return;
    if (state !== 'requesting' && state !== 'listening' && state !== 'cancelArmed') return;
    if (session.cancelArmed) {
      cancel('gesture');
      return;
    }
    if (!session.started) {
      if (session.busyCleanupPending || busyRetryTimer) {
        clearBusyRetry();
        schedulePendingStartCleanup();
        session.canceled = true;
        activeSession = null;
        startY = null;
        state = 'idle';
        lastIdleAt = Date.now();
        emit();
        if (typeof callbacks.onError === 'function') {
          callbacks.onError(errorFromCode('BUSY'));
        }
        return;
      }
      clearDurationTimer();
      state = 'processing';
      session.stopAt = Date.now();
      session.pendingStop = true;
      scheduleProcessingTimers(session.id);
      emit();
      return;
    }

    clearDurationTimer();
    state = 'processing';
    session.stopAt = Date.now();
    scheduleProcessingTimers(session.id);
    emit();
    scheduleGracefulStop(session);
  }

  function scheduleGracefulStop(session) {
    if (!manager || !session || session.canceled || session.resultHandled || stopGraceTimer) return;
    const runStop = () => {
      stopGraceTimer = null;
      if (!manager || activeSession !== session || session.canceled || session.resultHandled) return;
      try {
        manager.stop();
      } catch (err) {
        fail(mapPluginError(err));
      }
    };
    if (session.stopGraceMs > 0) stopGraceTimer = setTimeout(runStop, session.stopGraceMs);
    else runStop();
  }

  function cancel(reason = 'manual') {
    if (!activeSession) {
      if (deferredStart) {
        clearDeferredStart();
        state = 'idle';
        lastIdleAt = Date.now();
        emit();
        if (typeof callbacks.onCancel === 'function') {
          callbacks.onCancel({ reason });
        }
      }
      return;
    }

    const canceled = activeSession;
    canceled.canceled = true;
    activeSession = null;
    startY = null;
    clearDurationTimer();
    clearProcessingTimers();
    clearStopGrace();
    clearBusyRetry();
    state = 'idle';
    lastIdleAt = Date.now();
    emit();

    try {
      if (manager && canceled.started) {
        manager.stop();
      } else if (!canceled.started) {
        schedulePendingStartCleanup();
      }
    } catch (err) {
      // 取消后的底层 stop 失败不影响页面恢复
    }

    if (typeof callbacks.onCancel === 'function') {
      callbacks.onCancel({ reason });
    }
  }

  function handleStop(res) {
    if (!activeSession || activeSession.canceled || activeSession.resultHandled) return;
    if (!activeSession.started) return;
    clearProcessingTimers();
    clearStopGrace();

    const duration = Number(res && res.duration) || (Date.now() - activeSession.startedAt);
    const text = preferredTranscript(res && res.result, activeSession.partialText);

    clearDurationTimer();
    lastIdleAt = Date.now();

    if (duration < MIN_DURATION_MS) {
      fail(errorFromCode('TOO_SHORT'), { skipManagerStop: true });
      return;
    }
    if (!text) {
      fail(errorFromCode('EMPTY_RESULT'), { skipManagerStop: true });
      return;
    }

    activeSession.resultHandled = true;
    state = 'processing';
    emit();
    if (typeof callbacks.onFinal === 'function') {
      callbacks.onFinal({
        text,
        duration,
        provider: 'wechat_si',
      });
    }
  }

  function completeResult(text, duration, extra = {}) {
    const session = activeSession;
    if (!session || session.canceled || session.resultHandled) return false;

    session.resultHandled = true;
    clearDurationTimer();
    clearProcessingTimers();
    clearStopGrace();
    lastIdleAt = Date.now();
    state = 'processing';
    emit();

    if (typeof callbacks.onFinal === 'function') {
      callbacks.onFinal({
        text,
        duration,
        provider: 'wechat_si',
        ...extra,
      });
    }
    return true;
  }

  function scheduleProcessingTimers(token) {
    clearProcessingTimers();
    partialFallbackTimer = setTimeout(() => {
      const session = activeSession;
      if (
        !session
        || session.id !== token
        || session.canceled
        || session.resultHandled
        || state !== 'processing'
      ) {
        return;
      }

      const text = String(session.partialText || '').trim();
      if (text) {
        completeResult(
          text,
          Date.now() - session.startedAt,
          { partialFallback: true }
        );
      }
    }, partialFallbackMs);

    processingTimeoutTimer = setTimeout(() => {
      const session = activeSession;
      if (
        !session
        || session.id !== token
        || session.canceled
        || session.resultHandled
        || state !== 'processing'
      ) {
        return;
      }
      fail(errorFromCode('TIMEOUT'), { awaitStartCleanup: true });
    }, processingTimeoutMs);
  }

  function scheduleBusyRetry(token, originalError) {
    const session = activeSession;
    if (!session || session.id !== token || session.canceled || session.started) return;
    if (busyRetryTimer) return;

    if (busyRetryCount >= busyRetryDelays.length) {
      const busyError = mapPluginError(
        session.busyError || originalError || { retcode: -30011 }
      );
      busyError.code = 'BUSY';
      busyError.message = VOICE_ERRORS.BUSY.message;
      busyError.recoverable = true;
      fail(busyError, { awaitStartCleanup: true });
      return;
    }

    const delay = Math.max(Number(busyRetryDelays[busyRetryCount]) || 0, 0);
    busyRetryCount += 1;
    state = 'requesting';
    session.busyCleanupPending = true;
    emit();

    busyRetryTimer = setTimeout(() => {
      busyRetryTimer = null;
      const current = activeSession;
      if (!current || current.id !== token || current.canceled || current.started) return;
      if (current.cancelArmed) {
        cancel('gesture');
        return;
      }

      current.busyCleanupPending = false;
      try {
        manager.start({
          duration: MAX_DURATION_MS,
          lang: 'zh_CN',
        });
      } catch (err) {
        fail(mapPluginError(err));
      }
    }, delay);
  }

  function retryAfterBusy(token, originalError) {
    const session = activeSession;
    if (!session || session.id !== token || session.canceled || session.started) return;

    if (!session.busyError) session.busyError = originalError;
    session.busyCleanupPending = true;
    try {
      manager.stop();
    } catch (err) {
      // 旧任务已经不存在时，继续重试新的 start。
    }
    scheduleBusyRetry(token, originalError);
  }

  function updateCancelState(touch) {
    if (
      !activeSession
      || (state !== 'requesting' && state !== 'listening' && state !== 'cancelArmed')
    ) return;
    if (!touch || startY == null) return;

    const currentY = Number(touch.clientY);
    if (!Number.isFinite(currentY)) return;
    const armed = startY - currentY >= cancelPx;
    if (armed === activeSession.cancelArmed) return;

    activeSession.cancelArmed = armed;
    state = armed ? 'cancelArmed' : 'listening';
    if (armed) lightHaptic();
    emit();
  }

  function touchStart(e, options = {}) {
    if (options.cancelPx) cancelPx = Number(options.cancelPx) || cancelPx;
    if (!e || !e.touches || !e.touches[0]) return;
    startY = Number(e.touches[0].clientY);
  }

  function touchMove(e) {
    if (!e || !e.touches || !e.touches[0]) return;
    updateCancelState(e.touches[0]);
  }

  function touchEnd() {
    if (!activeSession) {
      if (deferredStart) {
        clearDeferredStart();
        state = 'idle';
        lastIdleAt = Date.now();
        emit();
      }
      startY = null;
      return;
    }
    stop();
    startY = null;
  }

  function touchCancel() {
    if (activeSession || deferredStart) cancel('touchcancel');
  }

  function destroy() {
    clearDurationTimer();
    clearProcessingTimers();
    clearStopGrace();
    clearBusyRetry();
    clearDeferredStart();
    if (manager) {
      const needsStartCleanup = pendingStartCleanup
        || (activeSession && !activeSession.started && !activeSession.resultHandled);
      try {
        if (
          activeSession
          && activeSession.started
          && !activeSession.canceled
          && !activeSession.resultHandled
        ) {
          manager.stop();
        }
      } catch (err) {
        // 页面卸载时忽略底层停止错误
      }
      manager.onStop = null;
      manager.onRecognize = null;
      if (needsStartCleanup) {
        manager.onStart = () => {
          try {
            manager.stop();
          } catch (err) {
            // 页面已经卸载，迟到的启动只能尽力停止。
          } finally {
            manager.onStart = null;
            manager.onError = null;
            manager = null;
          }
        };
        if (pendingStartCleanupTimer) {
          clearTimeout(pendingStartCleanupTimer);
          pendingStartCleanupTimer = null;
        }
        pendingStartCleanup = true;
        return;
      }
      manager.onStart = null;
      manager.onError = null;
    }
    manager = null;
    activeSession = null;
    startY = null;
    state = 'idle';
    lastIdleAt = Date.now();
  }

  function isGestureActive() {
    return state !== 'idle' || startY != null;
  }

  function release() {
    if (pendingStartCleanup || activeSession || !manager) return;
    try {
      manager.stop();
    } catch (err) {
      // 空闲态主动清理只用于回收插件残留任务。
    }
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
    release,
    isGestureActive,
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
  ensureRecordPermission,
  createVoiceSession,
};
