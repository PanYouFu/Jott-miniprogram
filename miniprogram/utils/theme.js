'use strict';

const THEMES = Object.freeze({ MORNING: 'morning', WARM: 'warm' });
const DEFAULT_THEME = THEMES.WARM;
const STORAGE_KEY = 'jott.theme';
const LABELS = Object.freeze({ morning: '晨光', warm: '暖纸' });

// 与 app.wxss 的 CSS 变量一一对应；check-theme.js 校验两侧一致。
const PALETTES = Object.freeze({
  morning: Object.freeze({
    bg: '#faf9f7', bgRgb: '250, 249, 247',
    surface: '#f5f3f1', surfaceLow: '#efeeeb', card: '#ffffff',
    text: '#1b1c1b', textSecondary: '#424844', textMuted: '#727974',
    primary: '#465d50', primaryLight: '#ddf7e6',
    primaryContainer: '#ddf7e6', onPrimaryContainer: '#1f3529',
    action: '#ddf7e6', onAction: '#1f3529',
    ai: '#465d50', aiLight: '#e9f3eb',
    danger: '#ba1a1a', dangerLight: '#ffedea',
    dangerContainer: '#ffedea', onDangerContainer: '#690005',
    success: '#465d50', successLight: '#ddf7e6',
    outlineVariant: '#dde2de',
    bubble: '#f5efe8', bubbleText: '#1b1c1b',
    bubbleTimeBg: '#465d50', bubbleTimeText: '#ffffff',
    undoBg: '#1f3529', undoText: '#faf9f7', undoAction: '#ddf7e6',
    shadowRgb: '27, 28, 27', primaryRgb: '70, 93, 80',
    bubbleRgb: '245, 239, 232', onActionRgb: '31, 53, 41'
  }),
  warm: Object.freeze({
    bg: '#fff8f3', bgRgb: '255, 248, 243',
    surface: '#fdf2e7', surfaceLow: '#f7ece1', card: '#ffffff',
    text: '#201b14', textSecondary: '#504539', textMuted: '#827568',
    primary: '#9b6e35', primaryLight: '#f59e0b',
    primaryContainer: '#fcddbd', onPrimaryContainer: '#201b14',
    action: '#9b6e35', onAction: '#060606',
    ai: '#5b6230', aiLight: '#f1f3e6',
    danger: '#ba1a1a', dangerLight: '#ffedea',
    dangerContainer: '#ffedea', onDangerContainer: '#690005',
    success: '#006d4a', successLight: '#69f6b8',
    outlineVariant: '#d4c4b5',
    bubble: '#fcddbd', bubbleText: '#281805',
    bubbleTimeBg: '#7f561f', bubbleTimeText: '#ffffff',
    undoBg: '#393125', undoText: '#fff8f3', undoAction: '#fcddbd',
    shadowRgb: '32, 27, 20', primaryRgb: '155, 110, 53',
    bubbleRgb: '252, 221, 189', onActionRgb: '6, 6, 6'
  })
});

const ICON_TOKENS = Object.freeze({
  text: 'text', secondary: 'textSecondary', muted: 'textMuted',
  primary: 'primary', 'on-primary': '#ffffff',
  'on-action': 'onAction', ai: 'ai', danger: 'danger',
  'danger-strong': 'onDangerContainer'
});

function normalizeTheme(value) {
  return value === THEMES.MORNING ? THEMES.MORNING : DEFAULT_THEME;
}

function readCachedTheme() {
  try {
    if (typeof wx !== 'undefined' && wx.getStorageSync) {
      return normalizeTheme(wx.getStorageSync(STORAGE_KEY));
    }
  } catch (error) {}
  return DEFAULT_THEME;
}

let currentTheme = readCachedTheme();
const listeners = new Set();
let switching = null;

function getTheme() { return currentTheme; }
function getThemeLabel(theme = currentTheme) { return LABELS[normalizeTheme(theme)]; }
function getNextTheme(theme = currentTheme) {
  return normalizeTheme(theme) === THEMES.MORNING ? THEMES.WARM : THEMES.MORNING;
}
function getPalette(theme = currentTheme) { return PALETTES[normalizeTheme(theme)]; }

function applyTheme(value, options = {}) {
  const next = normalizeTheme(value);
  currentTheme = next;
  if (options.persist !== false) {
    try {
      if (typeof wx !== 'undefined' && wx.setStorageSync) wx.setStorageSync(STORAGE_KEY, next);
    } catch (error) {}
  }
  const palette = getPalette(next);
  try {
    if (typeof wx !== 'undefined' && wx.setBackgroundColor) {
      wx.setBackgroundColor({
        backgroundColor: palette.bg,
        backgroundColorTop: palette.bg,
        backgroundColorBottom: palette.bg
      });
    }
  } catch (error) {}
  try {
    if (typeof getCurrentPages === 'function') {
      getCurrentPages().forEach((page) => {
        if (page && typeof page.setData === 'function') page.setData({ theme: next });
      });
    }
  } catch (error) {}
  listeners.forEach((listener) => {
    try { listener(next); } catch (error) {}
  });
  return next;
}

function syncPageTheme(page) {
  if (page && typeof page.setData === 'function') page.setData({ theme: currentTheme });
  return currentTheme;
}

function subscribeTheme(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function resolveIconColor(color) {
  const key = ICON_TOKENS[color];
  if (key && key.startsWith('#')) return key;
  if (key) return getPalette()[key];
  if (typeof color === 'string' && /^#[0-9a-f]{3,8}$/i.test(color)) return color;
  return getPalette().text;
}

async function persistTheme(theme, callFunction) {
  const value = normalizeTheme(theme);
  const send = typeof callFunction === 'function'
    ? callFunction
    : (options) => wx.cloud.callFunction(options);
  try {
    const response = await send({
      name: 'userAccount',
      data: { action: 'updateProfile', theme: value }
    });
    const result = response && response.result;
    if (result && result.success === true && result.user && result.user.uid) {
      return { success: true, user: result.user };
    }
    return {
      success: false,
      code: (result && result.code) || 'PROFILE_UPDATE_FAILED',
      error: (result && result.error) || '切换失败，请重试',
      retryable: Boolean(result && result.retryable)
    };
  } catch (error) {
    return { success: false, code: 'PROFILE_UPDATE_FAILED', error: '切换失败，请重试', retryable: true };
  }
}

function toggleTheme(callFunction) {
  if (switching) return switching;
  const previous = currentTheme;
  const next = getNextTheme(previous);
  applyTheme(next);
  switching = persistTheme(next, callFunction).then((result) => {
    if (result.success) {
      const saved = applyTheme(result.user.theme || next);
      return { ...result, theme: saved };
    }
    applyTheme(previous);
    return { ...result, theme: previous };
  }).finally(() => { switching = null; });
  return switching;
}

module.exports = {
  THEMES, DEFAULT_THEME, STORAGE_KEY, LABELS, PALETTES,
  normalizeTheme, readCachedTheme, getTheme, getThemeLabel, getNextTheme,
  getPalette, applyTheme, syncPageTheme, subscribeTheme, resolveIconColor,
  persistTheme, toggleTheme
};
