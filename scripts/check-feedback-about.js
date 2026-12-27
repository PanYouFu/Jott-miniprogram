/**
 * settings-feedback-about — 前后端契约与页面接线自测
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sharedRules = require(path.join(ROOT, 'shared/user-feedback/rules'));
const appInfo = require(path.join(ROOT, 'miniprogram/utils/app-info'));
const feedbackClient = require(path.join(ROOT, 'miniprogram/utils/feedback'));
const { createUserAccount } = require(path.join(ROOT, 'cloudfunctions/userAccount/runtime'));
const { identityDocumentId } = require(path.join(ROOT, 'shared/cloud-auth'));

const APP_ID = 'wx-feedback-test';
const OPENID_A = 'openid-feedback-a';
const OPENID_B = 'openid-feedback-b';
const UID_A = `u${'a'.repeat(31)}`;
const UID_B = `u${'b'.repeat(31)}`;
const FEEDBACK_ID_A = '0123456789abcdef0123456789abcdef';
const FEEDBACK_ID_B = 'fedcba9876543210fedcba9876543210';
const FIXED_NOW = new Date('2026-12-17T04:00:00.000Z');
const SECRET_FEEDBACK = '这里是一段真实反馈，不应进入日志';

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
          if (this.db.failFeedbackWrites && name === 'user_feedback') {
            throw new Error('feedback storage failed');
          }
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
      const snap = this.snapshot.get(write.collection);
      const snapshotRecord = snap && snap.get(write.id);
      if ((currentRecord ? currentRecord.version : 0) !== (snapshotRecord ? snapshotRecord.version : 0)) {
        throw conflict();
      }
    }
    for (const write of this.writes.values()) {
      let records = this.db.collections.get(write.collection);
      if (!records) {
        records = new Map();
        this.db.collections.set(write.collection, records);
      }
      const previous = records.get(write.id);
      const value = write.mode === 'set'
        ? Object.assign({ _id: write.id }, clone(write.data))
        : Object.assign({}, previous ? clone(previous.value) : {}, clone(write.data), { _id: write.id });
      records.set(write.id, {
        value,
        version: previous ? previous.version + 1 : 1
      });
    }
  }
}

class FakeDb {
  constructor() {
    this.collections = new Map();
    this.failFeedbackWrites = false;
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

  async runTransaction(callback, retries = 5) {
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
    return records ? [...records.values()].map((record) => clone(record.value)) : [];
  }

  collection(name) {
    return {
      doc: id => ({
        get: async () => {
          const value = this.getDocument(name, id);
          if (!value) throw new Error(`document.get:fail document with _id ${id} does not exist`);
          return { data: value };
        }
      })
    };
  }
}

function seedIdentity(db, uid, openid) {
  db.setDocument('users', uid, {
    nickname: 'Jott 用户',
    avatar_cloud_path: null,
    status: 'active',
    profile_completed_at: null,
    created_at: FIXED_NOW,
    updated_at: FIXED_NOW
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
    created_at: FIXED_NOW
  });
}

function makeAccount(db, openid, capture) {
  const logs = capture || { info: () => {}, warn: () => {}, error: () => {} };
  return createUserAccount({
    db,
    now: () => new Date(FIXED_NOW.getTime()),
    logger: logs,
    cloud: {
      getWXContext: () => ({ APPID: APP_ID, OPENID: openid })
    }
  });
}

async function main() {
  console.log('[check-feedback-about] shared rules');

  ok('反馈规范化、换行、NFC 与 1/150/151 边界', () => {
    assert.strictEqual(sharedRules.MAX_FEEDBACK_LENGTH, 150);
    const normalized = sharedRules.validateFeedback('  第一行\r\n第二行\t  ');
    assert.strictEqual(normalized.ok, true);
    assert.strictEqual(normalized.value, '第一行\n第二行');
    assert.strictEqual(sharedRules.validateFeedback('   ').code, 'FEEDBACK_EMPTY');
    assert.strictEqual(sharedRules.validateFeedback('').code, 'FEEDBACK_EMPTY');
    assert.strictEqual(sharedRules.validateFeedback('字'.repeat(150)).ok, true);
    assert.strictEqual(sharedRules.validateFeedback('字'.repeat(151)).code, 'FEEDBACK_TOO_LONG');
    assert.strictEqual(sharedRules.validateFeedback('e\u0301').value, 'é');
    assert.strictEqual(sharedRules.validateFeedback('坏\u0000内容').code, 'FEEDBACK_INVALID');
    assert.strictEqual(sharedRules.countFeedbackChars('😀一'), 2);
    assert.strictEqual(sharedRules.limitFeedbackInput('😀😀😀', 2), '😀😀');
  });

  console.log('[check-feedback-about] client');

  ok('关于页版本解析与开发/体验/正式环境回退', () => {
    const release = appInfo.getAppInfo({
      getAccountInfoSync: () => ({
        miniProgram: { version: '1.2.3', envVersion: 'release' }
      })
    });
    assert.deepStrictEqual(release, {
      version: '1.2.3',
      versionLabel: 'v1.2.3',
      envVersion: 'release',
      envLabel: '正式版'
    });
    const trial = appInfo.getAppInfo({
      getAccountInfoSync: () => ({
        miniProgram: { version: '', envVersion: 'trial' }
      })
    });
    assert.strictEqual(trial.version, '1.0.0');
    assert.strictEqual(trial.versionLabel, 'v1.0.0');
    assert.strictEqual(trial.envLabel, '体验版');
    const broken = appInfo.getAppInfo({
      getAccountInfoSync: () => {
        throw new Error('unsupported');
      }
    });
    assert.strictEqual(broken.versionLabel, 'v1.0.0');
    assert.strictEqual(broken.envVersion, 'develop');
  });

  ok('反馈 ID 为 32 位十六进制，客户端校验与错误映射稳定', async () => {
    const randomValues = Array.from({ length: 32 }, (_, index) => (index % 16) / 16);
    const id = feedbackClient.createFeedbackId(() => randomValues.shift());
    assert.strictEqual(id, '0123456789abcdef0123456789abcdef');
    let calls = 0;
    const sender = feedbackClient.createFeedbackSender({
      callFunction: async () => {
        calls += 1;
        return { result: { success: true } };
      },
      generateId: () => FEEDBACK_ID_A
    });
    const empty = await sender.submit({ content: '   ', feedbackId: id });
    assert.strictEqual(empty.code, 'FEEDBACK_EMPTY');
    assert.strictEqual(calls, 0);
    const tooLong = await sender.submit({ content: '字'.repeat(151), feedbackId: id });
    assert.strictEqual(tooLong.code, 'FEEDBACK_TOO_LONG');
    assert.strictEqual(calls, 0);
  });

  await okAsync('客户端提交携带规范化内容、版本，失败不自动重试', async () => {
    const requests = [];
    let response = { result: { success: true } };
    const sender = feedbackClient.createFeedbackSender({
      callFunction: async (request) => {
        requests.push(request);
        if (response instanceof Error) throw response;
        return response;
      },
      generateId: () => FEEDBACK_ID_A
    });
    const info = {
      version: '1.0.0',
      envVersion: 'develop'
    };
    const success = await sender.submit({
      content: '  建议增加导出\r\n谢谢  ',
      feedbackId: '',
      appInfo: info
    });
    assert.deepStrictEqual(success, { success: true, feedbackId: FEEDBACK_ID_A });
    assert.strictEqual(requests.length, 1);
    assert.deepStrictEqual(requests[0], {
      name: 'userAccount',
      data: {
        action: 'submitFeedback',
        feedbackId: FEEDBACK_ID_A,
        content: '建议增加导出\n谢谢',
        appVersion: '1.0.0',
        envVersion: 'develop'
      }
    });

    response = { result: { success: false, code: 'FEEDBACK_SUBMIT_FAILED', error: '反馈提交失败，请稍后重试', retryable: true } };
    const failed = await sender.submit({
      content: '再试一次',
      feedbackId: FEEDBACK_ID_B,
      appInfo: info
    });
    assert.strictEqual(failed.code, 'FEEDBACK_SUBMIT_FAILED');
    assert.strictEqual(failed.retryable, true);
    assert.strictEqual(requests.length, 2);
    assert.strictEqual(requests[1].data.feedbackId, FEEDBACK_ID_B);

    response = new Error('network');
    const network = await sender.submit({
      content: '网络失败',
      feedbackId: FEEDBACK_ID_B,
      appInfo: info
    });
    assert.strictEqual(network.success, false);
    assert.strictEqual(network.code, 'FEEDBACK_SUBMIT_FAILED');
    assert.strictEqual(network.retryable, true);
    assert.strictEqual(requests.length, 3);
  });

  console.log('[check-feedback-about] backend');

  await okAsync('服务端鉴权后写入 user_feedback，伪造 uid 无效且正文不入日志', async () => {
    const db = new FakeDb();
    seedIdentity(db, UID_A, OPENID_A);
    const logLines = [];
    const capture = {
      info: (...args) => logLines.push(args),
      warn: (...args) => logLines.push(args),
      error: (...args) => logLines.push(args)
    };
    const account = makeAccount(db, OPENID_A, capture);
    const result = await account.main({
      action: 'submitFeedback',
      feedbackId: FEEDBACK_ID_A,
      uid: UID_B,
      content: `  ${SECRET_FEEDBACK}\r\n第二行  `,
      appVersion: 'v1.2.3-beta',
      envVersion: 'trial'
    });
    assert.strictEqual(result.success, true);
    const docs = db.getCollection('user_feedback');
    assert.strictEqual(docs.length, 1);
    assert.match(docs[0]._id, /^f[0-9a-f]{31}$/);
    assert.strictEqual(docs[0]._id.length, 32);
    assert.strictEqual(docs[0].uid, UID_A);
    assert.strictEqual(docs[0].content, `${SECRET_FEEDBACK}\n第二行`);
    assert.strictEqual(docs[0].app_version, 'v1.2.3-beta');
    assert.strictEqual(docs[0].env_version, 'trial');
    assert.strictEqual(docs[0].platform, 'wechat_mp');
    assert.strictEqual(docs[0].status, 'new');
    assert.deepStrictEqual(docs[0].created_at, FIXED_NOW);
    assert.deepStrictEqual(docs[0].updated_at, FIXED_NOW);
    assert.strictEqual(JSON.stringify(logLines).includes(SECRET_FEEDBACK), false);
  });

  await okAsync('相同 feedbackId 幂等且不覆盖，不同用户互相隔离', async () => {
    const db = new FakeDb();
    seedIdentity(db, UID_A, OPENID_A);
    seedIdentity(db, UID_B, OPENID_B);
    const accountA = makeAccount(db, OPENID_A);
    const accountB = makeAccount(db, OPENID_B);
    const first = await accountA.main({
      action: 'submitFeedback',
      feedbackId: FEEDBACK_ID_A,
      content: '第一次内容',
      appVersion: '1.0.0',
      envVersion: 'release'
    });
    const duplicate = await accountA.main({
      action: 'submitFeedback',
      feedbackId: FEEDBACK_ID_A,
      content: '第二次内容不应覆盖',
      appVersion: 'ignored'
    });
    const otherUser = await accountB.main({
      action: 'submitFeedback',
      feedbackId: FEEDBACK_ID_A,
      content: '另一个用户的反馈'
    });
    assert.strictEqual(first.success, true);
    assert.strictEqual(duplicate.success, true);
    assert.strictEqual(otherUser.success, true);
    const docs = db.getCollection('user_feedback');
    assert.strictEqual(docs.length, 2);
    const aDoc = docs.find((doc) => doc.uid === UID_A);
    assert.strictEqual(aDoc.content, '第一次内容');
    assert.strictEqual(aDoc.app_version, '1.0.0');
    assert.strictEqual(docs.find((doc) => doc.uid === UID_B).content, '另一个用户的反馈');
  });

  await okAsync('非法内容、非法 ID、未鉴权和数据库失败均正确收敛', async () => {
    const db = new FakeDb();
    seedIdentity(db, UID_A, OPENID_A);
    const account = makeAccount(db, OPENID_A);
    const empty = await account.main({
      action: 'submitFeedback',
      feedbackId: FEEDBACK_ID_A,
      content: ' \n\t '
    });
    assert.strictEqual(empty.code, 'FEEDBACK_EMPTY');
    const tooLong = await account.main({
      action: 'submitFeedback',
      feedbackId: FEEDBACK_ID_A,
      content: '字'.repeat(151)
    });
    assert.strictEqual(tooLong.code, 'FEEDBACK_TOO_LONG');
    const badId = await account.main({
      action: 'submitFeedback',
      feedbackId: 'not-hex',
      content: '有效内容'
    });
    assert.strictEqual(badId.code, 'FEEDBACK_INPUT_INVALID');
    const badControl = await account.main({
      action: 'submitFeedback',
      feedbackId: FEEDBACK_ID_A,
      content: '有\u001b控制字符'
    });
    assert.strictEqual(badControl.code, 'FEEDBACK_INVALID');
    assert.strictEqual(db.getCollection('user_feedback').length, 0);

    const unauth = createUserAccount({
      db,
      now: () => FIXED_NOW,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      cloud: { getWXContext: () => ({}) }
    });
    const authFailed = await unauth.main({
      action: 'submitFeedback',
      feedbackId: FEEDBACK_ID_A,
      content: '有效内容'
    });
    assert.strictEqual(authFailed.code, 'AUTH_UNAUTHENTICATED');

    db.failFeedbackWrites = true;
    const failed = await account.main({
      action: 'submitFeedback',
      feedbackId: FEEDBACK_ID_A,
      content: '数据库失败测试',
      appVersion: '<bad>',
      envVersion: 'other'
    });
    assert.strictEqual(failed.code, 'FEEDBACK_SUBMIT_FAILED');
    assert.strictEqual(failed.retryable, true);
  });

  console.log('[check-feedback-about] wiring');

  ok('设置入口、页面注册、规则和同步脚本均已接线', () => {
    const settingsWxml = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/settings/index.wxml'),
      'utf8'
    );
    const settingsJs = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/settings/index.js'),
      'utf8'
    );
    const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/app.json'), 'utf8'));
    const rule = JSON.parse(fs.readFileSync(
      path.join(ROOT, 'cloudbase/database/rules/user_feedback.json'),
      'utf8'
    ));
    assert.ok(settingsWxml.includes('关于 Jott'));
    assert.ok(!settingsWxml.includes('关于随记'));
    assert.ok(settingsWxml.includes('onOpenFeedback'));
    assert.ok(settingsWxml.includes('onOpenAbout'));
    assert.ok(settingsWxml.includes('appVersionLabel'));
    assert.ok(settingsJs.includes('/pages/feedback/index'));
    assert.ok(settingsJs.includes('/pages/about/index'));
    assert.ok(appJson.pages.includes('pages/feedback/index'));
    assert.ok(appJson.pages.includes('pages/about/index'));
    assert.deepStrictEqual(rule, { read: false, write: false });

    const aboutWxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/about/index.wxml'), 'utf8');
    const aboutJs = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/about/index.js'), 'utf8');
    const feedbackWxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/feedback/index.wxml'), 'utf8');
    const feedbackJs = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/feedback/index.js'), 'utf8');
    const privacyWxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/privacy/index.wxml'), 'utf8');
    const privacyJs = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/privacy/index.js'), 'utf8');
    const privacyCss = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/privacy/index.wxss'), 'utf8');
    assert.ok(aboutJs.includes('Jott 可以记待办、每天重复的日常，以及需要反复核对的清单'));
    assert.ok(aboutJs.includes('整理好的内容保存前都可以修改'));
    assert.ok(aboutJs.includes('不会自动补成具体钟点'));
    assert.ok(aboutJs.includes('完成后会留下本次记录，下次重新开始'));
    assert.ok(!aboutJs.includes('先记下，剩下的以后再说'));
    assert.ok(aboutWxml.includes('一个轻量的记录工具'));
    assert.ok(aboutWxml.includes('versionLabel'));
    assert.ok(aboutWxml.includes('/images/jott_logo.png'));
    assert.ok(!aboutWxml.includes('envLabel'));
    assert.ok(!aboutJs.includes('envLabel'));
    assert.ok(feedbackWxml.includes('maxlength="{{maxLength}}"'));
    assert.ok(feedbackWxml.includes('{{charCount}}/{{maxLength}}'));
    assert.ok(feedbackJs.includes('createFeedbackSender'));
    assert.ok(feedbackJs.includes('feedbackId'));
    assert.ok(appJson.pages.includes('pages/privacy/index'));
    assert.ok(settingsWxml.includes('onOpenPrivacy'));
    assert.ok(settingsJs.includes('/pages/privacy/index'));
    assert.ok(aboutWxml.includes('onOpenPrivacy'));
    assert.ok(aboutJs.includes('/pages/privacy/index'));
    assert.ok(privacyWxml.includes('隐私与数据说明'));
    assert.ok(privacyWxml.includes('DeepSeek'));
    assert.ok(privacyWxml.includes('第三方服务与手机日历'));
    assert.ok(privacyWxml.includes('每日回看'));
    assert.ok(privacyWxml.includes('不含账号标识与正文的全站匿名汇总计数'));
    assert.ok(privacyWxml.includes('申请注销账号并删除数据') === false);
    assert.ok(privacyWxml.includes('注销账号并删除个人数据'));
    assert.ok(privacyWxml.includes('注销账号并删除全部数据') === false);
    assert.ok(privacyJs.includes("action: 'deleteAccount'"));
    assert.ok(privacyJs.includes('无法恢复'));
    assert.ok(privacyJs.includes('仅保留不含账号标识和正文的匿名汇总计数'));
    assert.ok(privacyJs.includes('当前账号及个人数据已删除'));
    assert.ok(privacyCss.includes('display:flex; align-items:center; justify-content:center'), '隐私页操作按钮文字必须水平垂直居中');
    assert.equal(privacyWxml.includes('AI'), false, '用户可见说明避免 AI 字样');
    const capture = fs.readFileSync(path.join(ROOT, 'miniprogram/components/capture-sheet/index.js'), 'utf8');
    assert.ok(capture.includes('智能整理服务'));
    assert.equal(capture.includes('AI 整理') || capture.includes('AI 理解'), false);
    const feedbackRow = settingsWxml.slice(
      settingsWxml.indexOf('<text class="row-label">反馈建议</text>') - 260,
      settingsWxml.indexOf('<text class="row-label">反馈建议</text>')
    );
    const aboutRow = settingsWxml.slice(
      settingsWxml.indexOf('<text class="row-label">关于 Jott</text>') - 260,
      settingsWxml.indexOf('<text class="row-label">关于 Jott</text>')
    );
    assert.ok(feedbackRow.includes('onOpenFeedback'));
    assert.ok(aboutRow.includes('onOpenAbout'));
  });

  console.log(`[check-feedback-about] ${passed} passed`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
