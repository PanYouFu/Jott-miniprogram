'use strict';

const SWIPE_MIN_PX = 56;
const HORIZONTAL_RATIO = 1.2;

// 左滑始终前进；右滑在卡片上属于完成，只在空白区域作为返回上一个。
function resolveSwipe({ dx, dy, onCard = false }) {
  const horizontal = Math.abs(dx);
  const vertical = Math.abs(dy);
  if (horizontal < SWIPE_MIN_PX || horizontal <= vertical * HORIZONTAL_RATIO) return '';
  if (dx < 0) return 'next';
  return onCard ? '' : 'previous';
}

module.exports = { SWIPE_MIN_PX, HORIZONTAL_RATIO, resolveSwipe };
