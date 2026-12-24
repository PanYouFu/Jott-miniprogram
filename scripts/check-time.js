process.env.TZ = 'Asia/Shanghai';
const assert = require('assert');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { dayKey, untilTomorrow, plannedLabel, displayMode } = require(path.join(ROOT, 'miniprogram/utils/scene-layout.js'));
const { parseRemindAt } = require(path.join(ROOT, 'cloudfunctions/taskCrud/time.js'));

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('[check-time] scene-layout UTC+8');

ok('UTC+8 自然日键', () => {
  assert.strictEqual(dayKey(Date.parse('2026-12-22T16:00:00Z')), '2026-12-23');
  assert.strictEqual(dayKey(Date.parse('2026-12-23T15:59:59Z')), '2026-12-23');
});

ok('到 UTC+8 次日零点剩余时间', () => {
  assert.strictEqual(untilTomorrow(Date.parse('2026-12-22T15:00:00Z')), 3600000);
  assert.strictEqual(untilTomorrow(Date.parse('2026-12-22T16:00:00Z')), 86400000);
});

ok('计划时间标签', () => {
  const now = Date.parse('2026-12-23T04:00:00Z');
  assert.strictEqual(plannedLabel('2026-12-23T12:30:00Z', now), '今天 20:30');
  assert.strictEqual(plannedLabel('2026-12-24T12:30:00Z', now), '明天 20:30');
  assert.strictEqual(plannedLabel('2026-12-25T12:30:00Z', now), '12月25日 20:30');
  assert.strictEqual(plannedLabel(null, now), '');
});

ok('气泡与列表默认阈值', () => {
  assert.strictEqual(displayMode(5), 'bubble');
  assert.strictEqual(displayMode(6), 'list');
  assert.strictEqual(displayMode(10, 'bubble'), 'bubble');
});

console.log('[check-time] cloud parseRemindAt');

ok('无时区按 UTC+8 解释', () => {
  assert.strictEqual(
    parseRemindAt('2026-11-27T20:00:00').toISOString(),
    '2026-11-27T12:00:00.000Z'
  );
});

ok('带 Z / +08:00 按绝对时间', () => {
  assert.strictEqual(
    parseRemindAt('2026-11-27T12:00:00.000Z').toISOString(),
    '2026-11-27T12:00:00.000Z'
  );
  assert.strictEqual(
    parseRemindAt('2026-11-27T20:00:00+08:00').toISOString(),
    '2026-11-27T12:00:00.000Z'
  );
});

ok('日期-only 按 UTC+8 零点', () => {
  assert.strictEqual(
    parseRemindAt('2026-11-27').toISOString(),
    '2026-11-26T16:00:00.000Z'
  );
});

ok('空值 / 非法值返回 null', () => {
  assert.strictEqual(parseRemindAt(null), null);
  assert.strictEqual(parseRemindAt(''), null);
  assert.strictEqual(parseRemindAt('not-a-date'), null);
});

ok('Date / 时间戳可用', () => {
  assert.strictEqual(
    parseRemindAt(new Date('2026-11-27T12:00:00.000Z')).toISOString(),
    '2026-11-27T12:00:00.000Z'
  );
  assert.strictEqual(
    parseRemindAt(Date.parse('2026-11-27T12:00:00.000Z')).toISOString(),
    '2026-11-27T12:00:00.000Z'
  );
});

console.log(`[check-time] ${passed} passed`);
