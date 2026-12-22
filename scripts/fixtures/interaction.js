'use strict';
const { identityDocumentId } = require('../../shared/cloud-auth');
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
    const data = this._matching();
    if (this.db.afterPage) await this.db.afterPage(this.name, this.state.skip);
    return {data};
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
          if (this.db.maxWrites && this.writes.size>=this.db.maxWrites) throw Error('transaction size limit');
          if (this.db.failWrite === name || (data.type && this.db.failWrite === data.type)) throw new Error('injected failure');
          this.writes.set(`${name}\0${id}`, {
            collection: name,
            id,
            mode: 'set',
            data: clone(data)
          });
          return { _id: id };
        },
        remove: async () => this.writes.set(name + ':' + id, { collection: name, id, remove: true })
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
      if (write.remove) { collection.delete(write.id); continue; }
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
        if (db.failWrite===name) throw Error('injected');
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
    for (let n = 0; n < 12; n++) {
      const before = this.epoch || 0;
      const tx = new FakeTransaction(this, this.snapshot());
      const result = await callback(tx);
      if (before !== (this.epoch || 0)) continue;
      tx.commit();
      if (tx.writes.size) this.epoch = before + 1;
      return result;
    }
    throw new Error('transaction conflict');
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


function setup() {
  const db = new FakeDb();
  seedIdentity(db, { uid: UID_A, openid: OPENID_A });
  seedIdentity(db, { uid: UID_B, openid: OPENID_B });
  let ms = Date.parse('2026-12-22T04:00:00Z'), seq = 0;
  const now = () => new Date(ms);
  const request = (action, fields = {}) => ({ action, requestId: ms + '_' + String(++seq).padStart(32,'0'), ...fields });
  const options = { db, now, logger, operationKey: 'local-fixture', cloud: cloudFor(OPENID_A) };
  const task = (openid = OPENID_A) => require('../../cloudfunctions/taskCrud/runtime').createTaskCrud({
    ...options, cloud: cloudFor(openid)
  }).main;
  const item = { clientItemId:'a', content:'带充电器', planned_at:null, scene:null, routine:false };
  return { db, now, request, options, task, item, advance: n => { ms += n; } };
}
module.exports = { setup, UID_A, UID_B, OPENID_A, OPENID_B, cloudFor, seedIdentity, FakeDb };
