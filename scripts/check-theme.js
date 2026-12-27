'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PALETTE_VARS = {
  bg: 'bg', bgRgb: 'bg-rgb', surface: 'surface', surfaceLow: 'surface-low', card: 'card',
  text: 'text', textSecondary: 'text-secondary', textMuted: 'text-muted',
  primary: 'primary', primaryLight: 'primary-light', primaryContainer: 'primary-container',
  onPrimaryContainer: 'on-primary-container', action: 'action', onAction: 'on-action',
  ai: 'ai', aiLight: 'ai-light', danger: 'danger', dangerLight: 'danger-light',
  dangerContainer: 'danger-container', onDangerContainer: 'on-danger-container',
  success: 'success', successLight: 'success-light', outlineVariant: 'outline-variant',
  bubble: 'bubble', bubbleText: 'bubble-text', bubbleTimeBg: 'bubble-time-bg',
  bubbleTimeText: 'bubble-time-text', undoBg: 'undo-bg', undoText: 'undo-text',
  undoAction: 'undo-action', shadowRgb: 'shadow-rgb', primaryRgb: 'primary-rgb',
  bubbleRgb: 'bubble-rgb', onActionRgb: 'on-action-rgb'
};

function cssBlock(css, selector) {
  const start = css.indexOf(selector);
  assert(start >= 0, `missing CSS block ${selector}`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

function cssValue(block, name) {
  const match = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(block);
  assert(match, `missing CSS token --${name}`);
  return match[1].trim().toLowerCase().replace(/\s+/g, ' ');
}

function files(dir, suffixes) {
  const output = [];
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.statSync(file);
    if (stat.isDirectory()) output.push(...files(file, suffixes));
    else if (suffixes.some((suffix) => file.endsWith(suffix))) output.push(file);
  }
  return output;
}

async function main() {
  const css = fs.readFileSync(path.join(ROOT, 'miniprogram/app.wxss'), 'utf8');
  const morningCss = cssBlock(css, '.theme-morning');
  const warmCss = cssBlock(css, 'page, .theme-warm');

  const storage = new Map();
  const backgrounds = [];
  const page = { data: {}, setData(patch) { Object.assign(this.data, patch); } };
  global.wx = {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    setBackgroundColor: (value) => backgrounds.push(value)
  };
  global.getCurrentPages = () => [page];

  const theme = require('../miniprogram/utils/theme');
  assert.equal(theme.DEFAULT_THEME, 'warm');
  assert.equal(theme.getTheme(), 'warm');
  assert.equal(theme.getThemeLabel(), '暖纸');
  assert.equal(theme.getNextTheme(), 'morning');
  assert.equal(theme.normalizeTheme('morning'), 'morning');
  assert.equal(theme.normalizeTheme('unknown'), 'warm');
  assert.equal(theme.getThemeLabel('warm'), '暖纸');

  for (const name of Object.keys(theme.PALETTES)) {
    const palette = theme.PALETTES[name];
    const block = name === 'morning' ? morningCss : warmCss;
    for (const [key, cssName] of Object.entries(PALETTE_VARS)) {
      assert.equal(palette[key].toLowerCase(), cssValue(block, `color-${cssName}`), `${name}.${key}`);
    }
  }
  assert.equal(/--radius/.test(warmCss), false, '主题块不得覆盖圆角');
  assert.equal(cssValue(cssBlock(css, 'page {\n\n  /* --- 间距'), 'radius-sm'), '8rpx');
  assert.equal(cssValue(cssBlock(css, 'page {\n\n  /* --- 间距'), 'radius-md'), '16rpx');
  assert.equal(cssValue(cssBlock(css, 'page {\n\n  /* --- 间距'), 'radius-lg'), '24rpx');
  assert.equal(cssValue(cssBlock(css, 'page {\n\n  /* --- 间距'), 'radius-xl'), '40rpx');
  const homeWxss = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/home/index.wxss'), 'utf8');
  assert.equal(homeWxss.includes('var(--color-surface)'), true);
  assert.equal(homeWxss.includes('var(--color-primary)'), true);
  assert.equal(homeWxss.includes('--color-primary:'), false, '页面样式不覆盖主题色板');

  theme.applyTheme('warm');
  assert.equal(theme.getTheme(), 'warm');
  assert.equal(storage.get(theme.STORAGE_KEY), 'warm');
  assert.equal(page.data.theme, 'warm');
  assert.equal(backgrounds.at(-1).backgroundColor, '#fff8f3');
  assert.equal(theme.resolveIconColor('primary'), '#9b6e35');
  assert.equal(theme.resolveIconColor('on-action'), '#060606');
  assert.equal(theme.resolveIconColor('#123456'), '#123456');

  theme.applyTheme('morning');
  assert.equal(theme.resolveIconColor('primary'), '#465d50');
  assert.equal(theme.resolveIconColor('on-action'), '#1f3529');
  let resolveSave;
  const saving = theme.toggleTheme(() => new Promise((resolve) => { resolveSave = resolve; }));
  assert.equal(theme.getTheme(), 'warm', '点击后立即换色');
  assert.equal(page.data.theme, 'warm');
  resolveSave({ result: { success: true, user: { uid: `u${'a'.repeat(31)}`, theme: 'warm' } } });
  const saved = await saving;
  assert.equal(saved.success, true);
  assert.equal(theme.getTheme(), 'warm');
  assert.equal(storage.get(theme.STORAGE_KEY), 'warm');

  let resolveFail;
  const failing = theme.toggleTheme(() => new Promise((resolve) => { resolveFail = resolve; }));
  assert.equal(theme.getTheme(), 'morning');
  resolveFail({ result: { success: false, code: 'PROFILE_UPDATE_FAILED' } });
  const failed = await failing;
  assert.equal(failed.success, false);
  assert.equal(theme.getTheme(), 'warm', '保存失败回到切换前主题');
  assert.equal(page.data.theme, 'warm');
  assert.equal(storage.get(theme.STORAGE_KEY), 'warm');

  const pages = ['home', 'checklist-run', 'all-tasks', 'history', 'feedback', 'about', 'settings'];
  for (const name of pages) {
    const wxml = fs.readFileSync(path.join(ROOT, `miniprogram/pages/${name}/index.wxml`), 'utf8');
    assert(wxml.includes('theme-{{theme}}'), `${name} 未绑定主题类`);
  }
  const settings = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/settings/index.wxml'), 'utf8');
  assert(settings.includes('bindtap="onSwitchTheme"'));
  assert(settings.includes('外观风格'));
  assert(settings.includes('{{themeLabel}}'));

  const allowed = new Set([
    path.join(ROOT, 'miniprogram/app.wxss'),
    path.join(ROOT, 'miniprogram/utils/theme.js'),
    path.join(ROOT, 'miniprogram/components/jott-icon/icons-data.js')
  ]);
  const forbidden = /#(?:504539|9b6e35|827568|201b14|060606|fcddbd|f1f3e6|5b6230|393125|fff8f3|a73b21)\b/gi;
  for (const file of files(path.join(ROOT, 'miniprogram'), ['.js', '.wxml', '.wxss'])) {
    if (allowed.has(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const match = forbidden.exec(text);
    forbidden.lastIndex = 0;
    assert.equal(match, null, `发现未收口的旧颜色 ${path.relative(ROOT, file)}: ${match && match[0]}`);
  }

  console.log('theme checks passed: 暖纸默认、晨光显式可切、图标重着色、失败回滚、固定圆角与全页接线');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
