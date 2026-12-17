'use strict';

const { AuthError, MESSAGES, toAuthFailure } = require('./errors');
const { createAuthenticator, createUid } = require('./auth');
const { identityDocumentId, normalizeWechatMpIdentity } = require('./identity');
const { toPublicUser } = require('./profile');

module.exports = {
  AuthError,
  MESSAGES,
  createAuthenticator,
  createUid,
  identityDocumentId,
  normalizeWechatMpIdentity,
  toAuthFailure,
  toPublicUser
};
