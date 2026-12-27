'use strict';

const STORAGE_KEY = 'jott.homeTips.v1';
const MAX_VIEWS = 3;

// 文案与顺序按 UI/home 稿子；清单图标复用现有 Material 风格列表图标。
const GUIDE_TIPS = Object.freeze([
  Object.freeze({ id: 'calendar', icon: 'event', title: '日历', body: '说清日期和几点，自动识别，保存后可加进手机日历。' }),
  Object.freeze({ id: 'voice', icon: 'mic', title: '语音', body: '按住麦克风说一句，不用打字。' }),
  Object.freeze({ id: 'list', icon: 'format_list_bulleted', title: '清单', body: '常带的东西，说一句就能存成清单。' }),
  Object.freeze({ id: 'daily', icon: 'autorenew', title: '日常', body: '每天要做的事，用「记一下日常」。' })
]);

function normalizeState(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawViews = source.views && typeof source.views === 'object' && !Array.isArray(source.views) ? source.views : {};
  const views = {};
  GUIDE_TIPS.forEach((tip) => {
    const value = rawViews[tip.id];
    views[tip.id] = typeof value === 'number' && Number.isFinite(value)
      ? Math.min(MAX_VIEWS, Math.max(0, Math.floor(value)))
      : 0;
  });
  const current = GUIDE_TIPS.some((tip) => tip.id === source.current) ? source.current : '';
  return { views, current };
}

function readGuideTipState() {
  try {
    return normalizeState(typeof wx !== 'undefined' && wx.getStorageSync ? wx.getStorageSync(STORAGE_KEY) : null);
  } catch (error) {
    return normalizeState(null);
  }
}

function writeGuideTipState(state) {
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) {
      wx.setStorageSync(STORAGE_KEY, { views: { ...state.views }, current: state.current || '' });
    }
  } catch (error) {}
}

function indexOfTip(id) {
  return GUIDE_TIPS.findIndex((tip) => tip.id === id);
}

function nextAvailableId(state, afterId, excludeId) {
  const start = indexOfTip(afterId);
  for (let step = 1; step <= GUIDE_TIPS.length; step += 1) {
    const tip = GUIDE_TIPS[(start + step + GUIDE_TIPS.length) % GUIDE_TIPS.length];
    if (tip.id === excludeId) continue;
    if ((state.views[tip.id] || 0) < MAX_VIEWS) return tip.id;
  }
  return '';
}

function takeView(state, id) {
  const count = state.views[id] || 0;
  if (count >= MAX_VIEWS) return null;
  state.views[id] = count + 1;
  state.current = id;
  return { id, index: indexOfTip(id), count: count + 1 };
}

// 首页每次打开：继续当前技巧直到它展示满 3 次，再由下次打开自动顺延到仍有次数的一条。
function startGuideTipOnShow() {
  const state = readGuideTipState();
  let id = state.current;
  if (!id || (state.views[id] || 0) >= MAX_VIEWS) id = nextAvailableId(state, state.current, '');
  if (!id) return null;
  const result = takeView(state, id);
  writeGuideTipState(state);
  return result;
}

// 点「轻点看下一条」：切到下一条仍有展示次数的技巧，并记为展示 1 次。
function nextGuideTip() {
  const state = readGuideTipState();
  const id = nextAvailableId(state, state.current, state.current);
  if (!id) return null;
  const result = takeView(state, id);
  writeGuideTipState(state);
  return result;
}

module.exports = {
  STORAGE_KEY, MAX_VIEWS, GUIDE_TIPS,
  normalizeState, readGuideTipState, startGuideTipOnShow, nextGuideTip
};
