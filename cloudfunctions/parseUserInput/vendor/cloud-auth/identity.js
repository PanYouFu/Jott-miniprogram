'use strict';

const crypto = require('crypto');
const { AuthError } = require('./errors');

function nonEmptyString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 只读取微信云函数提供的可信上下文字段。
 * event 中的 uid、openid、appId 不进入这里。
 */
function normalizeWechatMpIdentity(trustedContext) {
  const context = trustedContext && typeof trustedContext === 'object'
    ? trustedContext
    : {};
  const appId = nonEmptyString(context.APPID);
  const subject = nonEmptyString(context.OPENID);

  if (!appId || !subject) {
    throw new AuthError('AUTH_UNAUTHENTICATED');
  }

  return {
    provider: 'wechat_mp',
    appId,
    subject,
    unionId: nonEmptyString(context.UNIONID) || null
  };
}

/**
 * 身份文档主键由渠道三元组确定性生成。
 * 文档 ID 保持 32 字符，且不暴露原始 openid。
 */
function identityDocumentId(identity) {
  if (!identity || typeof identity !== 'object') {
    throw new TypeError('identity is required');
  }

  const provider = nonEmptyString(identity.provider);
  const appId = nonEmptyString(identity.appId);
  const subject = nonEmptyString(identity.subject);
  if (!provider || !subject) {
    throw new TypeError('identity provider and subject are required');
  }

  const digest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify(['jott:user_identity:v1', provider, appId, subject]),
      'utf8'
    )
    .digest('hex');

  return `i${digest.slice(0, 31)}`;
}

module.exports = {
  identityDocumentId,
  normalizeWechatMpIdentity
};
