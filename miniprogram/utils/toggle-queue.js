/**
 * toggle 写入队列
 *
 * 解决的问题：
 *   1. 完成/恢复是乐观更新，云端写入可以合并、防抖；
 *   2. 页面离开或关闭清单前，必须能可靠地等待「已排队的写入」真正发完，
 *      而不是在已有 drain 进行中时直接返回。
 *
 * 单飞（single-flight）：drain 进行中再次 flush()，返回同一个 Promise。
 */

const DEFAULT_DEBOUNCE = 800;
const DEFAULT_RETRY = 1500;
const IDLE_POLL = 50;

function createToggleQueue({
  call,
  debounce = DEFAULT_DEBOUNCE,
  retryDelay = DEFAULT_RETRY,
  maxRetries = 5,
  timers,
} = {}) {
  if (typeof call !== 'function') {
    throw new Error('createToggleQueue: call(taskId, status) is required');
  }

  const setTimer = (timers && timers.setTimeout) || setTimeout;
  const clearTimer = (timers && timers.clearTimeout) || clearTimeout;

  const pending = new Map();   // taskId -> 最新 status
  const attempts = new Map();  // taskId -> transport 失败次数
  let timer = null;
  let inflight = null;
  let disposed = false;

  function clearDebounce() {
    if (timer) {
      clearTimer(timer);
      timer = null;
    }
  }

  function schedule(delay) {
    if (disposed) return;
    clearDebounce();
    timer = setTimer(() => {
      timer = null;
      drain();
    }, delay);
  }

  /** 单次 drain；进行中再次调用返回同一个 Promise */
  function drain() {
    if (inflight) return inflight;
    if (pending.size === 0) return Promise.resolve();

    inflight = (async () => {
      let failed = false;

      for (const [taskId, status] of [...pending]) {
        // 期间被改成别的状态 → 跳过旧状态
        if (pending.get(taskId) !== status) continue;

        try {
          const res = await call(taskId, status);
          if (res && res.success) {
            if (pending.get(taskId) === status) pending.delete(taskId);
            attempts.delete(taskId);
          } else {
            // 云端明确的业务拒绝（任务已关闭/无权）：不重试，避免毒化整个队列
            if (pending.get(taskId) === status) pending.delete(taskId);
            attempts.delete(taskId);
            console.warn('[Jott] toggleTask 被拒绝:', taskId, status, res && res.error);
          }
        } catch (e) {
          const count = (attempts.get(taskId) || 0) + 1;
          attempts.set(taskId, count);

          if (count >= maxRetries) {
            if (pending.get(taskId) === status) pending.delete(taskId);
            attempts.delete(taskId);
            console.warn('[Jott] toggleTask 重试耗尽:', taskId, status, e);
          } else {
            failed = true;
          }
        }
      }

      if (!disposed && pending.size > 0) {
        schedule(failed ? retryDelay : 0);
      }
    })().finally(() => {
      inflight = null;
    });

    return inflight;
  }

  /** 立即触发一次 drain；如果已经在跑，返回同一个 Promise */
  function flush() {
    clearDebounce();
    return drain();
  }

  /**
   * 等队列清空（或超时）
   * @returns {Promise<boolean>}
   */
  function whenIdle({ timeout = 2500 } = {}) {
    if (pending.size === 0) return Promise.resolve(true);

    flush();

    return new Promise((resolve) => {
      const maxTicks = Math.max(1, Math.ceil(timeout / IDLE_POLL));
      let ticks = 0;
      let poll = null;
      let settled = false;

      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (poll) clearTimer(poll);
        resolve(value);
      };

      const check = () => {
        if (pending.size === 0) return finish(true);
        if (ticks >= maxTicks) return finish(false);
        ticks += 1;

        // 兜底：没有 in-flight 也没有重试计时器时，立刻推一次
        if (!inflight && !timer && !disposed) schedule(0);

        poll = setTimer(check, IDLE_POLL);
      };

      poll = setTimer(check, IDLE_POLL);
    });
  }

  function hasPending() {
    return pending.size > 0;
  }

  /**
   * 页面销毁：清定时器；drain=true 时做最后一次尽力发送（不再重试）
   * 关键：若已有 drain 进行中，必须等它结束后再把「之后排队的」条目发一遍，
   * 否则 dispose 会静默丢掉这些写入。
   * @returns {Promise<void>}
   */
  function dispose({ drain: shouldDrain = true } = {}) {
    disposed = true;
    clearDebounce();

    if (!shouldDrain) return Promise.resolve();

    const current = inflight || Promise.resolve();
    return current.then(() => {
      if (pending.size === 0) return undefined;
      return inflight ? undefined : drain();
    });
  }

  return {
    set(taskId, status) {
      if (disposed) return;
      pending.set(taskId, status);
      schedule(debounce);
    },
    flush,
    whenIdle,
    hasPending,
    dispose,
  };
}

module.exports = { createToggleQueue };
