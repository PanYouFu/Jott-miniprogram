/**
 * F4 场景清单 — 无头逻辑自测
 *
 * 微信开发者工具之外的快速回归：完成/撤销、撤销条、卡片首次提示、完成时间。
 * 运行：node scripts/check-f4.js
 */
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const store = {};
let closeCalls = 0;

global.getApp = () => ({ globalData: {} });
global.Page = (options) => { global.__page = options; };
global.Component = () => {};
global.wx = {
  getStorageSync: (key) => store[key],
  setStorageSync: (key, value) => { store[key] = value; },
  vibrateShort: () => {},
  cloud: {
    callFunction: async (options) => {
      if (options && options.data && options.data.action === 'closeList') {
        closeCalls += 1;
      }
      return { result: { success: true } };
    },
  },
};

require(path.join(ROOT, 'miniprogram/pages/scene-checklist/index.js'));
const { SLOTS, computeMetrics } = require(path.join(ROOT, 'miniprogram/components/bubble-grid/index.js'));

const source = global.__page;

function makePage(overrides) {
  const page = Object.create(source);
  page.data = Object.assign(
    JSON.parse(JSON.stringify(source.data)),
    overrides || {}
  );
  page.setData = function (patch, cb) {
    Object.assign(this.data, patch);
    if (cb) cb.call(this);
  };
  page._queueToggle = () => {};
  page._drawRing = () => {};
  page._initRing = () => {};
  page._flush = async () => {};
  return page;
}

// 1. 完成一项 → 庆典 + 撤销条；撤销后回到 pending
const page = makePage({
  pending: [{ _id: 'a', content: '带钥匙', status: 'pending', remind_at: null }],
  done: [{
    _id: 'b',
    content: '带工牌',
    status: 'done',
    completed_at: '2026-10-30T01:00:00.000Z',
    timeLabel: '9:00',
  }],
  pendingCount: 1,
  doneCount: 1,
  totalCount: 2,
});

page.onComplete({ detail: { taskId: 'a' } });
assert.strictEqual(page.data.pendingCount, 0, '完成后 pending 应清零');
assert.strictEqual(page.data.showCelebration, true, '全部完成应触发庆典');
assert.strictEqual(page.data.undoVisible, true, '完成后应出现撤销条');
assert.strictEqual(page.data.undoText, '带钥匙');
assert.ok(page.data.done[0].timeLabel, '完成项应写入完成时间');

page.onUndo();
assert.strictEqual(page.data.pendingCount, 1, '撤销后应回到 pending');
assert.strictEqual(page.data.pending[0]._id, 'a');
assert.strictEqual(page.data.showCelebration, false, '撤销后庆典应消失');
assert.strictEqual(page.data.undoVisible, false);

// 2. 撤销条可以手动清除
page._showUndo({ _id: 'x', content: 'X' });
assert.strictEqual(page.data.undoVisible, true);
page._hideUndo();
assert.strictEqual(page.data.undoVisible, false);
assert.strictEqual(page._undoTaskId, null);

// 3. 卡片手势提示只出现一次，且气泡模式不提示
const cardPage = makePage({ mode: 'card' });
cardPage._maybeShowCardHint();
assert.strictEqual(cardPage.data.cardHintVisible, true, '首次进卡片应提示');
cardPage.data.cardHintVisible = false;
cardPage._maybeShowCardHint();
assert.strictEqual(cardPage.data.cardHintVisible, false, '第二次不应再提示');

const bubblePage = makePage({ mode: 'bubble' });
bubblePage._maybeShowCardHint();
assert.strictEqual(bubblePage.data.cardHintVisible, false, '气泡模式不提示');

// 4. 完成项必须使用 completed_at，而不是 remind_at
const { formatRemindTime } = require(path.join(ROOT, 'miniprogram/utils/time.js'));
const timePage = makePage({
  pending: [{
    _id: 't1',
    content: 'T',
    status: 'pending',
    remind_at: '2020-01-01T09:00:00.000Z',
  }],
  done: [],
  pendingCount: 1,
  doneCount: 0,
  totalCount: 1,
});
timePage.onComplete({ detail: { taskId: 't1' } });
const doneItem = timePage.data.done[0];
assert.strictEqual(
  doneItem.timeLabel,
  formatRemindTime(doneItem.completed_at),
  '完成项应显示 completed_at'
);
assert.notStrictEqual(
  doneItem.timeLabel,
  formatRemindTime('2020-01-01T09:00:00.000Z'),
  '完成项不应显示 remind_at'
);
clearTimeout(timePage._undoTimer);

