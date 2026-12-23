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

  console.log('F5 shared helpers passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
