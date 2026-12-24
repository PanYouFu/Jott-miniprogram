'use strict';

const { createAuthenticator, toPublicUser } = require('./vendor/cloud-auth');
const { createProfileUpdater, profileFailure } = require('./profile');
const { createFeedbackSubmitter, feedbackFailure } = require('./feedback');
const { createAccountDeleter } = require('./account-deletion');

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
  const profileUpdater = createProfileUpdater({
    db,
    now: config.now,
    logger: config.logger,
    deleteFile: config.deleteFile
      || (typeof cloud.deleteFile === 'function' ? cloud.deleteFile.bind(cloud) : undefined)
  });
  const feedbackSubmitter = createFeedbackSubmitter({
    db,
    now: config.now,
    logger: config.logger
  });
  const accountDeleter = createAccountDeleter({
    db,
    deleteFile: config.deleteFile
      || (typeof cloud.deleteFile === 'function' ? cloud.deleteFile.bind(cloud) : undefined),
    logger: config.logger
  });

  function getTrustedContext() {
    try {
      return cloud.getWXContext();
    } catch (error) {
      return null;
    }
  }

  async function ensureUser() {
    const trustedContext = getTrustedContext();

    return authenticator.withAuthenticatedUser({
      trustedContext,
      allowedStatuses: ENSURE_USER_ALLOWED_STATUSES,
      handler: ({ user }) => ({
        success: true,
        user: toPublicUser(user)
      })
    });
  }

  async function updateProfile(event) {
    const trustedContext = getTrustedContext();
    return authenticator.withAuthenticatedUser({
      trustedContext,
      handler: async (authContext) => {
        try {
          const result = await profileUpdater.update({
            ...authContext,
            envId: trustedContext && trustedContext.ENV
          }, event);
          if (!result.success) return result;
          return {
            success: true,
            user: toPublicUser(result.user)
          };
        } catch (error) {
          return profileFailure('PROFILE_UPDATE_FAILED');
        }
      }
    });
  }

  async function submitFeedback(event) {
    const trustedContext = getTrustedContext();
    return authenticator.withAuthenticatedUser({
      trustedContext,
      allowedStatuses: ENSURE_USER_ALLOWED_STATUSES,
      handler: async ({ uid }) => {
        try {
          return await feedbackSubmitter.submit(uid, event);
        } catch (error) {
          return feedbackFailure('FEEDBACK_SUBMIT_FAILED');
        }
      }
    });
  }

  async function deleteAccount() {
    const trustedContext = getTrustedContext();
    return authenticator.withAuthenticatedUser({
      trustedContext,
      allowedStatuses: ENSURE_USER_ALLOWED_STATUSES,
      handler: ({ uid, identity }) => accountDeleter.deleteCurrent(uid, identity && identity._id)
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

    switch (input.action) {
      case 'ensureUser':
        return ensureUser();
      case 'updateProfile':
        return updateProfile(input);
      case 'submitFeedback':
        return submitFeedback(input);
      case 'deleteAccount':
        return deleteAccount();
      default:
        return {
          success: false,
          code: 'INVALID_ACTION',
          error: `未知的 action: ${input.action}`,
          retryable: false
        };
    }
  }

  return {
    ensureUser,
    updateProfile,
    submitFeedback,
    main
  };
}

module.exports = {
  ENSURE_USER_ALLOWED_STATUSES,
  createUserAccount
};
