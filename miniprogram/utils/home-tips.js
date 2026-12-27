'use strict';

const STORAGE_KEY = 'jott.homeTips.v2';
const MAX_OPENS = 3;

// 文案与顺序按 UI/home 稿子；清单图标复用现有 Material 风格列表图标。
const GUIDE_TIPS = Object.freeze([
  Object.freeze({ id: 'calendar', icon: 'event', title: '日历', question: '想加进手机日历？', body: '说清哪天和几点，自动识别，保存后能加进手机日历。' }),
  Object.freeze({ id: 'voice', icon: 'mic', title: '语音', question: '懒得打字？', body: '按住麦克风说一句就行。' }),
  Object.freeze({ id: 'list', icon: 'format_list_bulleted', title: '清单', question: '出门怕漏带？', body: '常带的东西说一句就能存成清单，出门前照着核对。' }),
  Object.freeze({ id: 'daily', icon: 'autorenew', title: '日常', question: '每天都要做的？', body: '用「记一下日常」，今天完成，明天还会出现。' })
]);

function normalizeState(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const opened = typeof source.opened === 'number' && Number.isFinite(source.opened)
    ? Math.min(MAX_OPENS, Math.max(0, Math.floor(source.opened)))
    : 0;
  const current = GUIDE_TIPS.some((tip) => tip.id === source.current) ? source.current : GUIDE_TIPS[0].id;
  return { opened, current };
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
      wx.setStorageSync(STORAGE_KEY, { opened: state.opened, current: state.current });
    }
  } catch (error) {}
}

function tipResult(id) {
  return { id, index: GUIDE_TIPS.findIndex((tip) => tip.id === id) };
}

// 整条提示按进入首页的次数累计展示 3 次；点「轻点看下一条」只切换内容，不消耗次数。
function startGuideTipOnShow() {
  const state = readGuideTipState();
  if (state.opened >= MAX_OPENS) return null;
  state.opened += 1;
  writeGuideTipState(state);
  return tipResult(state.current);
}

function nextGuideTip() {
  const state = readGuideTipState();
  const currentIndex = GUIDE_TIPS.findIndex((tip) => tip.id === state.current);
  const next = GUIDE_TIPS[(currentIndex + 1 + GUIDE_TIPS.length) % GUIDE_TIPS.length];
  state.current = next.id;
  writeGuideTipState(state);
  return tipResult(next.id);
}

module.exports = {
  STORAGE_KEY, MAX_OPENS, GUIDE_TIPS,
  normalizeState, readGuideTipState, startGuideTipOnShow, nextGuideTip
};
