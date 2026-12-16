/**
 * business-uid-cutover — taskCrud/remind 运行时归属、鉴权与提醒收件人自测
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { identityDocumentId } = require(path.join(ROOT, 'shared/cloud-auth'));
const { createTaskCrud } = require(path.join(ROOT, 'cloudfunctions/taskCrud/runtime'));
const { createReminder } = require(path.join(ROOT, 'cloudfunctions/remind/runtime'));
const reminder = require(path.join(ROOT, 'miniprogram/utils/reminder'));
const logic = require(path.join(ROOT, 'cloudfunctions/remind/logic'));

const APP_ID = 'wx-app';
const UID_A = `u${'a'.repeat(31)}`;
const UID_B = `u${'b'.repeat(31)}`;
const UID_C = `u${'c'.repeat(31)}`;
const UID_D = `u${'d'.repeat(31)}`;
const OPENID_A = 'openid-a';
const OPENID_B = 'openid-b';
const NOW = new Date('2026-12-16T00:30:00.000Z'); // 08:30 Asia/Shanghai
const logger = { error: () => {}, warn: () => {}, log: () => {} };

function clone(value) {
  return structuredClone(value);
}

function cmp(a, b) {
  if (a instanceof Date || b instanceof Date) {
    return new Date(a).getTime() - new Date(b).getTime();
  }
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function matchesOperand(actual, expected) {
  if (!expected || typeof expected !== 'object' || !expected.__fakeOp) {
    return actual === expected;
  }
  if (expected.__fakeOp === 'neq') return actual !== expected.value;
  if (expected.__fakeOp === 'cmp') {
    if (actual === undefined || actual === null) return false;
    const result = cmp(actual, expected.value);
    if (expected.kind === 'gte') return result >= 0;
    if (expected.kind === 'lte') return result <= 0;
    if (expected.kind === 'gt') return result > 0;
    if (expected.kind === 'lt') return result < 0;
  }
  if (expected.__fakeOp === 'and') {
    return expected.ops.every((op) => matchesOperand(actual, op));
  }
  return false;
}

function matchesQuery(doc, query) {
  if (!query || typeof query !== 'object') return true;
  if (query.__fakeLogic === 'or') {
    return query.queries.some((item) => matchesQuery(doc, item));
  }
  return Object.entries(query).every(([key, expected]) => (
    matchesOperand(doc[key], expected)
  ));
}

function cmpOp(kind, value) {
  const op = { __fakeOp: 'cmp', kind, value };
  op.and = (other) => ({ __fakeOp: 'and', ops: [op, other] });
  return op;
}

const command = {
  neq: (value) => ({ __fakeOp: 'neq', value }),
  gte: (value) => cmpOp('gte', value),
  lte: (value) => cmpOp('lte', value),
  gt: (value) => cmpOp('gt', value),
  lt: (value) => cmpOp('lt', value),
  or: (queries) => ({ __fakeLogic: 'or', queries })
};

class FakeQuery {
  constructor(db, name, query, state) {
    this.db = db;
    this.name = name;
    this.query = query || {};
    this.state = state || { orders: [], skip: 0, limit: null };
  }

  _with(patch) {
    return new FakeQuery(
      this.db,
      this.name,
      this.query,
      Object.assign({}, this.state, patch)
    );
  }

  orderBy(field, direction) {
    return this._with({
      orders: this.state.orders.concat([{ field, direction: direction || 'asc' }])
    });
  }

  skip(count) {
    return this._with({ skip: Math.max(0, Number(count) || 0) });
  }

  limit(count) {
    return this._with({ limit: Math.max(0, Number(count) || 0) });
  }

  _matching() {
    const records = this.db.collections.get(this.name);
    if (!records) return [];
    let docs = [...records.values()]
      .map((record) => record.value)
      .filter((doc) => matchesQuery(doc, this.query));
    if (this.state.orders.length) {
      docs.sort((a, b) => {
        for (const order of this.state.orders) {
          const result = cmp(a[order.field], b[order.field]);
          if (result !== 0) return order.direction === 'desc' ? -result : result;
        }
        return 0;
      });
    }
    docs = docs.slice(this.state.skip);
    if (this.state.limit !== null) docs = docs.slice(0, this.state.limit);
    return docs.map(clone);
  }

  async get() {
    return { data: this._matching() };
  }

  async count() {
    return { total: this._matching().length };
  }

  async update({ data }) {
    let updated = 0;
    const records = this.db.collections.get(this.name);
    if (records) {
      for (const record of records.values()) {
        if (!matchesQuery(record.value, this.query)) continue;
        record.value = Object.assign({}, clone(record.value), clone(data));
        record.version += 1;
        updated += 1;
      }
    }
    return { stats: { updated } };
  }

  async remove() {
    let removed = 0;
    const records = this.db.collections.get(this.name);
    if (records) {
      for (const [id, record] of [...records.entries()]) {
        if (!matchesQuery(record.value, this.query)) continue;
        records.delete(id);
        removed += 1;
      }
    }
    return { stats: { removed } };
  }
}

class FakeTransaction {
  constructor(db, snapshot) {
    this.db = db;
    this.snapshot = snapshot;
    this.writes = new Map();
  }

  collection(name) {
    return {
      doc: (id) => ({
        get: async () => {
          const record = this.snapshot.get(name) && this.snapshot.get(name).get(id);
          if (!record) {
            throw new Error(`document.get:fail document with _id ${id} does not exist`);
          }
          return { data: clone(record.value) };
        },
        set: async ({ data }) => {
          this.writes.set(`${name}\0${id}`, {
            collection: name,
            id,
            mode: 'set',
            data: clone(data)
          });
          return { _id: id };
        }
      })
    };
  }

  commit() {
    for (const write of this.writes.values()) {
      let collection = this.db.collections.get(write.collection);
      if (!collection) {
        collection = new Map();
        this.db.collections.set(write.collection, collection);
      }
      const previous = collection.get(write.id);
      const value = Object.assign({ _id: write.id }, clone(write.data));
      collection.set(write.id, {
        value,
        version: previous ? previous.version + 1 : 1
      });
    }
  }
}

class FakeDb {
  constructor() {
    this.collections = new Map();
    this.command = command;
    this.runTransactionCalls = 0;
    this.sequence = 0;
  }

  snapshot() {
    const result = new Map();
    for (const [name, records] of this.collections.entries()) {
      result.set(name, new Map(
        [...records.entries()].map(([id, record]) => [id, clone(record)])
      ));
    }
    return result;
  }

  collection(name) {
    const db = this;
    return {
      where(query) {
        return new FakeQuery(db, name, query);
      },
      add: async ({ data }) => {
        db.sequence += 1;
        const id = data && data._id ? data._id : `auto_${db.sequence}`;
        if (!db.collections.has(name)) db.collections.set(name, new Map());
        const records = db.collections.get(name);
        if (records.has(id)) {
          const error = new Error('duplicate key');
          error.errCode = -502001;
          throw error;
        }
        const value = Object.assign({}, clone(data), { _id: id });
        records.set(id, { value, version: 1 });
        return { _id: id };
      },
      doc: (id) => ({
        get: async () => {
          const records = db.collections.get(name);
          const record = records && records.get(id);
          if (!record) {
            throw new Error(`document.get:fail document with _id ${id} does not exist`);
          }
          return { data: clone(record.value) };
        },
        set: async ({ data }) => {
          if (!db.collections.has(name)) db.collections.set(name, new Map());
          const records = db.collections.get(name);
          const previous = records.get(id);
          records.set(id, {
            value: Object.assign({ _id: id }, clone(data)),
            version: previous ? previous.version + 1 : 1
          });
          return { _id: id };
        },
        update: async ({ data }) => {
          const records = db.collections.get(name);
          const previous = records && records.get(id);
          if (!previous) {
            const error = new Error('document does not exist');
            error.errCode = -502001;
            throw error;
          }
          records.set(id, {
            value: Object.assign({}, clone(previous.value), clone(data), { _id: id }),
            version: previous.version + 1
          });
          return { stats: { updated: 1 } };
        }
      })
    };
  }

  async runTransaction(callback) {
    this.runTransactionCalls += 1;
    const transaction = new FakeTransaction(this, this.snapshot());
    const result = await callback(transaction);
    transaction.commit();
    return result;
  }

  setDocument(name, id, value) {
    if (!this.collections.has(name)) this.collections.set(name, new Map());
    const records = this.collections.get(name);
    const previous = records.get(id);
    records.set(id, {
      value: clone(Object.assign({ _id: id }, value)),
      version: previous ? previous.version + 1 : 1
    });
  }

  getDocument(name, id) {
    const records = this.collections.get(name);
    const record = records && records.get(id);
    return record ? clone(record.value) : null;
  }

  getCollection(name) {
    const records = this.collections.get(name);
    return records ? [...records.values()].map((r) => clone(r.value)) : [];
  }
}

function userRecord(status = 'active') {
  return {
    nickname: 'Jott 用户',
    avatar_cloud_path: null,
    status,
    profile_completed_at: null,
    created_at: NOW,
    updated_at: NOW
  };
}

function seedIdentity(db, { uid, openid, userStatus = 'active', identityStatus = 'active' }) {
  db.setDocument('users', uid, userRecord(userStatus));
  const identityId = identityDocumentId({
    provider: 'wechat_mp',
    appId: APP_ID,
    subject: openid
  });
  db.setDocument('user_identities', identityId, {
    uid,
    provider: 'wechat_mp',
    subject: openid,
    app_id: APP_ID,
    status: identityStatus,
    created_at: NOW
  });
}

function cloudFor(openid, sends = []) {
  return {
    getWXContext: () => ({ APPID: APP_ID, OPENID: openid, ENV: 'env-test' }),
    openapi: {
      subscribeMessage: {
        send: async (options) => {
          sends.push(options);
          return { errCode: 0 };
        }
      }
    }
  };
}

function taskClock() {
  return new Date(NOW.getTime());
}

async function testTaskCrudUidOwnershipAndIsolation() {
  const db = new FakeDb();
  seedIdentity(db, { uid: UID_A, openid: OPENID_A });
  seedIdentity(db, { uid: UID_B, openid: OPENID_B });
  db.setDocument('tasks', 'old-done-a', {
    uid: UID_A,
    content: '上月完成',
    scene_id: 'work',
    list_id: 'old-list',
    status: 'done',
    created_at: new Date('2026-10-01T00:00:00.000Z'),
    completed_at: new Date('2026-11-01T00:00:00.000Z'),
    list_closed_at: new Date('2026-11-01T00:00:00.000Z')
  });
  const taskA = createTaskCrud({
    cloud: cloudFor(OPENID_A),
    db,
    now: taskClock,
    logger
  });
  const taskB = createTaskCrud({
    cloud: cloudFor(OPENID_B),
    db,
    now: taskClock,
    logger
  });
  const authCallsBefore = db.runTransactionCalls;
  const added = await taskA.main({
    action: 'batchAdd',
    uid: UID_B,
    openid: OPENID_B,
    _openid: OPENID_B,
    tasks: [
      { content: '取牛奶', scene_id: 'goout', created_by: 'manual' },
      { content: '带钥匙', scene_id: 'goout', created_by: 'manual' }
    ]
  });
  assert.strictEqual(added.success, true);
  assert.strictEqual(added.count, 2);
  assert.strictEqual(db.runTransactionCalls - authCallsBefore, 1, '每个请求只解析一次身份');

  const taskDocs = db.getCollection('tasks').filter((doc) => doc._id !== 'old-done-a');
  assert.strictEqual(taskDocs.length, 2);
  for (const doc of taskDocs) {
    assert.strictEqual(doc.uid, UID_A);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(doc, '_openid'), false);
  }
  const logs = db.getCollection('behavior_logs');
  assert.strictEqual(logs.length, 2);
  assert.ok(logs.every((log) => log.uid === UID_A && !('_openid' in log)));
  assert.strictEqual(logs[0].action, 'add');

  const listId = taskDocs[0].list_id;
  const firstId = taskDocs[0]._id;
  const secondId = taskDocs[1]._id;
  assert.ok(listId);

  const sceneA = await taskA.main({ action: 'getByScene', sceneId: 'goout' });
  assert.strictEqual(sceneA.success, true);
  assert.strictEqual(sceneA.tasks.length, 2);
  const sceneB = await taskB.main({ action: 'getByScene', sceneId: 'goout' });
  assert.strictEqual(sceneB.success, true);
  assert.strictEqual(sceneB.tasks.length, 0);

  const edited = await taskA.main({
    action: 'updateTask',
    taskId: firstId,
    content: '取两瓶牛奶',
    remindAt: null
  });
  assert.strictEqual(edited.success, true);
  const blockedEdit = await taskB.main({
    action: 'updateTask',
    taskId: firstId,
    content: '越权修改',
    remindAt: null
  });
  assert.strictEqual(blockedEdit.success, false);
  assert.strictEqual(db.getDocument('tasks', firstId).content, '取两瓶牛奶');

  const toggled = await taskA.main({ action: 'toggleTask', taskId: firstId, status: 'done' });
  assert.strictEqual(toggled.success, true);
  const blockedToggle = await taskB.main({
    action: 'toggleTask',
    taskId: firstId,
    status: 'pending'
  });
  assert.strictEqual(blockedToggle.success, false);
  assert.strictEqual(db.getDocument('tasks', firstId).status, 'done');

  const recentA = await taskA.main({ action: 'getRecentTasks', limit: 10 });
  assert.strictEqual(recentA.tasks.length, 1);
  assert.strictEqual(recentA.tasks[0]._id, secondId);
  const recentB = await taskB.main({ action: 'getRecentTasks', limit: 10 });
  assert.strictEqual(recentB.tasks.length, 0);

  const allA = await taskA.main({
    action: 'getAllTasks',
    limit: 100,
    skip: 0,
    todayStart: '2026-12-16T00:00:00+08:00'
  });
  assert.strictEqual(allA.tasks.length, 2);
  assert.strictEqual(allA.todayDoneCount, 1);
  const allB = await taskB.main({
    action: 'getAllTasks',
    limit: 100,
    skip: 0,
    todayStart: '2026-12-16T00:00:00+08:00'
  });
  assert.strictEqual(allB.tasks.length, 0);

  const notClosed = await taskA.main({ action: 'closeList', listId });
  assert.strictEqual(notClosed.success, false);
  assert.strictEqual(notClosed.pendingCount, 1);
  await taskA.main({ action: 'toggleTask', taskId: secondId, status: 'done' });
  const closed = await taskA.main({ action: 'closeList', listId });
  assert.strictEqual(closed.success, true);
  assert.strictEqual(closed.closedCount, 2);

  const loose = await taskA.main({
    action: 'batchAdd',
    tasks: [{ content: '零散待办', scene_id: null, created_by: 'manual' }]
  });
  const looseId = loose.insertedIds[0];
  const blockedDelete = await taskB.main({ action: 'deleteTask', taskId: looseId });
  assert.strictEqual(blockedDelete.success, false);
  const deleted = await taskA.main({ action: 'deleteTask', taskId: looseId });
  assert.strictEqual(deleted.success, true);
  assert.strictEqual(db.getDocument('tasks', looseId), null);

  const historyA = await taskA.main({ action: 'getHistory', limit: 30, skip: 0 });
  assert.strictEqual(historyA.success, true);
  assert.ok(historyA.records.some((record) => record._id === 'old-done-a'));
  assert.ok(historyA.records.every((record) => !('uid' in record) && !('_openid' in record)));
  const historyB = await taskB.main({ action: 'getHistory', limit: 30, skip: 0 });
  assert.strictEqual(historyB.records.length, 0);

  const statsA = await taskA.main({ action: 'getProfileStats', uid: UID_B });
  assert.strictEqual(statsA.totalCount, 3);
  assert.ok(statsA.firstCreatedAt);
  const statsB = await taskB.main({ action: 'getProfileStats', uid: UID_A });
  assert.strictEqual(statsB.totalCount, 0);

  const statusA = await taskA.main({
    action: 'getSceneStatus',
    sceneIds: ['goout', 'work']
  });
  assert.strictEqual(statusA.success, true);
  assert.strictEqual(statusA.scenes[0].totalCount, 0, '已关闭清单不计入进行中');
  assert.strictEqual(statusA.scenes[1].totalCount, 0, '已关闭清单与历史记录的 uid 隔离');
  const statusB = await taskB.main({ action: 'getSceneStatus', sceneIds: ['work'] });
  assert.strictEqual(statusB.totalPending, 0);
}

async function testTaskCrudAuthBoundary() {
  const db = new FakeDb();
  seedIdentity(db, { uid: UID_A, openid: OPENID_A, userStatus: 'pending_deletion' });
  seedIdentity(db, { uid: UID_B, openid: OPENID_B, userStatus: 'disabled' });
  const pendingRuntime = createTaskCrud({
    cloud: cloudFor(OPENID_A),
    db,
    now: taskClock,
    logger
  });
  const pendingResult = await pendingRuntime.main({
    action: 'batchAdd',
    tasks: [{ content: '冷静期可记录', scene_id: null, created_by: 'manual' }]
  });
  assert.strictEqual(pendingResult.success, true);
  assert.strictEqual(db.getCollection('tasks')[0].uid, UID_A);

  const disabledRuntime = createTaskCrud({
    cloud: cloudFor(OPENID_B),
    db,
    now: taskClock,
    logger
  });
  const disabled = await disabledRuntime.main({ action: 'getProfileStats' });
  assert.strictEqual(disabled.code, 'AUTH_ACCOUNT_DISABLED');
  assert.strictEqual(disabled.retryable, false);

  const anonymous = createTaskCrud({
    cloud: { getWXContext: () => ({ APPID: APP_ID, OPENID: '' }) },
    db,
    now: taskClock,
    logger
  });
  const noAuth = await anonymous.main({ action: 'getProfileStats' });
  assert.strictEqual(noAuth.code, 'AUTH_UNAUTHENTICATED');
  assert.strictEqual(db.getDocument('tasks', 'no-such'), null);
}

function enabledTimes() {
  return reminder.DEFAULT_TIMES.map((item) => ({ ...item, enabled: true }));
}

function morningOnlyTimes() {
  return reminder.DEFAULT_TIMES.map((item, index) => ({
    ...item,
    enabled: index === 0
  }));
}

function createReminderFor(openid, db, sends, clock = NOW) {
  return createReminder({
    cloud: cloudFor(openid, sends),
    db,
    fetch: async () => {
      throw new Error('fetch should not be called in this test');
    },
    now: () => new Date(clock.getTime()),
    logger,
    deepseekApiKey: ''
  });
}

async function testRemindInteractiveUidAndRecipient() {
  const db = new FakeDb();
  seedIdentity(db, { uid: UID_A, openid: OPENID_A });
  seedIdentity(db, { uid: UID_B, openid: OPENID_B });
  const sends = [];
  const runtimeA = createReminderFor(OPENID_A, db, sends);
  const runtimeB = createReminderFor(OPENID_B, db, sends);

  const saved = await runtimeA.main({
    action: 'saveSettings',
    enabled: true,
    times: enabledTimes(),
    prompted: true,
    uid: UID_B,
    openid: OPENID_B
  });
  assert.strictEqual(saved.success, true);
  const stored = db.getDocument('reminder_settings', UID_A);
  assert.ok(stored);
  assert.strictEqual(stored.uid, UID_A);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(stored, '_openid'), false);
  assert.strictEqual(db.getDocument('reminder_settings', UID_B), null);

  const settingsA = await runtimeA.main({ action: 'getSettings' });
  assert.strictEqual(settingsA.success, true);
  assert.strictEqual(settingsA.exists, true);
  assert.strictEqual(settingsA.enabled, true);
  const settingsB = await runtimeB.main({ action: 'getSettings' });
  assert.strictEqual(settingsB.exists, false);

  db.setDocument('tasks', 'task-a', {
    uid: UID_A,
    content: '甲的待办',
    status: 'pending',
    list_closed_at: null,
    created_at: NOW
  });
  db.setDocument('tasks', 'task-b', {
    uid: UID_B,
    content: '乙的待办',
    status: 'pending',
    list_closed_at: null,
    created_at: NOW
  });
  const sent = await runtimeA.main({ action: 'sendTest' });
  assert.strictEqual(sent.success, true);
  assert.strictEqual(sends.length, 1);
  assert.strictEqual(sends[0].touser, OPENID_A);
  assert.ok(sends[0].data.thing2.value.includes('甲的待办'));
  assert.strictEqual(sends[0].data.thing2.value.includes('乙的待办'), false);
  const logs = db.getCollection('reminder_logs');
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].uid, UID_A);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(logs[0], '_openid'), false);

  const forgedTimer = await runtimeA.main({ Type: 'Timer' });
  assert.strictEqual(forgedTimer.success, false, '带微信身份的客户端不能伪造 timer 事件');
  assert.strictEqual(sends.length, 1);
  assert.strictEqual(db.getCollection('reminder_logs').length, 1);

  db.setDocument('users', UID_B, userRecord('disabled'));
  const rejected = await runtimeB.main({ action: 'getSettings' });
  assert.strictEqual(rejected.code, 'AUTH_ACCOUNT_DISABLED');
}

async function testReminderTimerUidRecipientAndIdempotency() {
  const db = new FakeDb();
  seedIdentity(db, { uid: UID_A, openid: OPENID_A });
  seedIdentity(db, { uid: UID_B, openid: OPENID_B });
  db.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes(),
    timezone: 'Asia/Shanghai',
    prompted_at: NOW,
    created_at: NOW,
    updated_at: NOW
  });
  db.setDocument('tasks', 'task-a', {
    uid: UID_A,
    content: '上午取快递',
    status: 'pending',
    list_closed_at: null,
    remind_at: new Date('2026-12-16T00:35:00.000Z'),
    created_at: NOW
  });
  db.setDocument('tasks', 'task-b', {
    uid: UID_B,
    content: '乙不应被发送',
    status: 'pending',
    list_closed_at: null,
    remind_at: new Date('2026-12-16T00:35:00.000Z'),
    created_at: NOW
  });
  const sends = [];
  const runtime = createReminderFor(null, db, sends, NOW);
  const first = await runtime.main({ Type: 'Timer' });
  assert.strictEqual(first.success, true);
  assert.strictEqual(sends.length, 1);
  assert.strictEqual(sends[0].touser, OPENID_A);
  assert.ok(sends[0].data.thing2.value.includes('取快递'));
  assert.strictEqual(sends[0].data.thing2.value.includes('乙不应'), false);
  const logId = logic.logId('2026-12-16', 'morning', UID_A);
  const log = db.getDocument('reminder_logs', logId);
  assert.ok(log);
  assert.strictEqual(log.uid, UID_A);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(log, '_openid'), false);
  assert.strictEqual(log.status, 'sent');

  const second = await runtime.main({ TriggerName: 'remindTick' });
  assert.strictEqual(second.success, true);
  assert.strictEqual(sends.length, 1, '同 uid/日期/档位重复触发不得重复发送');
}

async function testReminderTimerRecipientSafety() {
  const db = new FakeDb();
  db.setDocument('users', UID_C, userRecord());
  db.setDocument('users', UID_D, userRecord());
  db.setDocument('reminder_settings', UID_C, {
    uid: UID_C,
    enabled: true,
    times: morningOnlyTimes(),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  db.setDocument('reminder_settings', UID_D, {
    uid: UID_D,
    enabled: true,
    times: morningOnlyTimes(),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  db.setDocument('tasks', 'task-c', {
    uid: UID_C,
    content: '无身份用户',
    status: 'pending',
    list_closed_at: null,
    created_at: NOW
  });
  db.setDocument('tasks', 'task-d', {
    uid: UID_D,
    content: '多身份用户',
    status: 'pending',
    list_closed_at: null,
    created_at: NOW
  });
  const identityD1 = identityDocumentId({
    provider: 'wechat_mp',
    appId: APP_ID,
    subject: 'openid-d1'
  });
  const identityD2 = identityDocumentId({
    provider: 'wechat_mp',
    appId: APP_ID,
    subject: 'openid-d2'
  });
  db.setDocument('user_identities', identityD1, {
    uid: UID_D,
    provider: 'wechat_mp',
    subject: 'openid-d1',
    app_id: APP_ID,
    status: 'active'
  });
  db.setDocument('user_identities', identityD2, {
    uid: UID_D,
    provider: 'wechat_mp',
    subject: 'openid-d2',
    app_id: APP_ID,
    status: 'active'
  });
  const sends = [];
  const runtime = createReminderFor(null, db, sends, NOW);
  const result = await runtime.main({ Type: 'Timer' });
  assert.strictEqual(result.success, true);
  assert.strictEqual(sends.length, 0, '收件人不唯一或缺失时不得猜测发送');
}

async function testReminderAllPendingAndRescheduleRetry() {
  const db = new FakeDb();
  seedIdentity(db, { uid: UID_A, openid: OPENID_A });
  db.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes(),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  db.setDocument('tasks', 'task-future', {
    uid: UID_A,
    content: '未来任务',
    status: 'pending',
    list_closed_at: null,
    remind_at: new Date('2026-12-19T03:30:00.000Z'),
    created_at: NOW
  });
  db.setDocument('tasks', 'task-no-time', {
    uid: UID_A,
    content: '无时间任务',
    status: 'pending',
    list_closed_at: null,
    remind_at: null,
    created_at: NOW
  });
  const sends = [];
  const runtime = createReminderFor(null, db, sends, NOW);
  const result = await runtime.main({ Type: 'Timer' });
  assert.strictEqual(result.success, true);
  assert.strictEqual(sends.length, 1);
  assert.ok(sends[0].data.thing2.value.includes('未来任务'));
  assert.ok(sends[0].data.thing2.value.includes('无时间任务'));

  const db2 = new FakeDb();
  seedIdentity(db2, { uid: UID_A, openid: OPENID_A });
  db2.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes(),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  const sends2 = [];
  const runtimeAt830 = createReminderFor(null, db2, sends2, NOW);
  const skipped = await runtimeAt830.main({ Type: 'Timer' });
  assert.strictEqual(skipped.skipped, 1);
  const logId = logic.logId('2026-12-16', 'morning', UID_A);
  assert.strictEqual(db2.getDocument('reminder_logs', logId).status, 'skipped');

  db2.setDocument('tasks', 'task-later', {
    uid: UID_A,
    content: '改时间后提醒',
    status: 'pending',
    list_closed_at: null,
    remind_at: null,
    created_at: NOW
  });
  db2.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes().map((item, index) => (
      index === 0 ? { ...item, time: '08:35' } : item
    )),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  const runtimeAt835 = createReminderFor(
    null,
    db2,
    sends2,
    new Date('2026-12-16T00:35:00.000Z')
  );
  const retried = await runtimeAt835.main({ Type: 'Timer' });
  assert.strictEqual(retried.sent, 1, 'skipped 后改时间应允许重试');
  assert.strictEqual(sends2.length, 1);
  assert.strictEqual(db2.getDocument('reminder_logs', logId).status, 'sent');
  assert.strictEqual(db2.getDocument('reminder_logs', logId).slot_time, '08:35');

  db2.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes().map((item, index) => (
      index === 0 ? { ...item, time: '08:40' } : item
    )),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  const runtimeAt840 = createReminderFor(
    null,
    db2,
    sends2,
    new Date('2026-12-16T00:40:00.000Z')
  );
  const afterSent = await runtimeAt840.main({ Type: 'Timer' });
  assert.strictEqual(afterSent.success, true);
  assert.strictEqual(sends2.length, 1, 'sent 后改时间不得重复发送');
  assert.strictEqual(db2.getDocument('reminder_logs', logId).slot_time, '08:35');

  const db3 = new FakeDb();
  seedIdentity(db3, { uid: UID_A, openid: OPENID_A });
  db3.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes(),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  const sends3 = [];
  const sameTimeRuntime = createReminderFor(null, db3, sends3, NOW);
  await sameTimeRuntime.main({ Type: 'Timer' });
  db3.setDocument('tasks', 'task-after-skip', {
    uid: UID_A,
    content: '同一时间新增',
    status: 'pending',
    list_closed_at: null,
    remind_at: null,
    created_at: NOW
  });
  const sameTimeAgain = await sameTimeRuntime.main({ TriggerName: 'remindTick' });
  assert.strictEqual(sameTimeAgain.success, true);
  assert.strictEqual(sends3.length, 0, '同 slot_time 的 skipped 不重复尝试');

  const db4 = new FakeDb();
  seedIdentity(db4, { uid: UID_A, openid: OPENID_A });
  db4.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes(),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  db4.setDocument('tasks', 'task-retry-failed', {
    uid: UID_A,
    content: '失败后重试',
    status: 'pending',
    list_closed_at: null,
    remind_at: null,
    created_at: NOW
  });
  let sendAttempts = 0;
  const failingCloud = {
    getWXContext: () => ({ APPID: APP_ID, OPENID: null, ENV: 'env-test' }),
    openapi: {
      subscribeMessage: {
        send: async () => {
          sendAttempts += 1;
          if (sendAttempts === 1) {
            const error = new Error('subscribe quota exhausted');
            error.errCode = 43101;
            throw error;
          }
          return { errCode: 0 };
        }
      }
    }
  };
  const runtimeAt830ForFail = createReminder({
    cloud: failingCloud,
    db: db4,
    fetch: async () => {
      throw new Error('fetch should not be called in this test');
    },
    now: () => new Date(NOW.getTime()),
    logger,
    deepseekApiKey: ''
  });
  const failed = await runtimeAt830ForFail.main({ Type: 'Timer' });
  assert.strictEqual(failed.failed, 1);
  assert.strictEqual(db4.getDocument('reminder_logs', logId).status, 'failed');
  db4.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes().map((item, index) => (
      index === 0 ? { ...item, time: '08:35' } : item
    )),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  const runtimeAt835ForFail = createReminder({
    cloud: failingCloud,
    db: db4,
    fetch: async () => {
      throw new Error('fetch should not be called in this test');
    },
    now: () => new Date('2026-12-16T00:35:00.000Z'),
    logger,
    deepseekApiKey: ''
  });
  const retriedAfterFail = await runtimeAt835ForFail.main({ Type: 'Timer' });
  assert.strictEqual(retriedAfterFail.sent, 1, 'failed 后改时间应允许重试');
  assert.strictEqual(sendAttempts, 2);
  assert.strictEqual(db4.getDocument('reminder_logs', logId).status, 'sent');
}

async function testReminderConcurrentRescheduleRetry() {
  const db = new FakeDb();
  seedIdentity(db, { uid: UID_A, openid: OPENID_A });
  db.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes().map((item, index) => (
      index === 0 ? { ...item, time: '08:35' } : item
    )),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  db.setDocument('tasks', 'task-concurrent-retry', {
    uid: UID_A,
    content: '并发重试只发一次',
    status: 'pending',
    list_closed_at: null,
    remind_at: null,
    created_at: NOW
  });
  const logId = logic.logId('2026-12-16', 'morning', UID_A);
  db.setDocument('reminder_logs', logId, {
    uid: UID_A,
    date: '2026-12-16',
    slot: 'morning',
    slot_time: '08:30',
    status: 'skipped',
    task_count: 0,
    summary: null,
    ai_failed: false,
    error_code: null,
    error_msg: null,
    created_at: NOW,
    sent_at: null
  });
  const sends = [];
  const at835 = new Date('2026-12-16T00:35:00.000Z');
  const runtimeA = createReminderFor(null, db, sends, at835);
  const runtimeB = createReminderFor(null, db, sends, at835);
  const results = await Promise.all([
    runtimeA.main({ Type: 'Timer' }),
    runtimeB.main({ TriggerName: 'remindTick' })
  ]);
  assert.ok(results.every((result) => result.success));
  assert.strictEqual(sends.length, 1, '并发重试只能领取一次');
  assert.strictEqual(db.getDocument('reminder_logs', logId).status, 'sent');
}

async function testReminderAiRequestTimeoutIsThreeSeconds() {
  const db = new FakeDb();
  seedIdentity(db, { uid: UID_A, openid: OPENID_A });
  db.setDocument('reminder_settings', UID_A, {
    uid: UID_A,
    enabled: true,
    times: morningOnlyTimes(),
    timezone: 'Asia/Shanghai',
    created_at: NOW,
    updated_at: NOW
  });
  db.setDocument('tasks', 'task-ai-timeout', {
    uid: UID_A,
    content: 'AI 超时也要提醒',
    status: 'pending',
    list_closed_at: null,
    remind_at: null,
    created_at: NOW
  });
  const sends = [];
  let fetchOptions = null;
  const runtime = createReminder({
    cloud: cloudFor(null, sends),
    db,
    fetch: async (url, options) => {
      fetchOptions = options;
      const error = new Error('request timeout');
      error.type = 'request-timeout';
      throw error;
    },
    now: () => new Date(NOW.getTime()),
    logger,
    deepseekApiKey: 'test-key'
  });
  const result = await runtime.main({ Type: 'Timer' });
  assert.strictEqual(result.sent, 1);
  assert.strictEqual(fetchOptions && fetchOptions.timeout, 3000, 'AI 请求上限应为 3 秒');
  assert.strictEqual(sends.length, 1);
  const logId = logic.logId('2026-12-16', 'morning', UID_A);
  const log = db.getDocument('reminder_logs', logId);
  assert.strictEqual(log.status, 'sent');
  assert.strictEqual(log.ai_failed, true);
}

async function main() {
  await testTaskCrudUidOwnershipAndIsolation();
  await testTaskCrudAuthBoundary();
  await testRemindInteractiveUidAndRecipient();
  await testReminderTimerUidRecipientAndIdempotency();
  await testReminderTimerRecipientSafety();
  await testReminderAllPendingAndRescheduleRetry();
  await testReminderConcurrentRescheduleRetry();
  await testReminderAiRequestTimeoutIsThreeSeconds();
  console.log('Business uid checks passed: taskCrud/remind uid 归属、隔离、鉴权与提醒收件人');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