// 5. 气泡模式恢复后超过 6 项 → 自动切卡片，避免槽位复用重叠
const fullPage = makePage({
  mode: 'bubble',
  pending: Array.from({ length: 6 }, (_, i) => ({
    _id: `p${i}`,
    content: `P${i}`,
    status: 'pending',
    remind_at: null,
  })),
  done: [{
    _id: 'd',
    content: 'D',
    status: 'done',
    completed_at: '2026-10-30T01:00:00.000Z',
    timeLabel: '',
  }],
  pendingCount: 6,
  doneCount: 1,
  totalCount: 7,
});
fullPage._restoreTask('d');
assert.strictEqual(fullPage.data.mode, 'card', '超过 6 项应切回卡片模式');
assert.strictEqual(fullPage.data.pendingCount, 7, '恢复后应有 7 项 pending');

// 6. 气泡槽位几何：不出画布、任意两项圆心距 ≥ 240rpx（直径 220 + 悬浮余量 20）
const BUBBLE = 220;
const CANVAS_W = 670;
const CANVAS_H = 900;
const MIN_GAP = 240;

SLOTS.forEach((slot, i) => {
  assert.ok(slot.left >= 0 && slot.top >= 0, `槽位 ${i + 1} 坐标不能为负`);
  assert.ok(slot.left + BUBBLE <= CANVAS_W, `槽位 ${i + 1} 右边界越界`);
  assert.ok(slot.top + BUBBLE <= CANVAS_H, `槽位 ${i + 1} 下边界越界`);
});

for (let i = 0; i < SLOTS.length; i++) {
  for (let j = i + 1; j < SLOTS.length; j++) {
    const dx = (SLOTS[i].left + BUBBLE / 2) - (SLOTS[j].left + BUBBLE / 2);
    const dy = (SLOTS[i].top + BUBBLE / 2) - (SLOTS[j].top + BUBBLE / 2);
    const dist = Math.sqrt(dx * dx + dy * dy);
    assert.ok(
      dist >= MIN_GAP,
      `槽位 ${i + 1} 与 ${j + 1} 圆心距 ${dist.toFixed(1)}rpx < ${MIN_GAP}rpx，会重叠`
    );
  }
}

// 7. 画布被压扁时等比缩放，所有气泡仍在画布内
[900, 800, 670, 560, 460].forEach((height) => {
  const metrics = computeMetrics(CANVAS_W, height, 1);
  const size = BUBBLE * metrics.scale;

  SLOTS.forEach((slot, i) => {
    const x = metrics.offsetX + slot.left * metrics.scale;
    const y = metrics.offsetY + slot.top * metrics.scale;
    assert.ok(x >= -0.01 && y >= -0.01, `画布高 ${height}：槽位 ${i + 1} 越出左上`);
    assert.ok(x + size <= CANVAS_W + 0.01, `画布高 ${height}：槽位 ${i + 1} 越出右边界`);
    assert.ok(y + size <= height + 0.01, `画布高 ${height}：槽位 ${i + 1} 越出下边界`);
  });
});

clearTimeout(page._undoTimer);
clearTimeout(cardPage._cardHintTimer);
clearTimeout(fullPage._cardHintTimer);

(async () => {
  // 8. 关闭必须等待 in-flight flush：whenIdle 未完成前不得调用 closeList
  const racePage = makePage({ listId: 'L-race' });
  let releaseIdle;
  racePage._queue = {
    whenIdle: () => new Promise((resolve) => { releaseIdle = resolve; }),
  };

  const closing = racePage._closeNow();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.strictEqual(closeCalls, 0, 'whenIdle 未完成时不应调用 closeList');

  releaseIdle(true);
  assert.strictEqual(await closing, true);
  assert.strictEqual(closeCalls, 1, 'whenIdle 完成后应调用一次 closeList');

  console.log('F4 checks passed: 完成/撤销、撤销条、卡片提示、完成时间、气泡槽位不重叠、关闭等待 in-flight');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
