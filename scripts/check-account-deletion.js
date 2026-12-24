'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { createAccountDeleter, UID_COLLECTIONS } = require('../cloudfunctions/userAccount/account-deletion');

const UID = `u${'a'.repeat(31)}`;
const OTHER = `u${'b'.repeat(31)}`;
const IDENTITY = 'identity-a';

class FakeDb {
  constructor() { this.collections = new Map(); }
  ensure(name) {
    if (!this.collections.has(name)) this.collections.set(name, new Map());
    return this.collections.get(name);
  }
  set(name, id, data) { this.ensure(name).set(id, { ...data, _id: id }); }
  get(name, id) { return this.ensure(name).get(id) || null; }
  collection(name) {
    const db = this;
    return {
      doc(id) {
        return {
          async get() {
            const row = db.get(name, id);
            if (!row) throw new Error(`document with _id ${id} does not exist`);
            return { data: structuredClone(row) };
          },
          async remove() { db.ensure(name).delete(id); return { stats: { removed: 1 } }; }
        };
      },
      where(query) {
        return {
          limit() { return this; },
          async get() {
            return { data: [...db.ensure(name).values()].filter(row => row.uid === query.uid).map(row => structuredClone(row)) };
          },
          async remove() {
            let removed = 0;
            for (const [id, row] of db.ensure(name)) {
              if (row.uid === query.uid) { db.ensure(name).delete(id); removed++; }
            }
            return { stats: { removed } };
          }
        };
      }
    };
  }
  async runTransaction(callback) {
    return callback({ collection: name => this.collection(name) });
  }
}

(async () => {
  const db = new FakeDb();
  db.set('users', UID, { nickname: '待注销', avatar_cloud_path: 'cloud://env/avatar', status: 'active' });
  db.set('users', OTHER, { nickname: '保留用户', status: 'active' });
  db.set('user_identities', IDENTITY, { uid: UID, subject: 'openid-a' });
  db.set('user_identities', 'identity-b', { uid: OTHER, subject: 'openid-b' });
  for (const name of UID_COLLECTIONS) {
    db.set(name, `owned-${name}`, { uid: UID, value: 'private' });
    db.set(name, `other-${name}`, { uid: OTHER, value: 'keep' });
  }
  db.set('ai_usage_daily', 'global', { scope: 'global', daily_llm_requests: 3 });
  db.set('ai_quota_whitelist', UID, { enabled: true });
  db.set('ai_quota_whitelist', OTHER, { enabled: true });

  const deleted = [];
  const deleteFile = async ({ fileList }) => { deleted.push(...fileList); return { fileList: [] }; };
  const deleter = createAccountDeleter({ db, deleteFile, logger: { error() {} } });
  const result = await deleter.deleteCurrent(UID, IDENTITY);
  assert.equal(result.success, true);
  assert.equal(result.deleted, true);
  assert.deepEqual(deleted, ['cloud://env/avatar']);
  assert.equal(db.get('users', UID), null);
  assert.equal(db.get('user_identities', IDENTITY), null);
  assert.equal(db.get('ai_quota_whitelist', UID), null);
  assert.equal(db.get('ai_usage_daily', 'global').daily_llm_requests, 3);
  for (const name of UID_COLLECTIONS) {
    assert.equal(db.get(name, `owned-${name}`), null, `${name} must delete owned record`);
    assert.ok(db.get(name, `other-${name}`), `${name} must keep another user's record`);
  }
  assert.ok(db.get('users', OTHER));
  assert.ok(db.get('user_identities', 'identity-b'));

  assert.equal((await deleter.deleteCurrent(UID, IDENTITY)).alreadyDeleted, true, '注销重试保持幂等');

  const blocked = new FakeDb();
  blocked.set('users', UID, { avatar_cloud_path: 'cloud://env/avatar' });
  blocked.set('user_identities', IDENTITY, { uid: UID });
  blocked.set('tasks', 't1', { uid: UID });
  const failed = await createAccountDeleter({
    db: blocked,
    deleteFile: async () => { throw new Error('storage unavailable'); },
    logger: { error() {} }
  }).deleteCurrent(UID, IDENTITY);
  assert.equal(failed.code, 'ACCOUNT_DELETION_FAILED');
  assert.equal(failed.retryable, true);
  assert.ok(blocked.get('users', UID));
  assert.ok(blocked.get('tasks', 't1'));

  const runtime = fs.readFileSync(path.join(__dirname, '../cloudfunctions/userAccount/runtime.js'), 'utf8');
  assert.ok(runtime.includes("case 'deleteAccount'"));
  console.log('account deletion passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
