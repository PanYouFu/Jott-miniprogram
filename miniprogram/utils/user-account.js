/**
 * 当前用户的非阻塞预取。
 *
 * 这里只负责发起 ensureUser 和合并并发调用，不是鉴权边界：
 * 每个业务云函数仍须在服务端独立解析 uid。
 */

function invalidResponse(result) {
  return {
    success: false,
    code: (result && result.code) || 'INVALID_RESPONSE',
    error: (result && result.error) || '账号服务返回异常',
    retryable: Boolean(result && result.retryable)
  };
}

function createEnsureUser(callFunction) {
  let inflight = null;

  return function ensureUser() {
    if (inflight) return inflight;

    let request;
    try {
      const options = {
        name: 'userAccount',
        data: { action: 'ensureUser' }
      };
      request = typeof callFunction === 'function'
        ? callFunction(options)
        : wx.cloud.callFunction(options);
    } catch (error) {
      request = Promise.reject(error);
    }

    inflight = Promise.resolve(request)
      .then((response) => {
        const result = response && response.result;
        if (!result || result.success !== true || !result.user || !result.user.uid) {
          return invalidResponse(result);
        }
        return result;
      })
      .catch(() => ({
        success: false,
        code: 'AUTH_UNAVAILABLE',
        error: '账号服务暂不可用，请稍后重试',
        retryable: true
      }))
      .finally(() => {
        inflight = null;
      });

    return inflight;
  };
}

module.exports = {
  createEnsureUser,
  ensureUser: createEnsureUser()
};
