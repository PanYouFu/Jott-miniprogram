/**
 * business-uid-cutover — 迁移规划、幂等与提醒防双发自测
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const {
  planMigration,
  applyMigration
} = require(path.join(ROOT, 'scripts/business-uid-migration'));
const {
  parseArgs,
  selectPlan
} = require(path.join(ROOT, 'scripts/migrate-business-uid'));

const UID_A = `u${'a'.repeat(31)}`;
const UID_B = `u${'b'.repeat(31)}`;
const OPENID_A = 'openid-a';
const OPENID_B = 'openid-b';
const NOW = new Date('2026-12-16T00:00:00.000Z');

function identity(uid, subject, overrides = {}) {
  return Object.assign({
    uid,
    provider: 'wechat_mp',
    subject,
    status: 'active'
  }, overrides);
}

function source(overrides = {}) {
  return Object.assign({
    tasks: [],
    behavior_logs: [],
    reminder_settings: [],
    reminder_logs: []
  }, overrides);
}

function fakeWriter() {
  const calls = [];
  return {
    calls,
    async updateDocument(collection, id, patch) {
      calls.push({ type: 'update', collection, id, patch });
    },
    async setDocument(collection, id, data) {
      calls.push({ type: 'set', collection, id, data });
    }
  };
}

function testPlanMapsExistingDevData() {
  const data = source({
    tasks: [
      { _id: 't1', _openid: OPENID_A, content: '一' },
      { _id: 't2', _openid: OPENID_A, content: '二' },
      { _id: 't3', _openid: OPENID_A, content: '已映射', uid: UID_A }
    ],
    behavior_logs: [
      { _id: 'b1', _openid: OPENID_A, action: 'add' }
    ],
    reminder_logs: [
      { _id: 'r1', _openid: OPENID_A, status: 'sent' }
    ],
    reminder_settings: [
      {
        _id: OPENID_A,
        _openid: OPENID_A,
        enabled: true,
        times: [{ key: 'morning', time: '08:30', enabled: true }],
        timezone: 'Asia/Shanghai',
        prompted_at: NOW,
        created_at: NOW,
        updated_at: NOW
      }
    ]
  });
  const plan = planMigration({
    source: data,
    identities: [identity(UID_A, OPENID_A)]
  });
  assert.strictEqual(plan.ok, true);
  assert.deepStrictEqual(plan.summary.tasks, {
    scanned: 3,
    alreadyMapped: 1,
    toUpdate: 2,
    conflicts: 0
  });
  assert.deepStrictEqual(plan.summary.behavior_logs, {
    scanned: 1,
    alreadyMapped: 0,
    toUpdate: 1,
    conflicts: 0
  });
  assert.deepStrictEqual(plan.summary.reminder_logs, {
    scanned: 1,
    alreadyMapped: 0,
    toUpdate: 1,
    conflicts: 0
  });
  assert.deepStrictEqual(plan.summary.reminder_settings, {
    scanned: 1,
    alreadyMapped: 0,
    toCreate: 1,
    toDisable: 1,
    conflicts: 0
  });
  assert.strictEqual(plan.actions.setUid.length, 4);
  assert.strictEqual(plan.actions.createSettings.length, 1);
  assert.deepStrictEqual(plan.actions.disableLegacySettings, [OPENID_A]);
  const summaryText = JSON.stringify(plan.summary);
  assert.strictEqual(summaryText.includes(OPENID_A), false);
  assert.strictEqual(summaryText.includes(UID_A), false);
}

async function testApplyWritesInSafeOrderAndIsIdempotent() {
  const data = source({
    tasks: [{ _id: 't1', _openid: OPENID_A }],
    reminder_settings: [{
      _id: OPENID_A,
      _openid: OPENID_A,
      enabled: true,
      times: [{ key: 'morning', time: '08:30', enabled: true }],
      timezone: 'Asia/Shanghai',
      prompted_at: NOW,
      created_at: NOW,
      updated_at: NOW
    }]
  });
  const plan = planMigration({
    source: data,
    identities: [identity(UID_A, OPENID_A)]
  });
  const writer = fakeWriter();
  const result = await applyMigration({ plan, write: writer });
  assert.deepStrictEqual(result, {
    ok: true,
    applied: {
      tasks: 1,
      behavior_logs: 0,
      reminder_logs: 0,
      settingsCreated: 1,
      settingsDisabled: 1
    }
  });
  const setIndex = writer.calls.findIndex((call) => call.type === 'set');
  const disableIndex = writer.calls.findIndex((call) => (
    call.type === 'update'
    && call.collection === 'reminder_settings'
    && call.id === OPENID_A
  ));
  assert.ok(setIndex >= 0);
  assert.ok(disableIndex > setIndex, '必须先创建 uid 设置，再禁用 legacy 设置');
  const created = writer.calls[setIndex];
  assert.strictEqual(created.id, UID_A);
  assert.strictEqual(created.data.uid, UID_A);
  assert.strictEqual(created.data.enabled, true);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(created.data, '_openid'), false);
  assert.strictEqual(
    writer.calls[disableIndex].patch.enabled,
    false
  );

  const after = source({
    tasks: [{ _id: 't1', _openid: OPENID_A, uid: UID_A }],
    reminder_settings: [
      {
        _id: UID_A,
        uid: UID_A,
        enabled: true,
        times: [{ key: 'morning', time: '08:30', enabled: true }],
        timezone: 'Asia/Shanghai',
        prompted_at: NOW,
        created_at: NOW,
        updated_at: NOW
      },
      {
        _id: OPENID_A,
        _openid: OPENID_A,
        enabled: false,
        times: [{ key: 'morning', time: '08:30', enabled: true }],
        timezone: 'Asia/Shanghai',
        prompted_at: NOW,
        created_at: NOW,
        updated_at: NOW
      }
    ]
  });
  const rerun = planMigration({
    source: after,
    identities: [identity(UID_A, OPENID_A)]
  });
  assert.strictEqual(rerun.ok, true);
  assert.strictEqual(rerun.actions.setUid.length, 0);
  assert.strictEqual(rerun.actions.createSettings.length, 0);
  assert.strictEqual(rerun.actions.disableLegacySettings.length, 0);
  const writer2 = fakeWriter();
  const result2 = await applyMigration({ plan: rerun, write: writer2 });
  assert.strictEqual(result2.ok, true);
  assert.strictEqual(writer2.calls.length, 0);
}

function testConflictsAbortWithoutWrites() {
  const cases = [
    {
      name: 'missing owner',
      data: source({ tasks: [{ _id: 't1' }] }),
      identities: [identity(UID_A, OPENID_A)]
    },
    {
      name: 'unmapped openid',
      data: source({ tasks: [{ _id: 't1', _openid: OPENID_B }] }),
      identities: [identity(UID_A, OPENID_A)]
    },
    {
      name: 'existing uid mismatch',
      data: source({
        behavior_logs: [{ _id: 'b1', _openid: OPENID_A, uid: UID_B }]
      }),
      identities: [identity(UID_A, OPENID_A)]
    },
    {
      name: 'ambiguous identity subject',
      data: source({ tasks: [{ _id: 't1', _openid: OPENID_A }] }),
      identities: [
        identity(UID_A, OPENID_A),
        identity(UID_B, OPENID_A)
      ]
    },
    {
      name: 'duplicate legacy reminder settings for one uid',
      data: source({
        reminder_settings: [
          { _id: OPENID_A, _openid: OPENID_A, enabled: true },
          { _id: 'legacy-copy', _openid: OPENID_A, enabled: true }
        ]
      }),
      identities: [identity(UID_A, OPENID_A)]
    },
    {
      name: 'existing uid setting conflicts with legacy mapping',
      data: source({
        reminder_settings: [
          { _id: OPENID_A, _openid: OPENID_A, enabled: true },
          { _id: UID_B, uid: UID_A, enabled: true }
        ]
      }),
      identities: [identity(UID_A, OPENID_A)]
    }
  ];

  for (const item of cases) {
    const plan = planMigration({
      source: item.data,
      identities: item.identities
    });
    assert.strictEqual(plan.ok, false, item.name);
    assert.ok(plan.summary.conflicts > 0, item.name);
  }
}

async function testConflictPlanCannotApply() {
  const plan = planMigration({
    source: source({ tasks: [{ _id: 't1', _openid: 'unknown' }] }),
    identities: [identity(UID_A, OPENID_A)]
  });
  const writer = fakeWriter();
  const result = await applyMigration({ plan, write: writer });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(writer.calls.length, 0);
}

async function testExistingUidSettingWinsAndLegacyIsDisabled() {
  const data = source({
    reminder_settings: [
      {
        _id: UID_A,
        uid: UID_A,
        enabled: false,
        times: [{ key: 'morning', time: '09:00', enabled: false }],
        timezone: 'Asia/Shanghai',
        created_at: NOW,
        updated_at: NOW
      },
      {
        _id: OPENID_A,
        _openid: OPENID_A,
        enabled: true,
        times: [{ key: 'morning', time: '08:30', enabled: true }],
        timezone: 'Asia/Shanghai',
        created_at: NOW,
        updated_at: NOW
      }
    ]
  });
  const plan = planMigration({
    source: data,
    identities: [identity(UID_A, OPENID_A)]
  });
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.summary.reminder_settings.toCreate, 0);
  assert.strictEqual(plan.summary.reminder_settings.toDisable, 1);
  const writer = fakeWriter();
  const result = await applyMigration({ plan, write: writer });
  assert.strictEqual(result.applied.settingsCreated, 0);
  assert.strictEqual(result.applied.settingsDisabled, 1);
  assert.strictEqual(writer.calls.some((call) => call.type === 'set'), false);
  assert.strictEqual(writer.calls.length, 1);
  assert.strictEqual(writer.calls[0].id, OPENID_A);
}

function testCliPhases() {
  const args = parseArgs([
    '--env', 'env-test',
    '--phase', 'data',
    '--apply',
    '--confirm-env', 'env-test'
  ]);
  assert.deepStrictEqual(args, {
    envId: 'env-test',
    confirmEnv: 'env-test',
    apply: true,
    phase: 'data',
    help: false
  });
  const plan = planMigration({
    source: source({
      tasks: [{ _id: 't1', _openid: OPENID_A }],
      reminder_settings: [{ _id: OPENID_A, _openid: OPENID_A, enabled: true }]
    }),
    identities: [identity(UID_A, OPENID_A)]
  });
  const dataOnly = selectPlan(plan, 'data');
  assert.strictEqual(dataOnly.actions.setUid.length, 1);
  assert.strictEqual(dataOnly.actions.createSettings.length, 0);
  assert.strictEqual(dataOnly.actions.disableLegacySettings.length, 0);
  const settingsOnly = selectPlan(plan, 'settings');
  assert.strictEqual(settingsOnly.actions.setUid.length, 0);
  assert.strictEqual(settingsOnly.actions.createSettings.length, 1);
  assert.strictEqual(settingsOnly.actions.disableLegacySettings.length, 1);
}

async function main() {
  testPlanMapsExistingDevData();
  await testApplyWritesInSafeOrderAndIsIdempotent();
  testConflictsAbortWithoutWrites();
  await testConflictPlanCannotApply();
  await testExistingUidSettingWinsAndLegacyIsDisabled();
  testCliPhases();
  console.log('Business uid migration checks passed: dry-run 计划、幂等 apply、冲突中止与提醒防双发');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
