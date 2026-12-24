/**
 * profile-edit — 服务端与共享规则自测
 *
 * 覆盖昵称规则、头像 file ID 归属、用户事务、幂等、旧头像清理与鉴权。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const {
  DEFAULT_NICKNAME,
  normalizeNickname,
  validateNickname,
  needsProfileCompletion
} = require(path.join(ROOT, 'shared/user-profile/rules'));
const {
  AVATAR_UPLOAD_ID_PATTERN,
  createProfileUpdater,
  parseAvatarFileId
} = require(path.join(ROOT, 'cloudfunctions/userAccount/profile'));
const {
  createUserAccount
} = require(path.join(ROOT, 'cloudfunctions/userAccount/runtime'));
const {
  createProfileEditor
} = require(path.join(ROOT, 'miniprogram/utils/profile-edit'));

const FIXED_NOW = new Date('2026-12-15T14:00:00.000Z');
const ENV_ID = 'cloud-env';
const UID = `u${'a'.repeat(31)}`;
const OTHER_UID = `u${'b'.repeat(31)}`;
const UPLOAD_ID = '1'.repeat(32);
const OLD_UPLOAD_ID = '2'.repeat(32);
const NEW_UPLOAD_ID = '9'.repeat(32);
const logger = { error: () => {}, warn: () => {} };

function clone(value) {
  return structuredClone(value);
}

function conflict() {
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
        },
        update: async ({ data }) => {
          this.writes.set(`${name}\0${id}`, {
            collection: name,
            id,
            mode: 'update',
            data: clone(data)
          });
          return { stats: { updated: 1 } };
        }
      })
    };
  }

  commit() {
    for (const write of this.writes.values()) {
      const current = this.db.collections.get(write.collection);
      const currentRecord = current && current.get(write.id);
      const snapCollection = this.snapshot.get(write.collection);
      const snapRecord = snapCollection && snapCollection.get(write.id);
      if ((currentRecord ? currentRecord.version : 0) !== (snapRecord ? snapRecord.version : 0)) {
        throw conflict();
      }
    }
    for (const write of this.writes.values()) {
      let collection = this.db.collections.get(write.collection);
      if (!collection) {
        collection = new Map();
        this.db.collections.set(write.collection, collection);
      }
      const previous = collection.get(write.id);
      const value = write.mode === 'set'
        ? Object.assign({ _id: write.id }, clone(write.data))
        : Object.assign({}, previous ? clone(previous.value) : {}, clone(write.data), { _id: write.id });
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
    this.failTransactions = 0;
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

  collection(name) {
    return {
      doc: (id) => ({
        get: async () => {
          const records = this.collections.get(name);
          const record = records && records.get(id);
          if (!record) {
            throw new Error(`document.get:fail document with _id ${id} does not exist`);
          }
          return { data: clone(record.value) };
        }
      })
    };
  }

  async runTransaction(callback, retries = 3) {
    this.runTransactionCalls += 1;
    if (this.failTransactions > 0) {
      this.failTransactions -= 1;
      throw new Error('database unavailable');
    }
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

  setDocument(collection, id, value) {
    if (!this.collections.has(collection)) this.collections.set(collection, new Map());
    const records = this.collections.get(collection);
    const previous = records.get(id);
    records.set(id, {
      value: clone(Object.assign({ _id: id }, value)),
      version: previous ? previous.version + 1 : 1
    });
  }

  getDocument(collection, id) {
    const records = this.collections.get(collection);
    const record = records && records.get(id);
    return record ? clone(record.value) : null;
  }
}

class FakeStorage {
  constructor(envId = ENV_ID) {
    this.envId = envId;
    this.files = new Set();
    this.deleteCalls = [];
    this.failDelete = () => false;
  }

  fileId(cloudPath) {
    return `cloud://${this.envId}.bucket/${cloudPath}`;
  }

  put(cloudPath) {
    const fileID = this.fileId(cloudPath);
    this.files.add(fileID);
    return fileID;
  }

  async deleteFile({ fileList }) {
    this.deleteCalls.push(...fileList);
    if (this.failDelete(fileList[0])) throw new Error('delete unavailable');
    for (const fileID of fileList) this.files.delete(fileID);
    return { fileList: fileList.map((fileID) => ({ fileID, status: 0 })) };
  }
}

function avatarFileId(uploadId = UPLOAD_ID, extension = 'png', uid = UID, envId = ENV_ID) {
  return `cloud://${envId}.bucket/avatars/${uid}/${uploadId}.${extension}`;
}

function userRecord(overrides = {}) {
  return Object.assign({
    nickname: DEFAULT_NICKNAME,
    avatar_cloud_path: null,
    status: 'active',
    profile_completed_at: null,
    created_at: new Date('2026-12-14T00:00:00.000Z'),
    updated_at: new Date('2026-12-14T00:00:00.000Z')
  }, overrides);
}

function context(uid = UID) {
  return {
    uid,
    envId: ENV_ID,
    identity: { subject: 'openid-test' },
    user: {}
  };
}

function makeUpdater({ db, storage, now = FIXED_NOW }) {
  return createProfileUpdater({
    db,
    now: () => new Date(now.getTime()),
    logger,
    deleteFile: storage && storage.deleteFile.bind(storage)
  });
}

function testSharedRules() {
  assert.strictEqual(normalizeNickname('  小明  '), '小明');
  assert.strictEqual(normalizeNickname('e\u0301'), '\u00e9');
  assert.strictEqual(normalizeNickname(123), null);

  assert.deepStrictEqual(validateNickname('  小明  '), { ok: true, value: '小明' });
  assert.deepStrictEqual(validateNickname('😀'), { ok: true, value: '😀' });
  assert.strictEqual(validateNickname('a'.repeat(20)).ok, true);
  assert.strictEqual(validateNickname('a'.repeat(21)).code, 'NICKNAME_INVALID');
  for (const invalid of ['', '   ', 'a\nb', 'a\u0000b', 'a\u2028b', null]) {
    assert.strictEqual(validateNickname(invalid).ok, false);
  }

  assert.strictEqual(needsProfileCompletion(DEFAULT_NICKNAME, null), false);
  assert.strictEqual(needsProfileCompletion('小明', null), true);
  assert.strictEqual(needsProfileCompletion(DEFAULT_NICKNAME, avatarFileId()), true);
  assert.strictEqual(needsProfileCompletion(null, null), false);
}

function testPathRules() {
  assert.match(UPLOAD_ID, AVATAR_UPLOAD_ID_PATTERN);
  const valid = avatarFileId();
  assert.deepStrictEqual(parseAvatarFileId(valid, UID, ENV_ID), {
    fileID: valid,
    uploadId: UPLOAD_ID,
    extension: 'png'
  });
  assert.deepStrictEqual(
    parseAvatarFileId(`cloud://${ENV_ID}/avatars/${UID}/${UPLOAD_ID}.jpg`, UID, ENV_ID),
    {
      fileID: `cloud://${ENV_ID}/avatars/${UID}/${UPLOAD_ID}.jpg`,
      uploadId: UPLOAD_ID,
      extension: 'jpg'
    }
  );

  const bad = [
    `https://example.com/avatars/${UID}/${UPLOAD_ID}.png`,
    avatarFileId(UPLOAD_ID, 'png', OTHER_UID),
    avatarFileId(UPLOAD_ID, 'png', UID, 'other-env'),
    `cloud://${ENV_ID}-evil/avatars/${UID}/${UPLOAD_ID}.png`,
    `cloud://${ENV_ID}.bucket/avatar-staging/${UID}/${UPLOAD_ID}`,
    `cloud://${ENV_ID}.bucket/avatars/${UID}/${UPLOAD_ID}.gif`,
    `cloud://${ENV_ID}.bucket/avatars/${UID}/../${UPLOAD_ID}.png`,
    `cloud://${ENV_ID}.bucket/avatars/${UID}/${'1'.repeat(31)}A.png`
  ];
  for (const fileID of bad) {
    assert.strictEqual(parseAvatarFileId(fileID, UID, ENV_ID), null, fileID);
  }
}

async function testNicknameAndCompletion() {
  const db = new FakeDb();
  db.setDocument('users', UID, userRecord());
  const storage = new FakeStorage();
  const updater = makeUpdater({ db, storage });

  const result = await updater.update(context(), { nickname: '  小明  ' });
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.user.nickname, '小明');
  assert.strictEqual(result.user.profile_completed_at.toISOString(), FIXED_NOW.toISOString());
  assert.strictEqual(result.user.updated_at.toISOString(), FIXED_NOW.toISOString());

  const repeat = await updater.update(context(), { nickname: '小明' });
  assert.strictEqual(repeat.success, true);
  assert.strictEqual(repeat.user.updated_at.toISOString(), FIXED_NOW.toISOString());

  const dbDefault = new FakeDb();
  dbDefault.setDocument('users', UID, userRecord());
  const defaultUpdater = makeUpdater({ db: dbDefault, storage: new FakeStorage() });
  const unchangedDefault = await defaultUpdater.update(context(), {
    nickname: DEFAULT_NICKNAME
  });
  assert.strictEqual(unchangedDefault.success, true);
  assert.strictEqual(unchangedDefault.user.profile_completed_at, null);
  assert.strictEqual(
    unchangedDefault.user.updated_at.toISOString(),
    '2026-12-14T00:00:00.000Z'
  );
  assert.strictEqual(dbDefault.runTransactionCalls, 0);

  db.setDocument('users', UID, userRecord({
    nickname: '旧名',
    profile_completed_at: new Date('2026-01-01T00:00:00.000Z')
  }));
  const backToDefault = await updater.update(context(), { nickname: DEFAULT_NICKNAME });
  assert.strictEqual(backToDefault.success, true);
  assert.strictEqual(
    backToDefault.user.profile_completed_at.toISOString(),
    '2026-01-01T00:00:00.000Z',
    '首次完成时间不因改回默认值清除'
  );
}

async function testInputAndAuthRejections() {
  const db = new FakeDb();
  db.setDocument('users', UID, userRecord());
  const updater = makeUpdater({ db, storage: new FakeStorage() });

  const invalid = await updater.update(context(), { nickname: 'a'.repeat(21) });
  assert.strictEqual(invalid.code, 'NICKNAME_INVALID');
  assert.strictEqual(invalid.retryable, false);

  const input = await updater.update(context(), {});
  assert.strictEqual(input.code, 'INVALID_PROFILE_INPUT');

  for (const fileID of [
    'https://example.com/avatar.png',
    avatarFileId(UPLOAD_ID, 'png', OTHER_UID),
    `cloud://other-env.bucket/avatars/${UID}/${UPLOAD_ID}.png`
  ]) {
    const rejected = await updater.update(context(), { avatarFileId: fileID });
    assert.strictEqual(rejected.code, 'AVATAR_UPLOAD_INVALID');
    assert.strictEqual(rejected.retryable, false);
  }
  assert.strictEqual(db.getDocument('users', UID).avatar_cloud_path, null);

  db.setDocument('users', UID, userRecord({ status: 'pending_deletion' }));
  assert.strictEqual(
    (await updater.update(context(), { nickname: '新昵称' })).code,
    'AUTH_ACCOUNT_PENDING_DELETION'
  );
  db.setDocument('users', UID, userRecord({ status: 'disabled' }));
  assert.strictEqual(
    (await updater.update(context(), { nickname: '新昵称' })).code,
    'AUTH_ACCOUNT_DISABLED'
  );
  db.setDocument('users', UID, userRecord({ status: 'unknown' }));
  assert.strictEqual(
    (await updater.update(context(), { nickname: '新昵称' })).code,
    'AUTH_ACCOUNT_UNAVAILABLE'
  );
}

async function testAvatarUpdateAndIdempotency() {
  const db = new FakeDb();
  db.setDocument('users', UID, userRecord());
  const storage = new FakeStorage();
  const firstFile = storage.put(`avatars/${UID}/${UPLOAD_ID}.png`);
  const updater = makeUpdater({ db, storage });

  const result = await updater.update(context(), { avatarFileId: firstFile });
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.user.avatar_cloud_path, firstFile);
  assert.strictEqual(result.user.profile_completed_at.toISOString(), FIXED_NOW.toISOString());
  assert.deepStrictEqual(storage.deleteCalls, []);
  assert.strictEqual(storage.files.has(firstFile), true);

  const retry = await updater.update(context(), { avatarFileId: firstFile });
  assert.strictEqual(retry.success, true);
  assert.strictEqual(retry.user.avatar_cloud_path, firstFile);
  assert.strictEqual(retry.user.updated_at.toISOString(), FIXED_NOW.toISOString());
  assert.deepStrictEqual(storage.deleteCalls, []);

  const secondFile = storage.put(`avatars/${UID}/${NEW_UPLOAD_ID}.png`);
  const replaced = await updater.update(context(), { avatarFileId: secondFile });
  assert.strictEqual(replaced.success, true);
  assert.strictEqual(replaced.user.avatar_cloud_path, secondFile);
  assert.deepStrictEqual(storage.deleteCalls, [firstFile]);
  assert.strictEqual(storage.files.has(firstFile), false);
  assert.strictEqual(storage.files.has(secondFile), true);

  const nicknameAndSameAvatar = await updater.update(context(), {
    nickname: '新昵称',
    avatarFileId: secondFile
  });
  assert.strictEqual(nicknameAndSameAvatar.success, true);
  assert.strictEqual(nicknameAndSameAvatar.user.nickname, '新昵称');
  assert.strictEqual(nicknameAndSameAvatar.user.avatar_cloud_path, secondFile);
  assert.deepStrictEqual(storage.deleteCalls, [firstFile]);

  const staleId = OLD_UPLOAD_ID;
  const staleAvatar = avatarFileId(staleId, 'jpg');
  const newerAvatar = avatarFileId(NEW_UPLOAD_ID, 'jpg');
  db.setDocument('users', UID, userRecord({ avatar_cloud_path: newerAvatar }));
  let outsideReads = 0;
  const originalCollection = db.collection.bind(db);
  db.collection = (name) => {
    const reference = originalCollection(name);
    if (name !== 'users') return reference;
    return Object.assign({}, reference, {
      doc: (id) => Object.assign({}, reference.doc(id), {
        get: async () => {
          outsideReads += 1;
          if (outsideReads === 1) {
            return {
              data: Object.assign({}, db.getDocument('users', id), {
                avatar_cloud_path: staleAvatar
              })
            };
          }
          return reference.doc(id).get();
        }
      })
    });
  };
  const staleRetry = await updater.update(context(), { avatarFileId: staleAvatar });
  assert.strictEqual(staleRetry.success, true);
  assert.strictEqual(
    staleRetry.user.avatar_cloud_path,
    newerAvatar,
    '已生效头像的重试不得回退事务中读到的新头像'
  );
  assert.strictEqual(db.getDocument('users', UID).avatar_cloud_path, newerAvatar);
}

async function testDatabaseFailureKeepsUploadedFileForRetry() {
  const oldFile = avatarFileId(OLD_UPLOAD_ID, 'jpg');
  const newFile = avatarFileId(UPLOAD_ID, 'png');
  const db = new FakeDb();
  db.setDocument('users', UID, userRecord({ avatar_cloud_path: oldFile }));
  db.failTransactions = 1;
  const storage = new FakeStorage();
  storage.put(`avatars/${UID}/${OLD_UPLOAD_ID}.jpg`);
  storage.put(`avatars/${UID}/${UPLOAD_ID}.png`);
  const updater = makeUpdater({ db, storage });

  const failed = await updater.update(context(), {
    nickname: '新昵称',
    avatarFileId: newFile
  });
  assert.strictEqual(failed.code, 'PROFILE_UPDATE_FAILED');
  assert.strictEqual(failed.retryable, true);
  assert.strictEqual(storage.files.has(newFile), true, '失败保留客户端已上传的新文件供重试');
  assert.strictEqual(storage.files.has(oldFile), true);
  assert.strictEqual(db.getDocument('users', UID).nickname, DEFAULT_NICKNAME);
  assert.strictEqual(db.getDocument('users', UID).avatar_cloud_path, oldFile);

  const retried = await updater.update(context(), {
    nickname: '新昵称',
    avatarFileId: newFile
  });
  assert.strictEqual(retried.success, true);
  assert.strictEqual(retried.user.avatar_cloud_path, newFile);
  assert.strictEqual(retried.user.nickname, '新昵称');
  assert.strictEqual(storage.files.has(oldFile), false);
  assert.strictEqual(storage.files.has(newFile), true);
}

async function testOldAvatarCleanupBoundaryAndFailure() {
  for (const failDelete of [false, true]) {
    const oldFile = avatarFileId(OLD_UPLOAD_ID, 'jpg');
    const newFile = avatarFileId(UPLOAD_ID, 'png');
    const db = new FakeDb();
    db.setDocument('users', UID, userRecord({ avatar_cloud_path: oldFile }));
    const storage = new FakeStorage();
    storage.put(`avatars/${UID}/${OLD_UPLOAD_ID}.jpg`);
    storage.put(`avatars/${UID}/${UPLOAD_ID}.png`);
    storage.failDelete = (fileID) => failDelete && fileID === oldFile;
    const updater = makeUpdater({ db, storage });
    const result = await updater.update(context(), { avatarFileId: newFile });
    assert.strictEqual(result.success, true);
    assert.strictEqual(db.getDocument('users', UID).avatar_cloud_path, newFile);
    assert.strictEqual(storage.files.has(oldFile), failDelete);
    assert.strictEqual(storage.files.has(newFile), true);
  }

  const foreignOld = avatarFileId(OLD_UPLOAD_ID, 'jpg', OTHER_UID);
  const newFile = avatarFileId(UPLOAD_ID, 'png');
  const db = new FakeDb();
  db.setDocument('users', UID, userRecord({ avatar_cloud_path: foreignOld }));
  const storage = new FakeStorage();
  storage.put(`avatars/${UID}/${UPLOAD_ID}.png`);
  const updater = makeUpdater({ db, storage });
  const result = await updater.update(context(), { avatarFileId: newFile });
  assert.strictEqual(result.success, true);
  assert.strictEqual(storage.deleteCalls.includes(foreignOld), false);
}

async function testRuntimeUpdateProfileAuthAndTrustedEvent() {
  const db = new FakeDb();
  db.setDocument('users', UID, userRecord());
  const { identityDocumentId } = require(path.join(ROOT, 'shared/cloud-auth'));
  const identityId = identityDocumentId({
    provider: 'wechat_mp',
    appId: 'wx-app',
    subject: 'openid-test'
  });
  db.setDocument('user_identities', identityId, {
    uid: UID,
    provider: 'wechat_mp',
    subject: 'openid-test',
    app_id: 'wx-app',
    status: 'active'
  });
  const storage = new FakeStorage();
  const account = createUserAccount({
    db,
    logger,
    now: () => FIXED_NOW,
    cloud: {
      getWXContext: () => ({
        APPID: 'wx-app',
        OPENID: 'openid-test',
        ENV: ENV_ID
      })
    },
    deleteFile: storage.deleteFile.bind(storage)
  });

  const nicknameResult = await account.main({
    action: 'updateProfile',
    uid: OTHER_UID,
    nickname: '  可信用户  '
  });
  assert.strictEqual(nicknameResult.success, true);
  assert.strictEqual(nicknameResult.user.uid, UID);
  assert.strictEqual(nicknameResult.user.nickname, '可信用户');
  assert.strictEqual(db.getDocument('users', OTHER_UID), null);

  const ownAvatar = storage.put(`avatars/${UID}/${UPLOAD_ID}.png`);
  const avatarResult = await account.main({
    action: 'updateProfile',
    uid: OTHER_UID,
    avatarFileId: ownAvatar
  });
  assert.strictEqual(avatarResult.success, true);
  assert.strictEqual(avatarResult.user.avatarCloudPath, ownAvatar);

  const otherAvatar = storage.put(`avatars/${OTHER_UID}/${NEW_UPLOAD_ID}.png`);
  const rejected = await account.main({
    action: 'updateProfile',
    avatarFileId: otherAvatar
  });
  assert.strictEqual(rejected.code, 'AVATAR_UPLOAD_INVALID');
  assert.strictEqual(db.getDocument('users', UID).avatar_cloud_path, ownAvatar);
}

async function testThemePreference() {
  const db = new FakeDb();
  db.setDocument('users', UID, userRecord());
  const updater = makeUpdater({ db, storage: new FakeStorage() });

  const changed = await updater.update(context(), { theme: 'warm' });
  assert.strictEqual(changed.success, true);
  assert.strictEqual(changed.user.theme, 'warm');
  assert.strictEqual(changed.user.profile_completed_at, null);
  assert.strictEqual(db.getDocument('users', UID).theme, undefined, '旧默认已按暖纸读取，同主题不补写');

  const calls = db.runTransactionCalls;
  const repeated = await updater.update(context(), { theme: 'warm' });
  assert.strictEqual(repeated.success, true);
  assert.strictEqual(repeated.user.theme, 'warm');
  assert.strictEqual(db.runTransactionCalls, calls, '同主题重放不重复写库');

  for (const theme of [null, '', 'dark', 'blue', {}]) {
    const invalid = await updater.update(context(), { theme });
    assert.strictEqual(invalid.success, false);
    assert.strictEqual(invalid.code, 'THEME_INVALID');
    assert.strictEqual(invalid.retryable, false);
  }
  assert.strictEqual(db.getDocument('users', UID).theme, undefined);

  const combined = await updater.update(context(), {
    nickname: '晨光用户',
    theme: 'morning'
  });
  assert.strictEqual(combined.success, true);
  assert.strictEqual(combined.user.theme, 'morning');
  assert.strictEqual(combined.user.nickname, '晨光用户');
  assert.strictEqual(combined.user.profile_completed_at.toISOString(), FIXED_NOW.toISOString());
  assert.strictEqual(db.getDocument('users', UID).theme_explicit, true);
}

async function testThemeRuntimeAndCrossDeviceRead() {
  const db = new FakeDb();
  const { identityDocumentId, toPublicUser } = require(path.join(ROOT, 'shared/cloud-auth'));
  db.setDocument('users', UID, userRecord());
  db.setDocument('user_identities', identityDocumentId({
    provider: 'wechat_mp',
    appId: 'wx-app', subject: 'openid-test'
  }), {
    uid: UID, provider: 'wechat_mp', subject: 'openid-test',
    app_id: 'wx-app', status: 'active'
  });
  const makeAccount = () => createUserAccount({
    db,
    logger,
    now: () => FIXED_NOW,
    cloud: { getWXContext: () => ({ APPID: 'wx-app', OPENID: 'openid-test' }) }
  });

  const legacy = await makeAccount().main({ action: 'ensureUser' });
  assert.strictEqual(legacy.user.theme, 'warm');
  assert.strictEqual('theme' in db.getDocument('users', UID), false, '读取旧用户不补写迁移');
  assert.strictEqual(toPublicUser({ _id: UID, theme: 'unknown' }).theme, 'warm');
  assert.strictEqual(toPublicUser({ _id: UID, theme: 'morning' }).theme, 'warm', '旧默认晨光没有显式标记，按新默认读取');
  assert.strictEqual(toPublicUser({ _id: UID, theme: 'morning', theme_explicit: true }).theme, 'morning');

  const updated = await makeAccount().main({ action: 'updateProfile', theme: 'morning' });
  assert.strictEqual(updated.success, true);
  assert.strictEqual(updated.user.theme, 'morning');
  assert.strictEqual(db.getDocument('users', UID).theme, 'morning');
  assert.strictEqual(db.getDocument('users', UID).theme_explicit, true);

  const anotherDevice = await makeAccount().main({ action: 'ensureUser' });
  assert.strictEqual(anotherDevice.user.theme, 'morning', '用户主动选择的晨光可跨设备同步');
}

async function testClientServerRoundTrip() {
  const db = new FakeDb();
  db.setDocument('users', UID, userRecord());
  const { identityDocumentId } = require(path.join(ROOT, 'shared/cloud-auth'));
  db.setDocument('user_identities', identityDocumentId({
    provider: 'wechat_mp',
    appId: 'wx-app',
    subject: 'openid-test'
  }), {
    uid: UID,
    provider: 'wechat_mp',
    subject: 'openid-test',
    app_id: 'wx-app',
    status: 'active'
  });
  const storage = new FakeStorage();
  const account = createUserAccount({
    db,
    logger,
    now: () => FIXED_NOW,
    cloud: {
      getWXContext: () => ({
        APPID: 'wx-app',
        OPENID: 'openid-test',
        ENV: ENV_ID
      })
    },
    deleteFile: storage.deleteFile.bind(storage)
  });
  const uploads = [];
  const editor = createProfileEditor({
    generateUploadId: () => UPLOAD_ID,
    uploadFile: async ({ cloudPath }) => {
      uploads.push(cloudPath);
      return { fileID: storage.put(cloudPath) };
    },
    callFunction: async ({ data }) => ({ result: await account.main(data) }),
    deleteFile: storage.deleteFile.bind(storage)
  });

  const result = await editor.save({
    currentUser: {
      uid: UID,
      nickname: DEFAULT_NICKNAME,
      avatarCloudPath: null,
      status: 'active'
    },
    nickname: '  小明  ',
    avatarTempPath: '/tmp/avatar.png',
    pendingUpload: null
  });
  assert.strictEqual(result.success, true);
  assert.deepStrictEqual(uploads, [`avatars/${UID}/${UPLOAD_ID}.png`]);
  assert.strictEqual(result.user.nickname, '小明');
  assert.strictEqual(result.user.avatarCloudPath, avatarFileId(UPLOAD_ID, 'png'));
  assert.strictEqual(
    db.getDocument('users', UID).avatar_cloud_path,
    avatarFileId(UPLOAD_ID, 'png')
  );
  assert.strictEqual(result.pendingUpload, null);
}

function testConfigNeedsNoOpenApiPermission() {
  const config = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'cloudfunctions/userAccount/config.json'), 'utf8')
  );
  assert.deepStrictEqual(config.permissions.openapi, []);
  assert.strictEqual(config.timeout, 20, '账号级联注销需要足够执行时间');
}

async function main() {
  testSharedRules();
  testPathRules();
  await testNicknameAndCompletion();
  await testInputAndAuthRejections();
  await testAvatarUpdateAndIdempotency();
  await testDatabaseFailureKeepsUploadedFileForRetry();
  await testOldAvatarCleanupBoundaryAndFailure();
  await testRuntimeUpdateProfileAuthAndTrustedEvent();
  await testThemePreference();
  await testThemeRuntimeAndCrossDeviceRead();
  await testClientServerRoundTrip();
  testConfigNeedsNoOpenApiPermission();
  console.log(
    'User profile checks passed: 昵称规则、头像归属、主题偏好、事务、幂等、清理、鉴权与零 OpenAPI 权限'
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
