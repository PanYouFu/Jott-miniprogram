/**
 * 反馈建议客户端规则与提交封装。
 */

const {
  FEEDBACK_MESSAGES,
  validateFeedback
} = require('./user-feedback-rules');

const FEEDBACK_ID_PATTERN = /^[0-9a-f]{32}$/;

function createFeedbackId(randomValue) {
  const random = typeof randomValue === 'function' ? randomValue : Math.random;
  let id = '';
  for (let index = 0; index < 32; index += 1) {
    const raw = Number(random());
    const value = Number.isFinite(raw) ? Math.max(0, Math.min(0.999999999, raw)) : 0;
    id += Math.floor(value * 16).toString(16);
  }
  return id;
}

function failure(code, retryable) {
  const safeCode = FEEDBACK_MESSAGES[code] ? code : 'FEEDBACK_SUBMIT_FAILED';
  return {
    success: false,
    code: safeCode,
    error: FEEDBACK_MESSAGES[safeCode],
    retryable: Boolean(retryable)
  };
}

function createFeedbackSender(options) {
  const config = options || {};
  const callFunction = typeof config.callFunction === 'function'
    ? config.callFunction
    : (request) => wx.cloud.callFunction(request);
  const generateId = typeof config.generateId === 'function'
    ? config.generateId
    : () => createFeedbackId();

  async function submit(input) {
    const data = input && typeof input === 'object' ? input : {};
    const validation = validateFeedback(data.content);
    if (!validation.ok) return failure(validation.code, false);

    const suppliedId = typeof data.feedbackId === 'string' ? data.feedbackId.trim() : '';
    const feedbackId = FEEDBACK_ID_PATTERN.test(suppliedId) ? suppliedId : generateId();
    if (!FEEDBACK_ID_PATTERN.test(feedbackId)) return failure('FEEDBACK_INPUT_INVALID', false);

    const info = data.appInfo && typeof data.appInfo === 'object' ? data.appInfo : {};
    try {
      const response = await callFunction({
        name: 'userAccount',
        data: {
          action: 'submitFeedback',
          feedbackId,
          content: validation.value,
          appVersion: info.version || null,
          envVersion: info.envVersion || null
        }
      });
      const result = response && response.result;
      if (result && result.success === true) {
        return { success: true, feedbackId };
      }
      const code = result && result.code ? result.code : 'FEEDBACK_SUBMIT_FAILED';
      return {
        success: false,
        code,
        error: (result && result.error) || FEEDBACK_MESSAGES[code] || FEEDBACK_MESSAGES.FEEDBACK_SUBMIT_FAILED,
        retryable: Boolean(result && result.retryable)
      };
    } catch (error) {
      return failure('FEEDBACK_SUBMIT_FAILED', true);
    }
  }

  return { submit };
}

module.exports = {
  FEEDBACK_ID_PATTERN,
  createFeedbackId,
  createFeedbackSender,
  failure
};
