'use strict';

const crypto = require('crypto');
const { AuthError, toAuthFailure } = require('./errors');
const { identityDocumentId, normalizeWechatMpIdentity } = require('./identity');

const DEFAULT_ALLOWED_STATUSES = Object.freeze(['active']);
const CALLER_SELECTABLE_STATUSES = Object.freeze(['active', 'pending_deletion']);
const TRANSACTION_RETRIES = 5;

function createUid() {
  return `u${crypto.randomBytes(16).toString('hex').slice(0, 31)}`;
}

function isDocumentNotFound(error) {
  const message = String(
    (error && (error.errMsg || error.message)) || error || ''
  );
  return /document with _id .* does not exist/i.test(message);
}

async function readOptional(reference) {
  try {
    const result = await reference.get();
    return result && result.data ? result.data : null;
  } catch (error) {
    if (isDocumentNotFound(error)) return null;
    throw error;
  }
}

function storedIdentityMatches(stored, identity) {
  return Boolean(
    stored
    && stored.provider === identity.provider
    && stored.app_id === identity.appId
    && stored.subject === identity.subject
  );
}

function failureForStatus(status) {
  if (status === 'pending_deletion') {
    return new AuthError('AUTH_ACCOUNT_PENDING_DELETION');
  }
  if (status === 'disabled') {
    return new AuthError('AUTH_ACCOUNT_DISABLED');
  }
  return new AuthError('AUTH_ACCOUNT_UNAVAILABLE');
}

function existingResolution(storedIdentity, user) {
  return {
    uid: user._id || storedIdentity.uid,
    user,
    identity: storedIdentity,
    created: false
  };
}

/**
 * 创建一次云函数实例内共享的鉴权器。
 *
 * resolveUid 只在身份不存在时建用户，并把用户与身份放在同一事务中。
 * 身份 _id 是并发请求共同争用的唯一文档，冲突后重试会读到已提交的 uid。
 */
function createAuthenticator(options) {
  const config = options || {};
  const db = config.db;
  const now = typeof config.now === 'function' ? config.now : () => new Date();
  const makeUid = typeof config.createUid === 'function' ? config.createUid : createUid;
  const logger = config.logger || console;

  if (!db || typeof db.runTransaction !== 'function') {
    throw new TypeError('database with runTransaction is required');
  }

  async function resolveUid(identity) {
    const identityId = identityDocumentId(identity);
    const candidateUid = makeUid();

    // 已登录用户的映射是只读查询，不占用事务；只有首次建立映射才需要并发事务。
    const stored = await readOptional(db.collection('user_identities').doc(identityId));
    if (stored) {
      if (!storedIdentityMatches(stored, identity) || !stored.uid) {
        throw new AuthError('AUTH_UNAVAILABLE');
      }
      const user = await readOptional(db.collection('users').doc(stored.uid));
      if (!user) throw new AuthError('AUTH_UNAVAILABLE');
      return existingResolution(stored, user);
    }

    return db.runTransaction(async (transaction) => {
      const identities = transaction.collection('user_identities');
      const users = transaction.collection('users');
      const storedIdentity = await readOptional(identities.doc(identityId));

      if (storedIdentity) {
        if (!storedIdentityMatches(storedIdentity, identity) || !storedIdentity.uid) {
          throw new AuthError('AUTH_UNAVAILABLE');
        }

        const user = await readOptional(users.doc(storedIdentity.uid));
        if (!user) {
          throw new AuthError('AUTH_UNAVAILABLE');
        }

        return existingResolution(storedIdentity, user);
      }

      const createdAt = now();
      const uid = candidateUid;
      const userData = {
        nickname: 'Jott 用户',
        avatar_cloud_path: null,
        status: 'active',
        theme: 'warm',
        theme_explicit: false,
        profile_completed_at: null,
        created_at: createdAt,
        updated_at: createdAt
      };
      const identityData = {
        uid,
        provider: identity.provider,
        subject: identity.subject,
        app_id: identity.appId,
        union_id: identity.unionId || null,
        phone_hash: null,
        phone_ciphertext: null,
        phone_masked: null,
        verified_at: null,
        status: 'active',
        created_at: createdAt
      };

      await users.doc(uid).set({ data: userData });
      await identities.doc(identityId).set({ data: identityData });

      return {
        uid,
        user: Object.assign({ _id: uid }, userData),
        identity: Object.assign({ _id: identityId }, identityData),
        created: true
      };
    }, TRANSACTION_RETRIES);
  }

  async function authenticate(trustedContext, allowedStatuses) {
    let identity;
    try {
      identity = normalizeWechatMpIdentity(trustedContext);
    } catch (error) {
      return {
        ok: false,
        failure: toAuthFailure(
          error instanceof AuthError ? error.code : 'AUTH_UNAUTHENTICATED'
        )
      };
    }

    let resolved;
    try {
      resolved = await resolveUid(identity);
    } catch (error) {
      const code = error instanceof AuthError ? error.code : 'AUTH_UNAVAILABLE';
      if (!(error instanceof AuthError)) {
        // 不记录异常正文；底层驱动错误可能包含文档 ID。
        logger.error('[cloud-auth] identity resolution failed');
      }
      return { ok: false, failure: toAuthFailure(code) };
    }

    if (!resolved.identity || resolved.identity.status !== 'active') {
      return { ok: false, failure: toAuthFailure('AUTH_IDENTITY_INACTIVE') };
    }

    const userStatus = resolved.user && resolved.user.status;
    if (!CALLER_SELECTABLE_STATUSES.includes(userStatus)) {
      const error = failureForStatus(userStatus);
      return { ok: false, failure: toAuthFailure(error.code) };
    }

    const allowed = Array.isArray(allowedStatuses) && allowedStatuses.length
      ? new Set(
        allowedStatuses.filter((status) => CALLER_SELECTABLE_STATUSES.includes(status))
      )
      : new Set(DEFAULT_ALLOWED_STATUSES);
    if (!allowed.has(userStatus)) {
      const error = failureForStatus(userStatus);
      return { ok: false, failure: toAuthFailure(error.code) };
    }

    return {
      ok: true,
      context: {
        uid: resolved.uid,
        user: resolved.user,
        identity: resolved.identity
      }
    };
  }

  async function withAuthenticatedUser(request) {
    const input = request && typeof request === 'object' ? request : {};
    if (typeof input.handler !== 'function') {
      throw new TypeError('authenticated handler is required');
    }

    const authResult = await authenticate(input.trustedContext, input.allowedStatuses);
    if (!authResult.ok) return authResult.failure;

    return input.handler(authResult.context);
  }

  return {
    authenticate,
    resolveUid,
    withAuthenticatedUser
  };
}

module.exports = {
  DEFAULT_ALLOWED_STATUSES,
  TRANSACTION_RETRIES,
  createAuthenticator,
  createUid,
  isDocumentNotFound
};
