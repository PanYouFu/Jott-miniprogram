'use strict';

const MESSAGES = Object.freeze({
  AUTH_UNAUTHENTICATED: '未获取到可信登录身份',
  AUTH_IDENTITY_INACTIVE: '当前登录身份不可用',
  AUTH_ACCOUNT_PENDING_DELETION: '账号正在注销处理中，当前操作暂不可用',
  AUTH_ACCOUNT_DISABLED: '账号已停用',
  AUTH_ACCOUNT_UNAVAILABLE: '账号当前不可用',
  AUTH_UNAVAILABLE: '账号服务暂不可用，请稍后重试'
});

class AuthError extends Error {
  constructor(code, message) {
    super(message || MESSAGES[code] || MESSAGES.AUTH_UNAVAILABLE);
    this.name = 'AuthError';
    this.code = code || 'AUTH_UNAVAILABLE';
  }
}

function toAuthFailure(code) {
  const safeCode = MESSAGES[code] ? code : 'AUTH_UNAVAILABLE';
  return {
    success: false,
    code: safeCode,
    error: MESSAGES[safeCode],
    retryable: safeCode === 'AUTH_UNAVAILABLE'
  };
}

module.exports = {
  AuthError,
  MESSAGES,
  toAuthFailure
};
