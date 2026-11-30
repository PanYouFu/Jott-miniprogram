/**
 * 时间/时区回归 — F2 解析入库 + F6 编辑共用
 *
 * 覆盖：本地 naive ↔ 绝对 ISO、云端无时区按 UTC+8 解析。
 * 运行：node scripts/check-time.js（脚本内已设 TZ=Asia/Shanghai）
 */
process.env.TZ = 'Asia/Shanghai';

const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const time = require(path.join(ROOT, 'miniprogram/utils/time.js'));
const { parseRemindAt } = require(path.join(ROOT, 'cloudfunctions/taskCrud/time.js'));

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('[check-time] local <-> absolute');

ok('绝对 Z → 本地 naive', () => {
  assert.strictEqual(
    time.toLocalNaive('2026-11-27T12:00:00.000Z'),
    '2026-11-27T20:00:00'
  );
});

ok('本地 naive 保持本地墙上时间', () => {
  assert.strictEqual(
    time.toLocalNaive('2026-11-27T20:00:00'),
    '2026-11-27T20:00:00'
  );
});

ok('+08:00 绝对时间 → 本地 naive', () => {
  assert.strictEqual(
    time.toLocalNaive('2026-11-27T20:00:00+08:00'),
    '2026-11-27T20:00:00'
  );
});

ok('AI 的 Z / +08:00 按墙上时间，不做 UTC 换算', () => {
  assert.strictEqual(
    time.toLocalWall('2026-11-27T20:00:00Z'),
    '2026-11-27T20:00:00'
  );
  assert.strictEqual(
    time.toLocalWall('2026-11-27T12:00:00.000Z'),
    '2026-11-27T12:00:00'
  );
  assert.strictEqual(
    time.toLocalWall('2026-11-27T20:00:00+08:00'),
    '2026-11-27T20:00:00'
  );
});

ok('本地 naive → 绝对 Z', () => {
  assert.strictEqual(
    time.toAbsoluteIso('2026-11-27T20:00:00'),
    '2026-11-27T12:00:00.000Z'
  );
});

ok('绝对 Z / +08:00 原样保留瞬间', () => {
  assert.strictEqual(
    time.toAbsoluteIso('2026-11-27T12:00:00.000Z'),
    '2026-11-27T12:00:00.000Z'
  );
  assert.strictEqual(
    time.toAbsoluteIso('2026-11-27T20:00:00+08:00'),
    '2026-11-27T12:00:00.000Z'
  );
});

ok('buildLocalDateTime 返回绝对 Z', () => {
  assert.strictEqual(
    time.buildLocalDateTime('2026-11-27', '20:00'),
    '2026-11-27T12:00:00.000Z'
  );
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
