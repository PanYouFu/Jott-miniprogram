'use strict';

const STORAGE_KEY = 'jott.gestureHint.v1';
const HOME_STORAGE_KEY = 'jott.homeGestureHint.v1';
const HOME_MAX_VIEWS = 3;

function normalizeHomeViews(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.min(HOME_MAX_VIEWS, Math.max(0, Math.floor(raw)));
  }
  return 0;
}

function readHomeGestureHintViews() {
  try {
    return typeof wx !== 'undefined' && wx.getStorageSync
      ? normalizeHomeViews(wx.getStorageSync(HOME_STORAGE_KEY))
      : 0;
  } catch (error) {
    return 0;
  }
}

function claimHomeGestureHintView() {
  const viewed = readHomeGestureHintViews();
  if (viewed >= HOME_MAX_VIEWS) return false;
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) wx.setStorageSync(HOME_STORAGE_KEY, viewed + 1);
  } catch (error) {}
  return true;
}

function hasSeenGestureHint() {
  try {
    return typeof wx !== 'undefined' && wx.getStorageSync
      ? wx.getStorageSync(STORAGE_KEY) === true
      : false;
  } catch (error) {
    return false;
  }
}

function markGestureHintSeen() {
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) wx.setStorageSync(STORAGE_KEY, true);
  } catch (error) {}
}

module.exports = {
  STORAGE_KEY, HOME_STORAGE_KEY, HOME_MAX_VIEWS,
  hasSeenGestureHint, markGestureHintSeen,
  readHomeGestureHintViews, claimHomeGestureHintView
};
