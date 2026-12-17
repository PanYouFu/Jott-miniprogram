'use strict';

const MAX_FEEDBACK_LENGTH = 150;
const DISALLOWED_FEEDBACK_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u;

const FEEDBACK_MESSAGES = Object.freeze({
  FEEDBACK_EMPTY: '请先填写反馈内容',
  FEEDBACK_TOO_LONG: '反馈内容不能超过 150 字',
  FEEDBACK_INVALID: '反馈内容包含不支持的字符',
  FEEDBACK_INPUT_INVALID: '反馈参数无效，请重试',
  FEEDBACK_SUBMIT_FAILED: '反馈提交失败，请稍后重试'
});

function normalizeFeedback(value) {
  if (typeof value !== 'string') return null;
  return value
    .replace(/\r\n?/g, '\n')
    .trim()
    .normalize('NFC');
}

function countFeedbackChars(value) {
  return Array.from(value === null || value === undefined ? '' : String(value)).length;
}

function limitFeedbackInput(value, max = MAX_FEEDBACK_LENGTH) {
  return Array.from(value === null || value === undefined ? '' : String(value))
    .slice(0, max)
    .join('');
}

function validateFeedback(value) {
  const normalized = normalizeFeedback(value);
  if (normalized === null) {
    return { ok: false, code: 'FEEDBACK_INVALID' };
  }
  if (!normalized) {
    return { ok: false, code: 'FEEDBACK_EMPTY' };
  }
  const length = countFeedbackChars(normalized);
  if (length > MAX_FEEDBACK_LENGTH) {
    return { ok: false, code: 'FEEDBACK_TOO_LONG' };
  }
  if (DISALLOWED_FEEDBACK_CHARS.test(normalized)) {
    return { ok: false, code: 'FEEDBACK_INVALID' };
  }
  return { ok: true, value: normalized, length };
}

module.exports = {
  FEEDBACK_MESSAGES,
  MAX_FEEDBACK_LENGTH,
  countFeedbackChars,
  limitFeedbackInput,
  normalizeFeedback,
  validateFeedback
};
