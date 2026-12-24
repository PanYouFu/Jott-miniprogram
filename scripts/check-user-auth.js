/**
 * 用户与资料 — 切片 1 身份与鉴权基础自测
 *
 * 覆盖可信上下文、事务并发幂等、状态策略、公开字段裁剪、
 * 客户端身份参数隔离、数据库失败收敛和启动预取单飞。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const {
  AuthError,
  identityDocumentId,
  normalizeWechatMpIdentity
} = require(path.join(ROOT, 'shared/cloud-auth'));
const {
  createUserAccount
} = require(path.join(ROOT, 'cloudfunctions/userAccount/runtime'));
const {
  createEnsureUser
} = require(path.join(ROOT, 'miniprogram/utils/user-account'));

function clone(value) {
  return structuredClone(value);
}

function transactionConflict() {
  const error = new Error('transaction conflict');
  error.code = 'TRANSACTION_CONFLICT';
  return error;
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
            const error = new Error(
              `document.get:fail document with _id ${id} does not exist`
            );
            error.errCode = -1;
            throw error;
          }
          return { data: clone(record.value) };
        },
        set: async ({ data }) => {
          const document = Object.assign({ _id: id }, clone(data));
          this.writes.set(`${name}\0${id}`, {
            collection: name,
            id,
            document
          });
          return { _id: id };
        }
      })
    };
  }

  commit() {
    for (const write of this.writes.values()) {
      const current = this.db.collections.get(write.collection);
      const currentRecord = current && current.get(write.id);
      const snapshotCollection = this.snapshot.get(write.collection);
      const snapshotRecord = snapshotCollection && snapshotCollection.get(write.id);
      const currentVersion = currentRecord ? currentRecord.version : 0;
      const snapshotVersion = snapshotRecord ? snapshotRecord.version : 0;
      if (currentVersion !== snapshotVersion) {
        throw transactionConflict();
      }
    }

    for (const write of this.writes.values()) {
      let collection = this.db.collections.get(write.collection);
      if (!collection) {
        collection = new Map();
        this.db.collections.set(write.collection, collection);
      }
      const previous = collection.get(write.id);
      collection.set(write.id, {
        value: clone(write.document),
        version: previous ? previous.version + 1 : 1
      });
    }
  }
}

class FakeDb {
  constructor() {
    this.collections = new Map();
    this.runTransactionCalls = 0;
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

  async runTransaction(callback, retries = 3) {
    this.runTransactionCalls += 1;
    let lastConflict = null;

    for (let attempt = 0; attempt < retries; attempt += 1) {
      const transaction = new FakeTransaction(this, this.snapshot());
      try {
        const result = await callback(transaction);
        transaction.commit();
        return result;
      } catch (error) {
        if (error && error.code === 'TRANSACTION_CONFLICT') {
          lastConflict = error;
          continue;
        }
        throw error;
      }
    }

    throw lastConflict || new Error('transaction attempts exhausted');
  }

  documents(collection, id) {
    const records = this.collections.get(collection);
    if (!records) return [];
    if (id) return records.has(id) ? [clone(records.get(id).value)] : [];
    return [...records.values()].map((record) => clone(record.value));
  }

  setDocument(collection, id, value) {
    if (!this.collections.has(collection)) this.collections.set(collection, new Map());
    const records = this.collections.get(collection);
    const previous = records.get(id);
    records.set(id, {
      value: clone(Object.assign({ _id: id }, value)),
      version: previous ? previous.version + 1 : 1
    });
  }

  collection(name) {
    return {
      doc: id => ({
        get: async () => {
          const rows = this.documents(name, id);
          if (!rows.length) throw new Error(`document.get:fail document with _id ${id} does not exist`);
          return { data: rows[0] };
        }
      })
    };
  }
}

const FIXED_NOW = new Date('2026-12-15T02:00:00.000Z');
const logger = { error: () => {} };

function makeRuntime(db, context) {
  return createUserAccount({
    db,
    now: () => new Date(FIXED_NOW.getTime()),
    logger,
    cloud: {
      getWXContext: () => (typeof context === 'function' ? context() : context)
    }
  });
}

async function testIdentityNormalization() {
  const identity = normalizeWechatMpIdentity({
    APPID: ' wx-app ',
    OPENID: ' openid-a ',
    UNIONID: ' union-1 '
  });
  assert.deepStrictEqual(identity, {
    provider: 'wechat_mp',
    appId: 'wx-app',
    subject: 'openid-a',
    unionId: 'union-1'
  });

  const id = identityDocumentId(identity);
  assert.match(id, /^i[0-9a-f]{31}$/);
  assert.strictEqual(id.length, 32);
  assert.strictEqual(id.includes('openid-a'), false);
  assert.strictEqual(identityDocumentId(Object.assign({}, identity)), id);
  assert.notStrictEqual(
    identityDocumentId(Object.assign({}, identity, { appId: 'wx-other' })),
    id
  );
  assert.notStrictEqual(
    identityDocumentId(Object.assign({}, identity, { subject: 'openid-b' })),
    id
  );
  assert.match(
    identityDocumentId({ provider: 'phone', appId: null, subject: 'phone-hash' }),
    /^i[0-9a-f]{31}$/,
    '无 app_id 的手机号身份也应能生成稳定文档 ID'
  );

  for (const context of [
    null,
    {},
    { APPID: 'wx-app' },
    { OPENID: 'openid-a' },
    { APPID: '  ', OPENID: 'openid-a' }
  ]) {
    assert.throws(
      () => normalizeWechatMpIdentity(context),
      (error) => error instanceof AuthError && error.code === 'AUTH_UNAUTHENTICATED'
    );
  }
}

async function testFirstAndRepeatedEnsureUser() {
  const db = new FakeDb();
  const account = makeRuntime(db, {
    APPID: 'wx-app',
    OPENID: 'openid-a',
    UNIONID: 'union-a'
  });

  const first = await account.main({
    action: 'ensureUser',
    uid: 'u_forged',
    openid: 'openid-forged',
    appId: 'wx-forged'
  });

  assert.strictEqual(first.success, true);
  assert.match(first.user.uid, /^u[0-9a-f]{31}$/);
  assert.notStrictEqual(first.user.uid, 'u_forged');
  assert.strictEqual(first.user.nickname, 'Jott 用户');
  assert.strictEqual(first.user.avatarCloudPath, null);
  assert.strictEqual(first.user.status, 'active');
  assert.strictEqual(first.user.theme, 'warm');
  assert.strictEqual(first.user.profileCompletedAt, null);
  assert.strictEqual(first.user.createdAt.toISOString(), FIXED_NOW.toISOString());
  assert.strictEqual('identity' in first, false);
  assert.strictEqual('subject' in first.user, false);
  assert.strictEqual(JSON.stringify(first).includes('openid-a'), false);
  assert.strictEqual(JSON.stringify(first).includes('openid-forged'), false);

  const users = db.documents('users');
  const identities = db.documents('user_identities');
  assert.strictEqual(users.length, 1);
  assert.strictEqual(identities.length, 1);
  assert.deepStrictEqual(users[0], {
    _id: first.user.uid,
    nickname: 'Jott 用户',
    avatar_cloud_path: null,
    status: 'active',
    theme: 'warm',
    theme_explicit: false,
    profile_completed_at: null,
    created_at: FIXED_NOW,
    updated_at: FIXED_NOW
  });
  assert.deepStrictEqual(identities[0], {
    _id: identityDocumentId({
      provider: 'wechat_mp',
      appId: 'wx-app',
      subject: 'openid-a'
    }),
    uid: first.user.uid,
    provider: 'wechat_mp',
    subject: 'openid-a',
    app_id: 'wx-app',
    union_id: 'union-a',
    phone_hash: null,
    phone_ciphertext: null,
    phone_masked: null,
    verified_at: null,
    status: 'active',
    created_at: FIXED_NOW
  });

  const before = db.runTransactionCalls;
  const second = await account.main({ action: 'ensureUser' });
  assert.strictEqual(second.success, true);
  assert.strictEqual(second.user.uid, first.user.uid);
  assert.strictEqual(second.user.theme, 'warm');
  assert.strictEqual(db.documents('users').length, 1);
  assert.strictEqual(db.documents('user_identities').length, 1);
  assert.strictEqual(db.runTransactionCalls, before, '已有身份走只读解析，不重复开启事务');
}

async function testConcurrentCreation() {
  const db = new FakeDb();
  const account = makeRuntime(db, { APPID: 'wx-app', OPENID: 'openid-race' });

  const results = await Promise.all(
    Array.from({ length: 24 }, () => account.main({ action: 'ensureUser' }))
  );

  assert.ok(results.every((result) => result.success));
  assert.strictEqual(new Set(results.map((result) => result.user.uid)).size, 1);
  assert.strictEqual(db.documents('users').length, 1);
  assert.strictEqual(db.documents('user_identities').length, 1);
}

async function testDifferentIdentitiesAreIsolated() {
  const db = new FakeDb();
  let context = { APPID: 'wx-app', OPENID: 'openid-a' };
  const account = makeRuntime(db, () => context);

  const first = await account.main({ action: 'ensureUser' });
  context = { APPID: 'wx-app', OPENID: 'openid-b' };
  const second = await account.main({ action: 'ensureUser' });
  context = { APPID: 'wx-other', OPENID: 'openid-a' };
  const third = await account.main({ action: 'ensureUser' });

  assert.strictEqual(new Set([
    first.user.uid,
    second.user.uid,
    third.user.uid
  ]).size, 3);
  assert.strictEqual(db.documents('users').length, 3);
  assert.strictEqual(db.documents('user_identities').length, 3);
}

async function testAccountStatusPolicy() {
  const db = new FakeDb();
  const account = makeRuntime(db, { APPID: 'wx-app', OPENID: 'openid-a' });
  const created = await account.main({ action: 'ensureUser' });
  const uid = created.user.uid;

  db.setDocument('users', uid, Object.assign(
    {},
    db.documents('users', uid)[0],
    { status: 'pending_deletion' }
  ));

  const ensurePending = await account.main({ action: 'ensureUser' });
  assert.strictEqual(ensurePending.success, true);
  assert.strictEqual(ensurePending.user.status, 'pending_deletion');

  const authenticatorDb = db;
  const { createAuthenticator } = require(path.join(ROOT, 'shared/cloud-auth'));
  const authenticator = createAuthenticator({
    db: authenticatorDb,
    logger,
    now: () => FIXED_NOW
  });
  let called = 0;
  const rejected = await authenticator.withAuthenticatedUser({
    trustedContext: { APPID: 'wx-app', OPENID: 'openid-a' },
    handler: () => {
      called += 1;
      return { success: true };
    }
  });
  assert.strictEqual(rejected.success, false);
  assert.strictEqual(rejected.code, 'AUTH_ACCOUNT_PENDING_DELETION');
  assert.strictEqual(called, 0, '鉴权拒绝时 handler 不得执行');

  db.setDocument('users', uid, Object.assign(
    {},
    db.documents('users', uid)[0],
    { status: 'disabled' }
  ));
  const disabled = await account.main({ action: 'ensureUser' });
  assert.strictEqual(disabled.success, false);
  assert.strictEqual(disabled.code, 'AUTH_ACCOUNT_DISABLED');

  let activeCalled = 0;
  const disabledOverride = await authenticator.withAuthenticatedUser({
    trustedContext: { APPID: 'wx-app', OPENID: 'openid-a' },
    allowedStatuses: ['active', 'pending_deletion', 'disabled', 'unknown'],
    handler: ({ uid: resolvedUid, user }) => {
      activeCalled += 1;
      return { success: true, uid: resolvedUid, status: user.status };
    }
  });
  assert.strictEqual(disabledOverride.success, false);
  assert.strictEqual(disabledOverride.code, 'AUTH_ACCOUNT_DISABLED');
  assert.strictEqual(activeCalled, 0, 'allowedStatuses 不能放开 disabled');

  db.setDocument('users', uid, Object.assign(
    {},
    db.documents('users', uid)[0],
    { status: 'unknown_status' }
  ));
  const unknownStatus = await authenticator.withAuthenticatedUser({
    trustedContext: { APPID: 'wx-app', OPENID: 'openid-a' },
    allowedStatuses: ['active', 'unknown_status'],
    handler: () => {
      activeCalled += 1;
      return { success: true };
    }
  });
  assert.strictEqual(unknownStatus.success, false);
  assert.strictEqual(unknownStatus.code, 'AUTH_ACCOUNT_UNAVAILABLE');
  assert.strictEqual(activeCalled, 0, 'allowedStatuses 不能放开未知状态');

  db.setDocument('users', uid, Object.assign(
    {},
    db.documents('users', uid)[0],
    { status: 'active' }
  ));
  const identityId = identityDocumentId({
    provider: 'wechat_mp',
    appId: 'wx-app',
    subject: 'openid-a'
  });
  db.setDocument('user_identities', identityId, Object.assign(
    {},
    db.documents('user_identities', identityId)[0],
    { status: 'blocked' }
  ));
  const blockedIdentity = await account.main({ action: 'ensureUser' });
  assert.strictEqual(blockedIdentity.success, false);
  assert.strictEqual(blockedIdentity.code, 'AUTH_IDENTITY_INACTIVE');
}

async function testAuthenticationFailuresAndNoLeak() {
  const db = new FakeDb();
  let transactionCalls = db.runTransactionCalls;
  const unauthenticated = makeRuntime(db, { APPID: 'wx-app' });
  const noOpenid = await unauthenticated.main({ action: 'ensureUser' });
  assert.deepStrictEqual(noOpenid, {
    success: false,
    code: 'AUTH_UNAUTHENTICATED',
    error: '未获取到可信登录身份',
    retryable: false
  });
  assert.strictEqual(db.runTransactionCalls, transactionCalls);

  const missingAction = await unauthenticated.main({});
  assert.deepStrictEqual(missingAction, {
    success: false,
    code: 'INVALID_ACTION',
    error: '缺少必填参数: action',
    retryable: false
  });
  const unknown = await unauthenticated.main({ action: 'getSomeoneElse' });
  assert.deepStrictEqual(unknown, {
    success: false,
    code: 'INVALID_ACTION',
    error: '未知的 action: getSomeoneElse',
    retryable: false
  });

  const brokenDb = {
    runTransaction: async () => {
      const error = new Error('database contains secret openid-a');
      throw error;
    }
  };
  const broken = makeRuntime(brokenDb, { APPID: 'wx-app', OPENID: 'openid-a' });
  const unavailable = await broken.main({ action: 'ensureUser' });
  assert.strictEqual(unavailable.success, false);
  assert.strictEqual(unavailable.code, 'AUTH_UNAVAILABLE');
  assert.strictEqual(unavailable.retryable, true);
  assert.strictEqual(JSON.stringify(unavailable).includes('openid-a'), false);
  assert.strictEqual(JSON.stringify(unavailable).includes('database contains'), false);

  const corruptDb = new FakeDb();
  const identity = {
    provider: 'wechat_mp',
    appId: 'wx-app',
    subject: 'openid-corrupt'
  };
  const identityId = identityDocumentId(identity);
  corruptDb.setDocument('user_identities', identityId, {
    uid: 'u_missing_user',
    provider: identity.provider,
    subject: identity.subject,
    app_id: identity.appId,
    status: 'active'
  });
  const corrupt = makeRuntime(corruptDb, {
    APPID: 'wx-app',
    OPENID: 'openid-corrupt'
  });
  const inconsistent = await corrupt.main({ action: 'ensureUser' });
  assert.strictEqual(inconsistent.success, false);
  assert.strictEqual(inconsistent.code, 'AUTH_UNAVAILABLE');
  assert.strictEqual(corruptDb.documents('users').length, 0);
}

async function testClientEnsureUser() {
  let resolveCall;
  let calls = 0;
  const ensure = createEnsureUser((options) => {
    calls += 1;
    assert.deepStrictEqual(Object.keys(options.data), ['action']);
    assert.deepStrictEqual(options, {
      name: 'userAccount',
      data: { action: 'ensureUser' }
    });
    return new Promise((resolve) => {
      resolveCall = resolve;
    });
  });

  const first = ensure();
  const second = ensure();
  assert.strictEqual(first, second, '并发预取应共享同一个 Promise');
  assert.strictEqual(calls, 1);
  resolveCall({
    result: {
      success: true,
      user: { uid: 'u_client', nickname: 'Jott 用户' }
    }
  });
  const result = await first;
  assert.strictEqual(result.user.uid, 'u_client');

  const rejected = createEnsureUser(async () => ({
    result: {
      success: false,
      code: 'AUTH_ACCOUNT_DISABLED',
      error: '账号已停用',
      retryable: false
    }
  }));
  assert.deepStrictEqual(await rejected(), {
    success: false,
    code: 'AUTH_ACCOUNT_DISABLED',
    error: '账号已停用',
    retryable: false
  });

  const failing = createEnsureUser(async () => {
    throw new Error('network raw details');
  });
  const failed = await failing();
  assert.deepStrictEqual(failed, {
    success: false,
    code: 'AUTH_UNAVAILABLE',
    error: '账号服务暂不可用，请稍后重试',
    retryable: true
  });

  let retryCalls = 0;
  const retrying = createEnsureUser(async () => {
    retryCalls += 1;
    return { result: { success: true, user: { uid: `u_${retryCalls}` } } };
  });
  await retrying();
  await retrying();
  assert.strictEqual(retryCalls, 2, '上一请求结束后应允许重新预取');
}

async function testAppLaunchPrefetch() {
  const appPath = path.join(ROOT, 'miniprogram/app.js');
  const storage = new Map();
  const backgrounds = [];
  const page = { data: {}, setData(patch) { Object.assign(this.data, patch); } };
  global.getCurrentPages = () => [page];
  let definition;
  global.App = (options) => {
    definition = options;
  };
  global.wx = {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    setBackgroundColor: (value) => backgrounds.push(value.backgroundColor),
    cloud: {
      init: () => {},
      callFunction: async () => ({
        result: {
          success: true,
          user: { uid: 'u_app', nickname: '真实昵称', theme: 'warm' }
        }
      })
    }
  };

  delete require.cache[require.resolve(appPath)];
  require(appPath);
  const successApp = Object.create(definition);
  successApp.onLaunch();
  assert.strictEqual(successApp.globalData.currentUser, null, '预取完成前保持默认状态');
  const successResult = await successApp.userReady;
  assert.strictEqual(successResult.success, true);
  assert.strictEqual(successApp.globalData.currentUser.uid, 'u_app');
  assert.strictEqual(successApp.globalData.currentUser.nickname, '真实昵称');
  assert.strictEqual(successApp.globalData.theme, 'warm', '启动后应用服务端主题');
  assert.strictEqual(storage.get('jott.theme'), 'warm');
  assert.strictEqual(page.data.theme, 'warm');
  assert.strictEqual(backgrounds.at(-1), '#fff8f3');

  global.wx.cloud.callFunction = async () => {
    throw new Error('network unavailable');
  };
  delete require.cache[require.resolve(appPath)];
  require(appPath);
  const failureApp = Object.create(definition);
  failureApp.onLaunch();
  const failureResult = await failureApp.userReady;
  assert.strictEqual(failureResult.success, false);
  assert.strictEqual(failureResult.code, 'AUTH_UNAVAILABLE');
  assert.strictEqual(failureApp.globalData.currentUser, null, '预取失败不写入默认资料');
  assert.strictEqual(failureApp.globalData.theme, 'warm', '离线保留本机主题');
}

function testServerOnlyRules() {
  const expected = [
    'users',
    'user_identities',
    'auth_challenges',
    'account_deletion_requests'
  ];
  for (const collection of expected) {
    const file = path.join(
      ROOT,
      'cloudbase',
      'database',
      'rules',
      `${collection}.json`
    );
    const rule = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepStrictEqual(
      rule,
      { read: false, write: false },
      `${collection} 必须禁止客户端直接读写`
    );
  }
}

async function main() {
  await testIdentityNormalization();
  await testFirstAndRepeatedEnsureUser();
  await testConcurrentCreation();
  await testDifferentIdentitiesAreIsolated();
  await testAccountStatusPolicy();
  await testAuthenticationFailuresAndNoLeak();
  await testClientEnsureUser();
  testServerOnlyRules();
  await testAppLaunchPrefetch();
  console.log(
    'User auth checks passed: 可信上下文、幂等创建、并发唯一、状态硬拒绝、伪造参数隔离、PII 裁剪、规则禁读写、客户端单飞与启动降级'
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
