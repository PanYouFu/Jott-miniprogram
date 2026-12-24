'use strict';

const STORAGE_KEY = 'jott.gestureHint.v1';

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

module.exports = { STORAGE_KEY, hasSeenGestureHint, markGestureHintSeen };
