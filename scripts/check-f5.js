/**
 * F5 全部待办 — 无头自测
 *
 * 覆盖：日期分组/排序/徽章、气泡槽位与缩放、toggle 队列单飞与重试。
 * 运行：node scripts/check-f5.js
 */
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const time = require(path.join(ROOT, 'miniprogram/utils/time.js'));
const group = require(path.join(ROOT, 'miniprogram/utils/task-group.js'));
const layout = require(path.join(ROOT, 'miniprogram/utils/bubble-layout.js'));
const { createToggleQueue } = require(path.join(ROOT, 'miniprogram/utils/toggle-queue.js'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 页面测试桩
const cloudCalls = [];
let closeResult = { success: true };
let tasksPageResponse = { tasks: [], hasMore: false, todayDoneCount: 0 };

global.getApp = () => ({
  globalData: {
    presetScenes: [
      { id: 'goout', name: '出门', icon: '🚪' },
      { id: 'work', name: '上班', icon: '💼' },
      { id: 'shop', name: '购物', icon: '🛒' },
    ],
  },
});
global.Page = (options) => { global.__f5page = options; };
global.wx = {
  getStorageSync: () => 'list',
  setStorageSync: () => {},
  showToast: () => {},
  navigateBack: () => {},
  reLaunch: () => {},
  pageScrollTo: () => {},
  vibrateShort: () => {},
  getSystemInfoSync: () => ({ statusBarHeight: 20, windowWidth: 375 }),
  cloud: {
    callFunction: async (options) => {
      const data = (options && options.data) || {};
      cloudCalls.push(data);
      if (data.action === 'getAllTasks') {
        return {
          result: Object.assign(
            { success: true, tasks: [], hasMore: false, todayDoneCount: 0 },
            tasksPageResponse
          ),
        };
      }
      if (data.action === 'closeList') {
        return { result: closeResult };
      }
      return { result: { success: true } };
    },
  },
};

require(path.join(ROOT, 'miniprogram/pages/all-tasks/index.js'));
const f5Source = global.__f5page;

function makeF5Page(overrides) {
  const page = Object.create(f5Source);
  page.data = Object.assign(JSON.parse(JSON.stringify(f5Source.data)), overrides || {});
  page.setData = function (patch, cb) {
    Object.assign(this.data, patch);
    if (cb) cb.call(this);
  };
  page._rawPending = [];
  page._rawDone = [];
  page._rawFetched = 0;
  page._todayDoneCount = 0;
  page._armed = new Map();
  page._closing = new Set();
  page._undoTimer = null;
  page._undoTaskId = null;
  page._unloaded = false;
  page._loadToken = 0;
  page._closedLists = new Set();
  page._queue = {
    set: () => {},
    flush: () => Promise.resolve(),
    whenIdle: async () => true,
    hasPending: () => false,
    dispose: () => Promise.resolve(),
  };
  return page;
}

const now = new Date();
const todayAt = (h) => new Date(
  now.getFullYear(), now.getMonth(), now.getDate(), h
).toISOString();

const rawTask = (id, listId, extra = {}) => ({
  _id: id,
  content: id,
  list_id: listId,
  scene_id: null,
  status: 'pending',
  remind_at: null,
  created_at: todayAt(8),
  completed_at: null,
  ...extra,
});

// 2026-11-10 是周二
const NOW = new Date(2026, 10, 10, 12, 0, 0);
const at = (y, m, d, h = 9, min = 0) => new Date(y, m - 1, d, h, min, 0);

async function main() {
  // 1. 分组
  assert.strictEqual(group.classifyRemind(at(2026, 11, 9), NOW), 'overdue', '过期单独一组');
  assert.strictEqual(group.classifyRemind(at(2026, 11, 10), NOW), 'today');
  assert.strictEqual(group.classifyRemind(at(2026, 11, 11), NOW), 'tomorrow');
  assert.strictEqual(group.classifyRemind(at(2026, 11, 12), NOW), 'later');
  assert.strictEqual(group.classifyRemind(null, NOW), 'anytime');
  assert.strictEqual(group.classifyRemind('not-a-date', NOW), 'anytime');

  const pending = [
    { _id: 'a', remind_at: at(2026, 11, 12), created_at: at(2026, 11, 1), status: 'pending' },
    { _id: 'b', remind_at: at(2026, 11, 9, 8), created_at: at(2026, 11, 2), status: 'pending' },
    { _id: 'c', remind_at: null, created_at: at(2026, 11, 3), status: 'pending' },
    { _id: 'd', remind_at: at(2026, 11, 10, 15), created_at: at(2026, 11, 4), status: 'pending' },
    { _id: 'e', remind_at: at(2026, 11, 11), created_at: at(2026, 11, 5), status: 'pending' },
  ];

  const groups = group.groupPending(pending, NOW);
  assert.deepStrictEqual(
    groups.map((g) => g.key),
    ['overdue', 'today', 'tomorrow', 'later', 'anytime']
  );
  assert.deepStrictEqual(groups[0].items.map((t) => t._id), ['b'], '过期组');
  assert.deepStrictEqual(groups[1].items.map((t) => t._id), ['d'], '今天组内按时间升序');
  assert.deepStrictEqual(groups[2].items.map((t) => t._id), ['e']);
  assert.deepStrictEqual(groups[3].items.map((t) => t._id), ['a']);
  assert.deepStrictEqual(groups[4].items.map((t) => t._id), ['c']);

  // 2. 今日完成
  const doneTasks = [
    { _id: 'x', status: 'done', completed_at: at(2026, 11, 10, 9), remind_at: at(2026, 11, 12) },
    { _id: 'y', status: 'done', completed_at: at(2026, 11, 9, 20), remind_at: at(2026, 11, 10) },
    { _id: 'z', status: 'done', completed_at: at(2026, 11, 10, 11), remind_at: null },
  ];
  assert.deepStrictEqual(
    group.filterTodayDone(doneTasks, NOW).map((t) => t._id).sort(),
    ['x', 'z'],
    '只保留本地今天完成'
  );
  assert.deepStrictEqual(
    group.sortDone(group.filterTodayDone(doneTasks, NOW)).map((t) => t._id),
    ['z', 'x'],
    '完成时间倒序'
  );

  // 3. 徽章
  assert.strictEqual(time.formatBadgeTime(at(2026, 11, 10, 0, 0), NOW), '全天');
  assert.strictEqual(time.formatBadgeTime(at(2026, 11, 10, 15, 30), NOW), '15:30');
  assert.strictEqual(time.formatBadgeTime(at(2026, 11, 9, 15, 0), NOW), '昨天 15:00');
  assert.strictEqual(time.formatBadgeTime(at(2026, 11, 11, 0, 0), NOW), '明天');
  assert.strictEqual(time.formatBadgeTime(at(2026, 11, 12, 9, 0), NOW), '周四');
  assert.strictEqual(time.formatBadgeTime(at(2026, 11, 18, 9, 0), NOW), '11月18日');
  assert.strictEqual(time.formatBadgeTime(null, NOW), '随时');
  assert.strictEqual(time.formatBubbleTime(at(2026, 11, 10, 15, 30), NOW), '15:30');
  assert.strictEqual(time.formatBubbleTime(at(2026, 11, 10, 0, 0), NOW), '全天');
  assert.strictEqual(time.formatBubbleTime(at(2026, 11, 11, 15, 30), NOW), '明天');
  assert.strictEqual(time.formatBubbleTime(at(2026, 11, 12, 9, 0), NOW), '周四');
  assert.strictEqual(time.formatBubbleTime(at(2026, 11, 18, 9, 0), NOW), '11/18');
  assert.strictEqual(time.formatBubbleTime(at(2026, 11, 9, 9, 0), NOW), '昨天');
  assert.strictEqual(time.formatBubbleTime(null, NOW), '');

  // 4. 场景标签
  const scenes = [{ id: 'work', name: '上班', icon: '💼' }];
  assert.strictEqual(group.sceneLabelOf('work', scenes), '💼 上班');
  assert.strictEqual(group.sceneLabelOf(null, scenes), '随记');
  assert.strictEqual(group.sceneLabelOf('unknown', scenes), '随记');

  // 5. F5 槽位几何
  const f5 = layout.LAYOUTS.f5;
  const BUBBLE = 220;
  f5.slots.forEach((slot, i) => {
    assert.ok(slot.left >= 0 && slot.top >= 0, `F5 槽位 ${i + 1} 坐标为负`);
    assert.ok(slot.left + BUBBLE <= f5.width, `F5 槽位 ${i + 1} 越右界`);
    assert.ok(slot.top + BUBBLE <= f5.height, `F5 槽位 ${i + 1} 越下界`);
  });
  for (let i = 0; i < f5.slots.length; i++) {
    for (let j = i + 1; j < f5.slots.length; j++) {
      const dx = (f5.slots[i].left + BUBBLE / 2) - (f5.slots[j].left + BUBBLE / 2);
      const dy = (f5.slots[i].top + BUBBLE / 2) - (f5.slots[j].top + BUBBLE / 2);
      const dist = Math.sqrt(dx * dx + dy * dy);
      assert.ok(dist >= 255, `F5 槽位 ${i + 1}/${j + 1} 圆心距 ${dist.toFixed(1)} < 255`);
    }
  }

  // 6. 缩放后仍在画布内
  [920, 800, 670, 560, 460].forEach((h) => {
    const m = layout.computeMetrics(670, h, 1, 'f5');
    const size = BUBBLE * m.scale;
    f5.slots.forEach((slot, i) => {
      const x = m.offsetX + slot.left * m.scale;
      const y = m.offsetY + slot.top * m.scale;
      assert.ok(x >= -0.01 && y >= -0.01, `高 ${h}：槽位 ${i + 1} 越左上`);
      assert.ok(x + size <= 670.01, `高 ${h}：槽位 ${i + 1} 越右`);
      assert.ok(y + size <= h + 0.01, `高 ${h}：槽位 ${i + 1} 越下`);
    });
  });

  // 7. 槽位回收：完成一项后第 7 项提升，幸存者不动
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  let state = { map: {}, free: [] };
  let res = layout.assignSlots(ids, state, { maxVisible: 6, recycle: true });
  assert.deepStrictEqual(ids.map((id) => res.map[id]), [0, 1, 2, 3, 4, 5]);

  res = layout.assignSlots(['b', 'c', 'd', 'e', 'f', 'g'], res, { maxVisible: 6, recycle: true });
  assert.strictEqual(res.map.b, 1, '幸存者 b 不动');
  assert.strictEqual(res.map.g, 0, '第 7 项 g 占据释放的槽位 0');
  assert.strictEqual(new Set(Object.values(res.map)).size, 6, '槽位不重复');

  // 8. F4 粘性：完成项保留槽位，新项取空槽
  let f4 = layout.assignSlots(['a', 'b'], { map: {}, free: [] }, { recycle: false });
  f4 = layout.assignSlots(['b', 'c'], f4, { recycle: false });
  assert.strictEqual(f4.map.a, 0, 'F4 保留已完成项的原槽位');
  assert.strictEqual(f4.map.b, 1);
  assert.strictEqual(f4.map.c, 2, '新项取下一个空槽');

  // 8b. F4 粘性：恢复被抢占过槽位的旧 id，不得产生重复槽
  let f4b = layout.assignSlots(
    ['a', 'b', 'c', 'd', 'e', 'f'],
    { map: {}, free: [] },
    { recycle: false }
  );
  f4b = layout.assignSlots(
    ['b', 'c', 'd', 'e', 'f', 'z'],
    f4b,
    { recycle: false }
  );
  assert.strictEqual(f4b.map.z, 0, 'z 应抢占 stale a 的槽位');
  assert.strictEqual(f4b.map.a, undefined, 'stale 映射应被清除');

  f4b = layout.assignSlots(['c', 'd', 'e', 'f', 'z'], f4b, { recycle: false });
  f4b = layout.assignSlots(
    ['c', 'd', 'e', 'f', 'z', 'a'],
    f4b,
    { recycle: false }
  );
  const f4Slots = Object.values(f4b.map);
  assert.strictEqual(
    new Set(f4Slots).size,
    f4Slots.length,
    'F4 恢复旧 id 后槽位不得重复'
  );

  // 9. toggle 队列：合并 + 单飞
  const calls = [];
  let gate = null;
  const queue = createToggleQueue({
    call: async (id, status) => {
      calls.push([id, status]);
      if (gate) await gate;
      return { success: true };
    },
    debounce: 10,
    retryDelay: 10,
  });

  queue.set('a', 'done');
  queue.set('a', 'pending');
  let releaseGate = null;
  gate = new Promise((resolve) => { releaseGate = resolve; });
  const p1 = queue.flush();
  const p2 = queue.flush();
  assert.strictEqual(p1, p2, '并发 flush 返回同一 Promise');
  releaseGate();
  await p1;
  assert.deepStrictEqual(calls, [['a', 'pending']], '合并为最后一次状态');
  await queue.dispose({ drain: true });

  // 10. whenIdle 等待 in-flight
  let release = null;
  let callCount = 0;
  const queue2 = createToggleQueue({
    call: () => {
      callCount += 1;
      return new Promise((resolve) => { release = resolve; });
    },
    debounce: 10,
  });
  queue2.set('b', 'done');
  const flushing = queue2.flush();
  const idle = queue2.whenIdle({ timeout: 500 });
  await sleep(20);
  assert.strictEqual(callCount, 1);
  release({ success: true });
  assert.strictEqual(await idle, true, 'whenIdle 应等到 in-flight 完成');
  await flushing;

  // 11. 传输失败重试，whenIdle 等到成功
  let attempts = 0;
  const queue3 = createToggleQueue({
    call: async () => {
      attempts += 1;
      if (attempts < 2) throw new Error('network');
      return { success: true };
    },
    debounce: 10,
    retryDelay: 10,
  });
  queue3.set('c', 'done');
  assert.strictEqual(await queue3.whenIdle({ timeout: 500 }), true);
  assert.ok(attempts >= 2, '传输失败后应重试');

  // 12. dispose 尽力发送
  let disposedCall = 0;
  const queue4 = createToggleQueue({
    call: async () => { disposedCall += 1; return { success: true }; },
    debounce: 5000,
  });
  queue4.set('d', 'done');
  await queue4.dispose({ drain: true });
  assert.strictEqual(disposedCall, 1, 'dispose 应立即发送一次');
  assert.strictEqual(queue4.hasPending(), false);

  // 12b. dispose 必须补发「in-flight 期间新排队」的条目
  const disposedCalls = [];
  let releaseInFlight;
  const queue5 = createToggleQueue({
    call: (id, status) => {
      disposedCalls.push([id, status]);
      if (id === 'a') {
        return new Promise((resolve) => {
          releaseInFlight = () => resolve({ success: true });
        });
      }
      return Promise.resolve({ success: true });
    },
    debounce: 5000,
  });
  queue5.set('a', 'done');
  const firstFlush = queue5.flush();
  queue5.set('b', 'done');
  const disposing = queue5.dispose({ drain: true });
  releaseInFlight();
  await disposing;
  await firstFlush;
  assert.deepStrictEqual(
    disposedCalls,
    [['a', 'done'], ['b', 'done']],
    'dispose 应补发 in-flight 期间排队的条目'
  );

  // 12c. 业务拒绝（success:false）不重试
  let rejected = 0;
  const queue6 = createToggleQueue({
    call: async () => { rejected += 1; return { success: false, error: 'closed' }; },
    debounce: 10,
    retryDelay: 10,
  });
  queue6.set('x', 'done');
  assert.strictEqual(await queue6.whenIdle({ timeout: 200 }), true);
  assert.strictEqual(rejected, 1, '业务拒绝不应重试');

  // 12d. whenIdle 超时
  const queue7 = createToggleQueue({
    call: () => new Promise(() => {}),
    debounce: 10,
    retryDelay: 100000,
  });
  queue7.set('slow', 'done');
  assert.strictEqual(await queue7.whenIdle({ timeout: 100 }), false, 'whenIdle 超时应返回 false');
  queue7.dispose({ drain: false });

  // 12e. 分页去重
  const pgIngest = makeF5Page({ hasMore: true });
  const i1 = rawTask('i1', 'L6');
  const i2 = rawTask('i2', 'L6');
  const i3 = rawTask('i3', 'L6');
  pgIngest._ingest({ tasks: [i1, i2], hasMore: true, todayDoneCount: 0 }, 0);
  pgIngest._ingest({ tasks: [i2, i3], hasMore: false, todayDoneCount: 0 }, 2);
  assert.deepStrictEqual(pgIngest._rawPending.map((t) => t._id), ['i1', 'i2', 'i3']);
  assert.strictEqual(pgIngest._rawFetched, 4, '翻页偏移按返回条数累加');

  // 12f. 全量加载后补关「有完成项、无 pending」的清单
  const pgArm = makeF5Page({ hasMore: false });
  pgArm._rawPending = [];
  pgArm._rawDone = [
    { ...rawTask('j1', 'L7'), status: 'done', completed_at: todayAt(10) },
  ];
  pgArm._armAllDoneLists();
  assert.strictEqual(pgArm._armed.has('L7'), true, '全完成清单应补关');
  pgArm._cancelClose('L7');

  // 12g. load()：first page 写入 raw 并结束 loading
  const pgLoad = makeF5Page();
  tasksPageResponse = {
    tasks: [rawTask('k1', 'L8', { remind_at: todayAt(9) })],
    hasMore: false,
    todayDoneCount: 1,
  };
  pgLoad.load(0);
  await sleep(20);
  assert.strictEqual(pgLoad._rawPending.length, 1, 'load 应写入 pending');
  assert.strictEqual(pgLoad.data.loading, false, 'load 结束应关闭 loading');
  const loadCall = cloudCalls.filter((c) => c.action === 'getAllTasks').pop();
  assert.ok(loadCall && typeof loadCall.todayStart === 'string', '应传 todayStart');
  assert.ok(/T/.test(loadCall.todayStart), 'todayStart 应为 ISO');
  tasksPageResponse = { tasks: [], hasMore: false, todayDoneCount: 0 };

  // 13. 页面派生状态
  const page = makeF5Page();
  page._rawPending = [
    rawTask('a', 'L1', { remind_at: todayAt(9) }),
    rawTask('b', null),
  ];
  page._rawDone = [
    {
      ...rawTask('c', 'L1', { remind_at: todayAt(9) }),
      status: 'done',
      completed_at: todayAt(10),
    },
  ];
  page._recompute({ fresh: true });
  assert.strictEqual(page.data.visibleGroups.length, 2, '今天 + 随时 两组');
  assert.deepStrictEqual(
    page.data.tabGroups.map((g) => g.key),
    ['today', 'tomorrow', 'later', 'anytime'],
    '固定三组 + 非空随时'
  );
  assert.strictEqual(page.data.activeTab, 'today');
  assert.strictEqual(page.data.activeItems.length, 1);
  assert.strictEqual(page.data.activeDone, 1);
  assert.strictEqual(page.data.activeTotal, 2);
  assert.strictEqual(page.data.progressPercent, 50);

  // 13a. 过期单独成组；有今天时默认仍停在今天
  const yesterdayAt = (h) => new Date(
    now.getFullYear(), now.getMonth(), now.getDate() - 1, h
  ).toISOString();
  const pageOverdue = makeF5Page();
  pageOverdue._rawPending = [
    rawTask('old', 'L1', { remind_at: yesterdayAt(9) }),
    rawTask('today', 'L1', { remind_at: todayAt(9) }),
  ];
  pageOverdue._rawDone = [];
  pageOverdue._recompute({ fresh: true });
  assert.strictEqual(pageOverdue.data.visibleGroups[0].key, 'overdue');
  assert.deepStrictEqual(
    pageOverdue.data.tabGroups.map((g) => g.key),
    ['overdue', 'today', 'tomorrow', 'later']
  );
  assert.strictEqual(pageOverdue.data.activeTab, 'today', '有今天时默认今天');

  const pageOnlyOverdue = makeF5Page();
  pageOnlyOverdue._rawPending = [rawTask('old2', 'L1', { remind_at: yesterdayAt(9) })];
  pageOnlyOverdue._rawDone = [];
  pageOnlyOverdue._recompute({ fresh: true });
  assert.deepStrictEqual(
    pageOnlyOverdue.data.tabGroups.map((g) => g.key),
    ['overdue', 'today', 'tomorrow', 'later']
  );
  assert.strictEqual(pageOnlyOverdue.data.activeTab, 'overdue', '只有过期时默认过期');

  // 13c. 今天/明天/更晚固定保留；随时只在有内容时出现
  const pageAnytime = makeF5Page();
  pageAnytime._rawPending = [rawTask('any2', null)];
  pageAnytime._rawDone = [];
  pageAnytime._recompute({ fresh: true });
  assert.deepStrictEqual(
    pageAnytime.data.tabGroups.map((g) => g.key),
    ['today', 'tomorrow', 'later', 'anytime']
  );
  assert.strictEqual(pageAnytime.data.activeTab, 'anytime');

  // 13b. 气泡空组：已完成折叠内嵌在空态区，展开不锁高
  const pInline = makeF5Page({ activeTab: 'today', mode: 'bubble' });
  pInline._rawPending = [];
  pInline._rawDone = [
    { ...rawTask('d1', 'L1'), status: 'done', completed_at: todayAt(10) },
  ];
  pInline._recompute();
  assert.strictEqual(pInline.data.activeTab, 'today');
  assert.strictEqual(pInline.data.activeItems.length, 0);
  assert.strictEqual(pInline.data.showPageDone, false, '空组时已完成区应内嵌');
  pInline.onToggleDone();
  assert.strictEqual(pInline.data.doneExpanded, true);
  assert.strictEqual(pInline.data.bodyLockHeight, 0, '内嵌展开不应锁高');
  pInline.onToggleDone();
  assert.strictEqual(pInline.data.doneExpanded, false);

  // 14. 完成清单最后一项 → arm
  const pg1 = makeF5Page();
  pg1._rawPending = [rawTask('a', 'L1')];
  pg1.onComplete({ detail: { taskId: 'a' } });
  assert.strictEqual(pg1._armed.has('L1'), true, '最后一项完成应安排关闭');
  pg1._cancelClose('L1');
  pg1._hideUndo();

  // 15. hasMore 时不 arm
  const pg2 = makeF5Page({ hasMore: true });
  pg2._rawPending = [rawTask('a', 'L1')];
  pg2.onComplete({ detail: { taskId: 'a' } });
  assert.strictEqual(pg2._armed.size, 0, 'hasMore 时不自动关闭');
  pg2._hideUndo();

  // 16. 零散任务不 arm
  const pg3 = makeF5Page();
  pg3._rawPending = [rawTask('a', null)];
  pg3.onComplete({ detail: { taskId: 'a' } });
  assert.strictEqual(pg3._armed.size, 0, '零散任务没有清单可关');
  pg3._hideUndo();

  // 17. 关闭成功 → prune
  closeResult = { success: true };
  const pg4 = makeF5Page();
  pg4._rawDone = [{ ...rawTask('d', 'L2'), status: 'done', completed_at: todayAt(10) }];
  pg4._undoTaskId = 'd';
  pg4.data.undoVisible = true;
  await pg4._finalizeClose('L2');
  assert.strictEqual(pg4._rawDone.length, 0, '关闭成功后应移除该清单的行');
  assert.strictEqual(pg4.data.undoVisible, false);

  // 18. 关闭失败 → 不 prune
  closeResult = { success: false };
  const pg5 = makeF5Page();
  pg5._rawDone = [{ ...rawTask('e', 'L3'), status: 'done', completed_at: todayAt(10) }];
  await pg5._finalizeClose('L3');
  assert.strictEqual(pg5._rawDone.length, 1, '关闭失败不应移除行');

  // 19. 恢复取消待关闭计时
  closeResult = { success: true };
  const pg6 = makeF5Page();
  pg6._rawDone = [{ ...rawTask('f', 'L4'), status: 'done', completed_at: todayAt(10) }];
  const timer = setTimeout(() => {}, 10000);
  pg6._armed.set('L4', timer);
  pg6._restoreTask('f');
  assert.strictEqual(pg6._armed.has('L4'), false, '恢复应取消关闭');
  assert.strictEqual(pg6._rawPending.length, 1);
  clearTimeout(timer);
  pg6._hideUndo();

  // 20. onUnload 立即关闭已 armed 的清单
  closeResult = { success: true };
  const before = cloudCalls.filter((c) => c.action === 'closeList').length;
  const pg7 = makeF5Page();
  pg7._rawDone = [{ ...rawTask('g', 'L5'), status: 'done', completed_at: todayAt(10) }];
  pg7._armClose('L5');
  pg7.onUnload();
  await sleep(20);
  const after = cloudCalls.filter((c) => c.action === 'closeList').length;
  assert.strictEqual(after, before + 1, '离开页面应立即关闭待关闭清单');

  console.log('F5 checks passed: 分组/徽章/槽位/队列/完成关闭');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
