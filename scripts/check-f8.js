/**
 * F8 历史记录 — 无头自测
 *
 * 运行：node scripts/check-f8.js
 */
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const history = require(path.join(ROOT, 'cloudfunctions/taskCrud/history.js'));

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function iso(value) {
  return value.toISOString();
}

console.log('[check-f8] history window');

ok('2026-11-30 的 7 天窗口和自然月边界正确', () => {
  const window = history.historyWindow(new Date('2026-11-30T10:00:00+08:00'));
  assert.strictEqual(iso(window.cutoff), '2026-11-22T16:00:00.000Z');
  assert.strictEqual(iso(window.currentMonthStart), '2026-10-31T16:00:00.000Z');
  assert.strictEqual(iso(window.previousMonthStart), '2026-09-30T16:00:00.000Z');
});

ok('完成时间刚好满 7 天时包含，晚 1ms 时排除', () => {
  const now = new Date('2026-11-30T10:00:00+08:00');
  const cutoff = history.historyWindow(now).cutoff;
  assert.strictEqual(history.isHistoryEligible(cutoff, now), true);
  assert.strictEqual(
    history.isHistoryEligible(new Date(cutoff.getTime() + 1), now),
    false
  );
});

ok('跨年月份边界正确', () => {
  const window = history.historyWindow(new Date('2027-01-03T00:00:00+08:00'));
  assert.strictEqual(iso(window.currentMonthStart), '2026-12-31T16:00:00.000Z');
  assert.strictEqual(iso(window.previousMonthStart), '2026-11-30T16:00:00.000Z');
});

ok('非法 now 抛错', () => {
  assert.throws(() => history.historyWindow('not-a-date'), /now 非法/);
});

console.log('[check-f8] pagination');

ok('默认 limit=30、skip=0', () => {
  assert.deepStrictEqual(history.safePagination(), { limit: 30, skip: 0 });
});

ok('limit 超上限截断，非法值回默认', () => {
  assert.strictEqual(history.safePagination({ limit: 100 }).limit, 50);
  assert.strictEqual(history.safePagination({ limit: 0 }).limit, 30);
  assert.strictEqual(history.safePagination({ limit: 'bad' }).limit, 30);
});

ok('skip 向下取整，负值回 0', () => {
  assert.strictEqual(history.safePagination({ skip: 12.9 }).skip, 12);
  assert.strictEqual(history.safePagination({ skip: -4 }).skip, 0);
});

console.log('[check-f8] record projection');

ok('只保留客户端需要的字段', () => {
  const record = {
    _id: 'task-1',
    _openid: 'openid',
    content: '取快递',
    scene_id: 'shop',
    completed_at: new Date('2026-11-23T01:00:00.000Z'),
    list_id: 'list-1',
    status: 'done',
    created_at: new Date('2026-11-20T00:00:00.000Z'),
  };

  assert.deepStrictEqual(
    history.projectRecord(record),
    {
      _id: 'task-1',
      content: '取快递',
      scene_id: 'shop',
      completed_at: new Date('2026-11-23T01:00:00.000Z'),
      list_id: 'list-1',
    }
  );
});

ok('无 _id 或非法 completed_at 返回 null', () => {
  assert.strictEqual(history.projectRecord({ content: 'x' }), null);
  assert.strictEqual(
    history.projectRecord({ _id: 'x', completed_at: 'bad' }),
    null
  );
});

ok('空场景与空清单归为 null', () => {
  const record = history.projectRecord({
    _id: 'task-2',
    content: '买牛奶',
    completed_at: new Date(),
  });
  assert.strictEqual(record.scene_id, null);
  assert.strictEqual(record.list_id, null);
});

console.log(`[check-f8] ${passed} passed`);
