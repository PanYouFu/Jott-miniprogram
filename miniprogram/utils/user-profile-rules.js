'use strict';

const DEFAULT_NICKNAME = 'Jott 用户';
const THEMES = Object.freeze(['morning', 'warm']);
const DEFAULT_THEME = 'morning';
const MAX_NICKNAME_LENGTH = 20;
const DISALLOWED_NICKNAME_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/u;

function normalizeNickname(value) {
  if (typeof value !== 'string') return null;
  return value.trim().normalize('NFC');
}

function validateNickname(value) {
  const normalized = normalizeNickname(value);
  if (normalized === null) {
    return { ok: false, code: 'NICKNAME_INVALID' };
  }

  const length = Array.from(normalized).length;
  if (
    length < 1
    || length > MAX_NICKNAME_LENGTH
    || DISALLOWED_NICKNAME_CHARS.test(normalized)
  ) {
    return { ok: false, code: 'NICKNAME_INVALID' };
  }

  return { ok: true, value: normalized };
}

function needsProfileCompletion(nickname, avatarCloudPath) {
  if (typeof avatarCloudPath === 'string' && avatarCloudPath.trim()) {
    return true;
  }
  const normalized = normalizeNickname(nickname);
  return normalized !== null && normalized !== DEFAULT_NICKNAME;
}

function validateTheme(value) {
  if (!THEMES.includes(value)) {
    return { ok: false, code: 'THEME_INVALID' };
  }
  return { ok: true, value };
}

function publicTheme(value) {
  return validateTheme(value).ok ? value : DEFAULT_THEME;
}

module.exports = {
  DEFAULT_NICKNAME,
  DEFAULT_THEME,
  THEMES,
  MAX_NICKNAME_LENGTH,
  normalizeNickname,
  validateNickname,
  validateTheme,
  publicTheme,
  needsProfileCompletion
};
