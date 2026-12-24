'use strict';

const crypto = require('crypto');
const {
  FEEDBACK_MESSAGES,
  validateFeedback
} = require('./vendor/user-feedback-rules');
const { isDocumentNotFound } = require('./vendor/cloud-auth/auth');

const FEEDBACK_ID_PATTERN = /^[0-9a-f]{32}$/;
const APP_VERSION_PATTERN = /^[0-9A-Za-z._-]{1,32}$/;
const ENV_VERSIONS = new Set(['develop', 'trial', 'release']);
const RETRYABLE_CODES = new Set(['FEEDBACK_SUBMIT_FAILED']);

function feedbackFailure(code) {
  const safeCode = FEEDBACK_MESSAGES[code] ? code : 'FEEDBACK_SUBMIT_FAILED';
  return {
    success: false,
    code: safeCode,
    error: FEEDBACK_MESSAGES[safeCode],
    retryable: RETRYABLE_CODES.has(safeCode)
  };
}

function cleanAppVersion(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!APP_VERSION_PATTERN.test(text)) return null;
  return text;
}

function cleanEnvVersion(value) {
  return typeof value === 'string' && ENV_VERSIONS.has(value) ? value : null;
}

function feedbackDocumentId(uid, feedbackId) {
  const digest = crypto.createHash('sha256')
    .update(`jott:user_feedback:v1\u0000${uid}\u0000${feedbackId}`)
    .digest('hex');
  return `f${digest.slice(0, 31)}`;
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

function createFeedbackSubmitter(options) {
  const config = options || {};
  const db = config.db;
  const now = typeof config.now === 'function' ? config.now : () => new Date();
  const logger = config.logger || console;

  if (!db || typeof db.runTransaction !== 'function') {
    throw new TypeError('database with runTransaction is required');
  }

  async function submit(uid, event) {
    const input = event && typeof event === 'object' ? event : {};
    const feedbackId = typeof input.feedbackId === 'string' ? input.feedbackId.trim() : '';
    if (!uid || !FEEDBACK_ID_PATTERN.test(feedbackId)) {
      return feedbackFailure('FEEDBACK_INPUT_INVALID');
    }

    const validation = validateFeedback(input.content);
    if (!validation.ok) return feedbackFailure(validation.code);

    const id = feedbackDocumentId(uid, feedbackId);
    const at = now();
    const appVersion = cleanAppVersion(input.appVersion);
    const envVersion = cleanEnvVersion(input.envVersion);

    try {
      await db.runTransaction(async (transaction) => {
        const reference = transaction.collection('user_feedback').doc(id);
        const existing = await readOptional(reference);
        if (existing) return;
        await reference.set({
          data: {
            uid,
            content: validation.value,
            app_version: appVersion,
            env_version: envVersion,
            platform: 'wechat_mp',
            status: 'new',
            created_at: at,
            updated_at: at
          }
        });
      });
      return { success: true };
    } catch (error) {
      try {
        logger.error('[user-feedback] submit failed');
      } catch (logError) {
        // 不记录敏感正文
      }
      return feedbackFailure('FEEDBACK_SUBMIT_FAILED');
    }
  }

  return { submit };
}

module.exports = {
  APP_VERSION_PATTERN,
  ENV_VERSIONS,
  FEEDBACK_ID_PATTERN,
  cleanAppVersion,
  cleanEnvVersion,
  createFeedbackSubmitter,
  feedbackDocumentId,
  feedbackFailure
};
