/**
 * 第一层无原文行为事件 — 无头自测
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { identityDocumentId } = require(path.join(ROOT, 'shared/cloud-auth'));
const { createTaskCrud } = require(path.join(ROOT, 'cloudfunctions/taskCrud/runtime'));
const aiBehavior = require(path.join(ROOT, 'miniprogram/utils/ai-behavior'));

const APP_ID = 'wx-behavior-test';
const OPENID_A = 'openid-behavior-a';
const OPENID_B = 'openid-behavior-b';
const UID_A = `u${'a'.repeat(31)}`;
const UID_B = `u${'b'.repeat(31)}`;
const NOW = new Date('2026-12-17T02:00:00.000Z');
const SECRET_CONTENT = '极其机密的待办内容';

let passed = 0;

function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

async function okAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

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
  if (expected.__fakeOp === 'and') {
    return expected.ops.every((op) => matchesOperand(actual, op));
  }
  if (expected.__fakeOp === 'cmp') {
    if (actual === undefined || actual === null) return false;
    const result = cmp(actual, expected.value);
    if (expected.kind === 'gte') return result >= 0;
    if (expected.kind === 'lte') return result <= 0;
    if (expected.kind === 'gt') return result > 0;
    if (expected.kind === 'lt') return result < 0;
  }
  return false;
}

function matchesQuery(doc, query) {
  if (!query || typeof query !== 'object') return true;
  return Object.entries(query).every(([key, expected]) => (
    matchesOperand(doc[key], expected)
  ));
}

const command = {
  neq: (value) => ({ __fakeOp: 'neq', value })
};

class FakeQuery {
  constructor(db, name, query, state) {
    this.db = db;
    this.name = name;
    this.query = query || {};
    this.state = state || { orders: [], skip: 0, limit: null };
  }

  _with(patch) {
    return new FakeQuery(this.db, this.name, this.query, Object.assign({}, this.state, patch));
  }

  limit(count) {
    return this._with({ limit: Math.max(0, Number(count) || 0) });
  }

  orderBy(field, direction) {
    return this._with({
      orders: this.state.orders.concat([{ field, direction: direction || 'asc' }])
    });
  }

  skip(count) {
    return this._with({ skip: Math.max(0, Number(count) || 0) });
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
            data: clone(data)
          });
          return { _id: id };
        }
      })
    };
  }

  commit() {
    for (const write of this.writes.values()) {
      let records = this.db.collections.get(write.collection);
      if (!records) {
        records = new Map();
        this.db.collections.set(write.collection, records);
      }
      const previous = records.get(write.id);
      records.set(write.id, {
        value: Object.assign({ _id: write.id }, clone(write.data)),
        version: previous ? previous.version + 1 : 1
      });
    }
  }
}

class FakeDb {
  constructor() {
    this.collections = new Map();
    this.command = command;
    this.sequence = 0;
    this.failBehaviorWrites = false;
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
    const fail = () => {
      if (db.failBehaviorWrites && name === 'behavior_logs') {
        throw new Error('behavior storage failed');
      }
    };
    return {
      where(query) {
        return new FakeQuery(db, name, query);
      },
      add: async ({ data }) => {
        fail();
        db.sequence += 1;
        const id = data && data._id ? data._id : `auto_${db.sequence}`;
        if (!db.collections.has(name)) db.collections.set(name, new Map());
        const records = db.collections.get(name);
        if (records.has(id)) throw new Error('duplicate key');
        records.set(id, {
          value: Object.assign({ _id: id }, clone(data)),
          version: 1
        });
        return { _id: id };
      },
      doc: (id) => ({
        get: async () => {
          const records = db.collections.get(name);
          const record = records && records.get(id);
          if (!record) throw new Error(`document.get:fail document with _id ${id} does not exist`);
          return { data: clone(record.value) };
        },
        set: async ({ data }) => {
          fail();
          if (!db.collections.has(name)) db.collections.set(name, new Map());
          const records = db.collections.get(name);
          const previous = records.get(id);
          records.set(id, {
            value: Object.assign({ _id: id }, clone(data)),
            version: previous ? previous.version + 1 : 1
          });
          return { _id: id };
        }
      })
    };
  }

  async runTransaction(callback) {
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
      value: Object.assign({ _id: id }, clone(value)),
      version: previous ? previous.version + 1 : 1
    });
  }

  getCollection(name) {
    const records = this.collections.get(name);
    return records ? [...records.values()].map((record) => clone(record.value)) : [];
  }
}

function seedUser(db, uid, openid) {
  db.setDocument('users', uid, {
    nickname: 'Jott 用户',
    avatar_cloud_path: null,
    status: 'active',
    profile_completed_at: null,
    created_at: NOW,
    updated_at: NOW
  });
  db.setDocument('user_identities', identityDocumentId({
    provider: 'wechat_mp',
    appId: APP_ID,
    subject: openid
  }), {
    uid,
    provider: 'wechat_mp',
    subject: openid,
    app_id: APP_ID,
    status: 'active',
    created_at: NOW
  });
}

function createRuntime(db, openid, logger) {
  return createTaskCrud({
    cloud: {
      getWXContext: () => ({ APPID: APP_ID, OPENID: openid })
    },
    db,
    now: () => new Date(NOW.getTime()),
    logger: logger || { warn: () => {}, error: () => {} }
  });
}

function makeLogger() {
  const warnings = [];
  const errors = [];
  return {
    warnings,
    errors,
    logger: {
      warn: (...args) => warnings.push(args),
      error: (...args) => errors.push(args)
    }
  };
}

function assertNoContent(value, secret) {
  const json = JSON.stringify(value);
  assert.strictEqual(json.includes(secret), false);
  assert.strictEqual(json.includes('rawText'), false);
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    assert.strictEqual(Object.prototype.hasOwnProperty.call(node, 'content'), false);
    for (const child of Object.values(node)) walk(child);
  };
  walk(value);
}

async function main() {
  console.log('[check-ai-behavior] utils');

  ok('输入计数和限制提示按已有文案输出', () => {
    assert.strictEqual(aiBehavior.MAX_INPUT_CHARS, 1000);
    assert.deepStrictEqual(aiBehavior.getLimitNotices({}), []);
    assert.deepStrictEqual(aiBehavior.getLimitNotices({ truncated: true, warnings: [] }), [
      '内容较多，只整理了前 15 项，请拆分后继续'
    ]);
    assert.deepStrictEqual(aiBehavior.getLimitNotices({
      truncated: true,
      warnings: ['item_truncated']
    }), [
      aiBehavior.ITEM_TRUNCATED_NOTICE
    ]);
    assert.deepStrictEqual(aiBehavior.getLimitNotices({
      truncated: true,
      warnings: ['output_truncated', 'invalid_fields']
    }), [
      '内容较多，只整理了前 15 项，请拆分后继续',
      '部分时间或分类无法识别，请检查后添加'
    ]);
  });

  ok('AI review 只含分类和结果，不含原文', () => {
    const reviewId = aiBehavior.createReviewId(123456, () => 0.5);
    assert.match(reviewId, /^[a-z0-9_]+$/);
    const review = aiBehavior.buildAiReview({
      reviewId,
      source: 'voice',
      sceneId: 'goout',
      items: [
        {
          content: SECRET_CONTENT,
          _originalContent: '原始 AI 内容',
          _isAiSuggestion: true,
          _suggestionIndex: 0,
          status: 'pending',
          _edited: false,
          _originalSceneId: 'goout',
          _originalIconName: 'package',
          _originalHasTime: true
        },
        {
          content: SECRET_CONTENT + '拒绝',
          _isAiSuggestion: true,
          _suggestionIndex: 1,
          status: 'rejected',
          _edited: false,
          _originalSceneId: 'shop',
          _originalIconName: 'shopping-basket',
          _originalHasTime: false
        },
        {
          content: SECRET_CONTENT + '手动',
          _isAiSuggestion: false,
          status: 'pending'
        }
      ]
    });
    assert.deepStrictEqual(review, {
      reviewId,
      source: 'voice',
      sceneId: 'goout',
      shown: 2,
      accepted: 1,
      rejected: 1,
      edited: 1,
      manualAdded: 1,
      items: [
        {
          suggestionIndex: 0,
          outcome: 'accepted_edited',
          sceneId: 'goout',
          iconName: 'package',
          hasTime: true
        },
        {
          suggestionIndex: 1,
          outcome: 'rejected',
          sceneId: 'shop',
          iconName: 'shopping-basket',
          hasTime: false
        }
      ]
    });
    assertNoContent(review, SECRET_CONTENT);
  });

  await okAsync('skip/review 后台调用失败时吞掉异常且不阻断', async () => {
    const calls = [];
    const okSkip = await aiBehavior.recordTaskSkip('task-1', async (request) => {
      calls.push(request);
      return { result: { success: true } };
    });
    assert.strictEqual(okSkip, true);
    assert.deepStrictEqual(calls[0], {
      name: 'taskCrud',
      data: { action: 'recordTaskSkip', taskId: 'task-1' }
    });
    const failedSkip = await aiBehavior.recordTaskSkip('task-1', async () => {
      throw new Error('network');
    });
    assert.strictEqual(failedSkip, false);
    const reviewCalls = [];
    const review = { reviewId: 'r1', shown: 1 };
    const okReview = await aiBehavior.recordAiReview(review, async (request) => {
      reviewCalls.push(request);
      return { result: { success: true } };
    });
    assert.strictEqual(okReview, true);
    assert.deepStrictEqual(reviewCalls[0], {
      name: 'taskCrud',
      data: { action: 'recordAiReview', review }
    });
    const failedReview = await aiBehavior.recordAiReview(review, async () => {
      throw new Error('network');
    });
    assert.strictEqual(failedReview, false);
  });

  console.log('[check-ai-behavior] taskCrud');

  await okAsync('任务后续动作保留来源且所有日志都不含内容', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    seedUser(db, UID_B, OPENID_B);
    const capture = makeLogger();
    const taskA = createRuntime(db, OPENID_A, capture.logger);
    const taskB = createRuntime(db, OPENID_B, capture.logger);

    const added = await taskA.main({
      action: 'batchAdd',
      tasks: [
        { content: SECRET_CONTENT, scene_id: 'goout', created_by: 'ai_suggest' },
        { content: SECRET_CONTENT + '手工', scene_id: 'work', created_by: 'manual' }
      ]
    });
    assert.strictEqual(added.success, true);
    const [aiTaskId, manualTaskId] = added.insertedIds;

    await taskA.main({ action: 'toggleTask', taskId: aiTaskId, status: 'done' });
    await taskA.main({ action: 'toggleTask', taskId: aiTaskId, status: 'pending' });
    await taskA.main({
      action: 'updateTask',
      taskId: manualTaskId,
      content: SECRET_CONTENT + '已修改',
      remindAt: '2026-12-18T01:00:00.000Z'
    });
    const skipped = await taskA.main({ action: 'recordTaskSkip', taskId: manualTaskId });
    assert.strictEqual(skipped.success, true);
    const skippedByB = await taskB.main({ action: 'recordTaskSkip', taskId: manualTaskId });
    assert.strictEqual(skippedByB.success, false);
    const beforeDelete = countLogs(db, 'skip');
    const deleted = await taskA.main({ action: 'deleteTask', taskId: aiTaskId });
    assert.strictEqual(deleted.success, true);
    assert.strictEqual(countLogs(db, 'skip'), beforeDelete);
    const storedManual = db.getCollection('tasks').find((task) => task._id === manualTaskId);
    assert.strictEqual(storedManual.status, 'pending');

    const logs = db.getCollection('behavior_logs');
    const byAction = (action) => logs.filter((log) => log.action === action);
    assert.strictEqual(byAction('add').length, 2);
    assert.strictEqual(byAction('done')[0].source, 'ai_suggest');
    assert.strictEqual(byAction('restore')[0].source, 'ai_suggest');
    assert.strictEqual(byAction('delete')[0].source, 'ai_suggest');
    assert.strictEqual(byAction('skip').length, 1);
    assert.strictEqual(byAction('skip')[0].source, 'manual');
    const editLog = byAction('edit')[0];
    assert.strictEqual(editLog.source, 'manual');
    assert.deepStrictEqual(editLog.changed_fields.sort(), ['content', 'remind_at']);
    assertNoContent(logs, SECRET_CONTENT);
  });

  await okAsync('AI review 校验、幂等且不含原文', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    const taskA = createRuntime(db, OPENID_A);
    const review = {
      reviewId: 'review_123',
      source: 'text',
      sceneId: 'goout',
      shown: 2,
      accepted: 1,
      rejected: 1,
      edited: 1,
      manualAdded: 1,
      items: [
        {
          suggestionIndex: 0,
          outcome: 'accepted_edited',
          sceneId: 'goout',
          iconName: 'package',
          hasTime: true
        },
        {
          suggestionIndex: 1,
          outcome: 'rejected',
          sceneId: 'shop',
          iconName: 'shopping-basket',
          hasTime: false
        }
      ]
    };
    const first = await taskA.main({ action: 'recordAiReview', review });
    const second = await taskA.main({ action: 'recordAiReview', review });
    assert.strictEqual(first.success, true);
    assert.strictEqual(second.success, true);
    const reviews = db.getCollection('behavior_logs').filter((log) => log.action === 'ai_review');
    assert.strictEqual(reviews.length, 1);
    assert.match(reviews[0]._id, /^ar_[0-9a-f]{32}$/);
    assert.strictEqual(reviews[0].kind, 'ai_review');
    assert.strictEqual(reviews[0].source, 'ai_suggest');
    assert.strictEqual(reviews[0].uid, UID_A);
    assert.deepStrictEqual(reviews[0].counts, {
      shown: 2,
      accepted: 1,
      rejected: 1,
      edited: 1,
      manual_added: 1
    });
    assert.strictEqual(reviews[0].items.length, 2);
    assertNoContent(reviews, SECRET_CONTENT);

    const invalid = Object.assign({}, review, { shown: 3, accepted: 1, rejected: 1 });
    const rejected = await taskA.main({ action: 'recordAiReview', review: invalid });
    assert.strictEqual(rejected.success, false);
    assert.strictEqual(
      db.getCollection('behavior_logs').filter((log) => log.action === 'ai_review').length,
      1
    );
  });

  await okAsync('行为日志写入失败不阻断任务新增/完成/删除', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    db.failBehaviorWrites = true;
    const capture = makeLogger();
    const taskA = createRuntime(db, OPENID_A, capture.logger);
    const added = await taskA.main({
      action: 'batchAdd',
      tasks: [{ content: SECRET_CONTENT, scene_id: null, created_by: 'manual' }]
    });
    assert.strictEqual(added.success, true);
    const taskId = added.insertedIds[0];
    const done = await taskA.main({ action: 'toggleTask', taskId, status: 'done' });
    const restored = await taskA.main({ action: 'toggleTask', taskId, status: 'pending' });
    const skipFailed = await taskA.main({ action: 'recordTaskSkip', taskId });
    const deleted = await taskA.main({ action: 'deleteTask', taskId });
    assert.strictEqual(done.success, true);
    assert.strictEqual(restored.success, true);
    assert.strictEqual(skipFailed.success, false);
    assert.strictEqual(skipFailed.retryable, true);
    assert.strictEqual(deleted.success, true);
    assert.ok(capture.warnings.length >= 5);
    assert.strictEqual(JSON.stringify(capture.warnings).includes(SECRET_CONTENT), false);
  });

  console.log('[check-ai-behavior] page wiring');

  ok('页面接线只传 ID/匿名元数据', () => {
    const checklist = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/scene-checklist/index.js'),
      'utf8'
    );
    const result = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/ai-result/index.js'),
      'utf8'
    );
    assert.ok(checklist.includes('recordTaskSkip'));
    assert.ok(checklist.includes('e.detail.taskId'));
    assert.ok(result.includes('buildAiReview'));
    assert.ok(result.includes('recordAiReview'));
    assert.ok(result.includes('review.shown'));
  });

  console.log(`[check-ai-behavior] ${passed} passed`);
}

function countLogs(db, action) {
  return db.getCollection('behavior_logs').filter((log) => log.action === action).length;
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
