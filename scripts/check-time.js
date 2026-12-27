process.env.TZ = 'Asia/Shanghai';
const assert = require('assert');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { dayKey, untilTomorrow, plannedLabel, displayMode } = require(path.join(ROOT, 'miniprogram/utils/scene-layout.js'));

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

console.log(`[check-time] ${passed} passed`);
