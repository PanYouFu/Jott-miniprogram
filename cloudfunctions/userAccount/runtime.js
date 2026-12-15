'use strict';

const { createAuthenticator, toPublicUser } = require('./vendor/cloud-auth');

const ENSURE_USER_ALLOWED_STATUSES = Object.freeze(['active', 'pending_deletion']);

function createUserAccount(options) {
  const config = options || {};
  const cloud = config.cloud;
  const db = config.db;

  if (!cloud || typeof cloud.getWXContext !== 'function') {
    throw new TypeError('cloud.getWXContext is required');
  }

  const authenticator = createAuthenticator({
    db,
    now: config.now,
    createUid: config.createUid,
    logger: config.logger
  });

  async function ensureUser() {
    let trustedContext;
    try {
      trustedContext = cloud.getWXContext();
    } catch (error) {
      trustedContext = null;
    }

    return authenticator.withAuthenticatedUser({
      trustedContext,
      allowedStatuses: ENSURE_USER_ALLOWED_STATUSES,
      handler: ({ user }) => ({
        success: true,
        user: toPublicUser(user)
      })
    });
  }

  async function main(event) {
    const input = event && typeof event === 'object' ? event : {};
    if (!input.action) {
      return {
        success: false,
        code: 'INVALID_ACTION',
        error: '缺少必填参数: action',
        retryable: false
      };
    }

    if (input.action !== 'ensureUser') {
      return {
        success: false,
        code: 'INVALID_ACTION',
        error: `未知的 action: ${input.action}`,
        retryable: false
      };
    }

    return ensureUser();
  }

  return {
    ensureUser,
    main
  };
}

module.exports = {
  ENSURE_USER_ALLOWED_STATUSES,
  createUserAccount
};
