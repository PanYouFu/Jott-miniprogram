/**
 * AI 解析成本保护 — 无头自测
 *
 * 覆盖输入/输出边界、鉴权、分钟/日/全站额度、缓存与并发、
 * 白名单、UTC+8、失败不重试以及日志隐私。
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { identityDocumentId } = require(path.join(ROOT, 'shared/cloud-auth'));
const policy = require(path.join(ROOT, 'cloudfunctions/parseUserInput/policy'));
const { PROMPT_VERSION } = require(path.join(ROOT, 'cloudfunctions/parseUserInput/prompt'));
const {
  FUNCTION_SAFE_BUDGET_MS,
  LOCK_WAIT_MS,
  UPSTREAM_TIMEOUT_MS,
  createParseRuntime
} = require(path.join(ROOT, 'cloudfunctions/parseUserInput/runtime'));

const APP_ID = 'wx-ai-test';
const OPENID_A = 'openid-ai-a';
const OPENID_B = 'openid-ai-b';
const UID_A = `u${'a'.repeat(31)}`;
const UID_B = `u${'b'.repeat(31)}`;
const API_KEY = 'sk-test-secret-key';
const FIXED_NOW = new Date('2026-12-17T02:00:00.000Z'); // 10:00 Asia/Shanghai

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
    if (this.db.failCollections.has(name)) throw new Error('storage unavailable');
    return {
      doc: (id) => ({
        get: async () => {
          const record = this.snapshot.get(name) && this.snapshot.get(name).get(id);
          if (!record) {
            const error = new Error(`document.get:fail document with _id ${id} does not exist`);
            error.errCode = -1;
            throw error;
          }
          return { data: clone(record.value) };
        },
        set: async ({ data }) => {
          this.writes.set(`${name}\0${id}`, {
            collection: name,
            id,
            document: Object.assign({ _id: id }, clone(data))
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
      const snap = this.snapshot.get(write.collection);
      const snapshotRecord = snap && snap.get(write.id);
      const currentVersion = currentRecord ? currentRecord.version : 0;
      const snapshotVersion = snapshotRecord ? snapshotRecord.version : 0;
      if (currentVersion !== snapshotVersion) throw transactionConflict();
    }

    for (const write of this.writes.values()) {
      let records = this.db.collections.get(write.collection);
      if (!records) {
        records = new Map();
        this.db.collections.set(write.collection, records);
      }
      const previous = records.get(write.id);
      records.set(write.id, {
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
    this.failCollections = new Set();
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
    if (name==='scenes') return {where:()=>({orderBy:()=>({skip:()=>({limit:()=>({get:async()=>({data:[]})})})})})};
    if (db.failCollections.has(name)) throw new Error('storage unavailable');
    return {
      doc: (id) => ({
        get: async () => {
          const records = db.collections.get(name);
          const record = records && records.get(id);
          if (!record) {
            const error = new Error(`document.get:fail document with _id ${id} does not exist`);
            error.errCode = -1;
            throw error;
          }
          return { data: clone(record.value) };
        },
        set: async ({ data }) => {
          db.setDocument(name, id, data);
          return { _id: id };
        },
        update: async ({ data }) => {
          const records = db.collections.get(name);
          const previous = records && records.get(id);
          if (!previous) {
            const error = new Error(`document.update:fail document with _id ${id} does not exist`);
            error.errCode = -1;
            throw error;
          }
          db.setDocument(name, id, Object.assign({}, previous.value, clone(data)));
          return { stats: { updated: 1 } };
        }
      })
    };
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

  getCollection(collection) {
    const records = this.collections.get(collection);
    return records ? [...records.values()].map((record) => clone(record.value)) : [];
  }
}

function seedUser(db, uid, openid, now = FIXED_NOW) {
  db.setDocument('users', uid, {
    nickname: 'Jott 用户',
    avatar_cloud_path: null,
    status: 'active',
    profile_completed_at: null,
    created_at: now,
    updated_at: now
  });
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
    status: 'active',
    created_at: now
  });
}

function makeLogger() {
  const logs = [];
  const errors = [];
  const warnings = [];
  return {
    logs,
    errors,
    warnings,
    logger: {
      info: (line) => {
        try {
          logs.push(JSON.parse(line));
        } catch (error) {
          logs.push({ raw: line });
        }
      },
      warn: (...args) => warnings.push(args),
      error: (...args) => errors.push(args)
    }
  };
}

function modelItems(count, patch = {}) {
  return Array.from({ length: count }, (_, index) => Object.assign({
    content: `事项${index + 1}`,
    time: null,
    timeDisplay: null,
    scene: null,
    icon_name: null,
    emoji: '📝'
  }, patch));
}

function deepseekOk(content, usage = {
  prompt_tokens: 100,
  completion_tokens: 20,
  total_tokens: 120
}) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{
        message: {
          content: typeof content === 'string' ? content : JSON.stringify(content)
        }
      }],
      usage
    })
  };
}

function makeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const parsedBody = options && options.body ? JSON.parse(options.body) : null;
    calls.push({ url, options, body: parsedBody });
    if (handler) return handler({ url, options, body: parsedBody, index: calls.length - 1 });
    return deepseekOk({ items: modelItems(1) });
  };
  return { calls, fetchImpl };
}

function createRuntime(db, options = {}) {
  const openid = options.openid === undefined ? OPENID_A : options.openid;
  const capture = options.capture || makeLogger();
  const clock = options.clock || { now: new Date(FIXED_NOW.getTime()) };
  const env = Object.assign({
    DEEPSEEK_API_KEY: options.apiKey === undefined ? API_KEY : options.apiKey
  }, options.env || {});
  const fetchState = options.fetchState || makeFetch(options.fetchHandler);
  const runtime = createParseRuntime({
    cloud: {
      getWXContext: () => (
        options.trustedContext === undefined
          ? { APPID: APP_ID, OPENID: openid }
          : options.trustedContext
      )
    },
    db,
    fetchImpl: fetchState.fetchImpl,
    env,
    logger: capture.logger,
    now: () => new Date(clock.now.getTime()),
    monotonic: options.monotonic || (() => clock.now.getTime()),
    requestId: (() => {
      let n = 0;
      return () => `req_${++n}`;
    })()
  });
  const invoke = runtime.main;
  runtime.main = async e=>{ const result=await invoke({action:"parse",...e}); return result.success ? {success:true,...result.data} : result; };
  return { runtime, capture, clock, fetchState };
}

async function main() {
  console.log('[check-ai-cost] policy');

  ok('空白规范化与 Unicode 计数', () => {
    assert.strictEqual(policy.normalizeInputText('  买牛奶\n\t买面包　  '), '买牛奶 买面包');
    assert.strictEqual(policy.countUnicodeChars('买牛奶😀'), 4);
    assert.strictEqual(policy.sliceUnicode('一二三四五', 3), '一二三');
    assert.strictEqual(policy.normalizeInputText(null), '');
  });

  ok('环境额度读取默认值并拒绝非法值', () => {
    const warnings = [];
    const defaults = policy.parseLimits({}, (key) => warnings.push(key));
    assert.deepStrictEqual(defaults, {
      userMinuteLimit: 5,
      userDailyLimit: 30,
      userDailyChars: 20000,
      globalDailyLimit: 1000,
      globalDailyChars: 300000
    });
    const parsed = policy.parseLimits({
      AI_USER_MINUTE_LIMIT: '7',
      AI_USER_DAILY_LIMIT: '0',
      AI_USER_DAILY_CHARS: 'abc',
      AI_GLOBAL_DAILY_LIMIT: '12',
      AI_GLOBAL_DAILY_CHARS: '-1'
    }, (key) => warnings.push(key));
    assert.strictEqual(parsed.userMinuteLimit, 7);
    assert.strictEqual(parsed.userDailyLimit, 30);
    assert.strictEqual(parsed.userDailyChars, 20000);
    assert.strictEqual(parsed.globalDailyLimit, 12);
    assert.strictEqual(parsed.globalDailyChars, 300000);
    assert.deepStrictEqual(warnings, [
      'AI_USER_DAILY_LIMIT',
      'AI_USER_DAILY_CHARS',
      'AI_GLOBAL_DAILY_CHARS'
    ]);
  });

  ok('UTC+8 日期与分钟键跨日正确', () => {
    const beforeMidnight = new Date('2026-12-16T15:59:00.000Z'); // 23:59 +08
    const afterMidnight = new Date('2026-12-16T16:01:00.000Z'); // 00:01 +08
    assert.strictEqual(policy.utc8DateKey(beforeMidnight), '2026-12-16');
    assert.strictEqual(policy.utc8MinuteKey(beforeMidnight), '2026-12-16T23:59');
    assert.strictEqual(policy.utc8DateKey(afterMidnight), '2026-12-17');
    assert.strictEqual(policy.utc8MinuteKey(afterMidnight), '2026-12-17T00:01');
  });

  ok('云函数超时预算：20 秒上限，上游 12 秒，安全预算 18 秒', () => {
    assert.strictEqual(UPSTREAM_TIMEOUT_MS, 12000);
    assert.strictEqual(FUNCTION_SAFE_BUDGET_MS, 18000);
    assert.strictEqual(LOCK_WAIT_MS, 400);
    assert.strictEqual(policy.LOCK_TTL_MS, 30000);
  });

  ok('模型输出条数、单项长度、时间和分类局部收敛', () => {
    const now = new Date('2026-12-17T02:00:00.000Z');
    const items = modelItems(17, {
      time: '2020-01-01T00:00:00+08:00',
      timeDisplay: '很久以前',
      scene: '工作',
      icon_name: 'not-real-icon',
      emoji: '😀😀😀😀😀😀😀😀😀😀'
    });
    items[0].content = '字'.repeat(121);
    items[1].scene = {proposalId:'p',name:'购物',icon:null};
    items[1].icon_name = 'package';
    items[1].time = '2026-12-17T03:00:00+08:00';
    items[1].timeDisplay = '今天11点';
    const result = policy.normalizeModelOutput({ items }, now);
    assert.strictEqual(result.items.length, 15);
    assert.strictEqual(result.truncated, true);
    assert.strictEqual(result.items[0].content, '字'.repeat(120));
    assert.strictEqual(result.items[0].truncated, true);
    assert.strictEqual(result.items[0].warning, 'invalid_time');
    assert.strictEqual(result.items[0].scene, null);
    assert.strictEqual(result.items[0].icon_name, null);
    assert.strictEqual(Array.from(result.items[0].emoji).length, 8);
    assert.strictEqual(result.items[1].scene.name, '购物');
    assert.strictEqual(result.items[1].icon_name, 'package');
    assert.strictEqual(result.items[1].time, '2026-12-17T03:00:00+08:00');
    assert.ok(result.warnings.includes('output_truncated'));
    assert.ok(result.warnings.includes('invalid_fields'));
    assert.ok(result.warnings.includes('invalid_time'));
  });

  ok('场景 id、空项和整体结构错误', () => {
    const now = new Date('2026-12-17T02:00:00.000Z');
    const result = policy.normalizeModelOutput([
      { content: '取快递', scene: 'goout', icon_name: 'package', emoji: '📦', time: null, timeDisplay: null },
      { content: '   ', scene: '坏场景', icon_name: 'bad', emoji: 'x', time: null, timeDisplay: null }
    ], now);
    assert.strictEqual(result.items.length, 1);
    assert.strictEqual(result.items[0].scene, null);
    assert.throws(() => policy.normalizeModelOutput({ nope: [] }, now), (error) => error.code === 'AI_RESPONSE_INVALID');
    assert.throws(() => policy.normalizeModelOutput({ items: [] }, now), (error) => error.code === 'AI_RESPONSE_INVALID');
  });

  ok('只有单条内容过长时标记 item_truncated，不误报条数裁剪', () => {
    const now = new Date('2026-12-17T02:00:00.000Z');
    const result = policy.normalizeModelOutput({
      items: [{
        content: '长'.repeat(121),
        time: null,
        timeDisplay: null,
        scene: null,
        icon_name: null,
        emoji: '📝'
      }]
    }, now);
    assert.strictEqual(result.truncated, true);
    assert.deepStrictEqual(result.warnings, ['item_truncated']);
    assert.strictEqual(result.items[0].truncated, true);
  });

  console.log('[check-ai-cost] runtime');

  await okAsync('鉴权失败不调用模型也不写用量', async () => {
    const db = new FakeDb();
    const session = createRuntime(db, { trustedContext: null, openid: null });
    const result = await session.runtime.main({ text: '买牛奶' });
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.code, 'AUTH_UNAUTHENTICATED');
    assert.strictEqual(session.fetchState.calls.length, 0);
    assert.strictEqual(db.getCollection('ai_usage_daily').length, 0);
    assert.strictEqual(session.capture.logs[0].status, 'auth_error');
  });

  await okAsync('空输入与超长输入不调用 LLM、不扣额度', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    const session = createRuntime(db);
    const empty = await session.runtime.main({ text: ' \n\t ' });
    assert.strictEqual(empty.code, 'INPUT_EMPTY');
    assert.strictEqual(empty.retryable, false);
    const long = await session.runtime.main({ text: '字'.repeat(1001) });
    assert.strictEqual(long.code, 'INPUT_TOO_LONG');
    assert.strictEqual(long.retryable, false);
    assert.strictEqual(session.fetchState.calls.length, 0);
    const atLimit = await session.runtime.main({ text: '字'.repeat(1000) });
    assert.strictEqual(atLimit.success, true);
    assert.strictEqual(session.fetchState.calls.length, 1);
    assert.strictEqual(
      db.getCollection('ai_usage_daily').find((doc) => doc.scope === 'user').daily_input_chars,
      1000
    );
  });

  await okAsync('成功调用固定上限/超时，返回原文且日志不含原文或密钥', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    const fetchState = makeFetch(() => deepseekOk({
      items: [{
        content: '取快递',
        time: null,
        timeDisplay: null,
        scene: '出门',
        icon_name: 'package',
        emoji: '📦'
      }]
    }));
    const session = createRuntime(db, { fetchState });
    const raw = '  明天取快递   ';
    const result = await session.runtime.main({ text: raw, source: 'voice' });
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.rawText, raw);
    assert.strictEqual(result.items[0].content, '取快递');
    assert.strictEqual(result.promptVersion, PROMPT_VERSION);
    assert.strictEqual(result.cacheHit, false);
    assert.strictEqual(fetchState.calls.length, 1);
    const request = fetchState.calls[0];
    assert.strictEqual(request.options.timeout, 12000);
    assert.strictEqual(request.body.max_tokens, 3000);
    assert.ok(request.url.endsWith('/chat/completions'));
    assert.deepStrictEqual(request.body.messages[1], { role: 'user', content: JSON.stringify({text:'明天取快递',scenes:[],sceneId:null}) });

    const usageDocs = db.getCollection('ai_usage_daily');
    assert.strictEqual(usageDocs.length, 2);
    const userDoc = usageDocs.find((doc) => doc.scope === 'user');
    const globalDoc = usageDocs.find((doc) => doc.scope === 'global');
    assert.strictEqual(userDoc.uid, UID_A);
    assert.strictEqual(userDoc.minute_requests, 1);
    assert.strictEqual(userDoc.daily_llm_requests, 1);
    assert.strictEqual(userDoc.daily_input_chars, 5);
    assert.strictEqual(globalDoc.daily_llm_requests, 1);
    assert.strictEqual(globalDoc.daily_input_chars, 5);

    const log = session.capture.logs[session.capture.logs.length - 1];
    assert.strictEqual(log.event, 'ai_parse');
    assert.strictEqual(log.status, 'success');
    assert.strictEqual(log.source, 'voice');
    assert.strictEqual(log.input_chars, 5);
    assert.strictEqual(log.token_usage.total_tokens, 120);
    assert.strictEqual(log.whitelist, false);
    assert.match(log.uid_hash, /^[0-9a-f]{16}$/);
    const serialized = JSON.stringify(session.capture.logs);
    assert.strictEqual(serialized.includes(raw), false);
    assert.strictEqual(serialized.includes('明天取快递'), false);
    assert.strictEqual(serialized.includes('取快递'), false);
    assert.strictEqual(serialized.includes(UID_A), false);
    assert.strictEqual(serialized.includes(API_KEY), false);
  });

  await okAsync('服务端缓存按用户隔离，命中计分钟但不重复扣日额度', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    seedUser(db, UID_B, OPENID_B);
    const fetchState = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const a = createRuntime(db, { fetchState });
    const b = createRuntime(db, { fetchState, openid: OPENID_B });
    const first = await a.runtime.main({ text: '  买牛奶  ' });
    const second = await a.runtime.main({ text: '买牛奶' });
    const other = await b.runtime.main({ text: '买牛奶' });
    assert.strictEqual(first.cacheHit, false);
    assert.strictEqual(second.cacheHit, true);
    assert.strictEqual(other.cacheHit, false);
    assert.strictEqual(fetchState.calls.length, 2);
    const userA = db.getCollection('ai_usage_daily').find((doc) => doc.scope === 'user' && doc.uid === UID_A);
    assert.strictEqual(userA.minute_requests, 2);
    assert.strictEqual(userA.daily_llm_requests, 1);
    assert.strictEqual(userA.daily_input_chars, 3);
    const cacheDocs = db.getCollection('ai_parse_cache');
    assert.strictEqual(cacheDocs.length, 2);
    assert.ok(cacheDocs.every((doc) => !Object.prototype.hasOwnProperty.call(doc, 'rawText')));
    assert.strictEqual(JSON.stringify(cacheDocs).includes('买牛奶'), false);
  });

  await okAsync('缓存五分钟后过期并重新调用 LLM', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    const clock = { now: new Date(FIXED_NOW.getTime()) };
    const fetchState = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const session = createRuntime(db, { fetchState, clock });
    await session.runtime.main({ text: '买牛奶' });
    clock.now = new Date(FIXED_NOW.getTime() + 5 * 60 * 1000 + 1);
    const expired = await session.runtime.main({ text: '买牛奶' });
    assert.strictEqual(expired.cacheHit, false);
    assert.strictEqual(fetchState.calls.length, 2);
  });

  await okAsync('用户分钟、每日次数与每日字符限制均阻断 LLM', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    const fetchState = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const minuteSession = createRuntime(db, {
      fetchState,
      env: { AI_USER_MINUTE_LIMIT: '2', AI_USER_DAILY_LIMIT: '20', AI_USER_DAILY_CHARS: '200' }
    });
    assert.strictEqual((await minuteSession.runtime.main({ text: '一' })).success, true);
    assert.strictEqual((await minuteSession.runtime.main({ text: '二' })).success, true);
    const minuteLimited = await minuteSession.runtime.main({ text: '三' });
    assert.strictEqual(minuteLimited.code, 'AI_RATE_LIMITED');
    assert.strictEqual(minuteLimited.retryable, true);
    assert.strictEqual(fetchState.calls.length, 2);

    const dbDaily = new FakeDb();
    seedUser(dbDaily, UID_A, OPENID_A);
    const dailyFetch = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const dailySession = createRuntime(dbDaily, {
      fetchState: dailyFetch,
      env: { AI_USER_MINUTE_LIMIT: '20', AI_USER_DAILY_LIMIT: '2', AI_USER_DAILY_CHARS: '200' }
    });
    assert.strictEqual((await dailySession.runtime.main({ text: '一' })).success, true);
    assert.strictEqual((await dailySession.runtime.main({ text: '二' })).success, true);
    const dailyLimited = await dailySession.runtime.main({ text: '三' });
    assert.strictEqual(dailyLimited.code, 'AI_DAILY_LIMIT');
    assert.strictEqual(dailyLimited.retryable, false);
    assert.strictEqual(dailyFetch.calls.length, 2);

    const dbChars = new FakeDb();
    seedUser(dbChars, UID_A, OPENID_A);
    const charFetch = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const charSession = createRuntime(dbChars, {
      fetchState: charFetch,
      env: { AI_USER_MINUTE_LIMIT: '20', AI_USER_DAILY_LIMIT: '20', AI_USER_DAILY_CHARS: '5' }
    });
    assert.strictEqual((await charSession.runtime.main({ text: '一二三四五' })).success, true);
    const charLimited = await charSession.runtime.main({ text: '六' });
    assert.strictEqual(charLimited.code, 'AI_DAILY_LIMIT');
    assert.strictEqual(charFetch.calls.length, 1);
  });

  await okAsync('全站日预算跨用户生效但不阻断白名单', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    seedUser(db, UID_B, OPENID_B);
    const fetchState = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const env = {
      AI_USER_MINUTE_LIMIT: '20',
      AI_USER_DAILY_LIMIT: '20',
      AI_USER_DAILY_CHARS: '500',
      AI_GLOBAL_DAILY_LIMIT: '2',
      AI_GLOBAL_DAILY_CHARS: '500'
    };
    const a = createRuntime(db, { fetchState, env });
    const b = createRuntime(db, { fetchState, env, openid: OPENID_B });
    assert.strictEqual((await a.runtime.main({ text: '甲' })).success, true);
    assert.strictEqual((await a.runtime.main({ text: '乙' })).success, true);
    const blocked = await b.runtime.main({ text: '丙' });
    assert.strictEqual(blocked.code, 'AI_GLOBAL_BUSY');
    assert.strictEqual(blocked.retryable, true);
    assert.strictEqual(fetchState.calls.length, 2);

    const dbGlobalChars = new FakeDb();
    seedUser(dbGlobalChars, UID_A, OPENID_A);
    seedUser(dbGlobalChars, UID_B, OPENID_B);
    const globalCharFetch = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const charEnv = {
      AI_USER_MINUTE_LIMIT: '20',
      AI_USER_DAILY_LIMIT: '20',
      AI_USER_DAILY_CHARS: '500',
      AI_GLOBAL_DAILY_LIMIT: '20',
      AI_GLOBAL_DAILY_CHARS: '3'
    };
    const charA = createRuntime(dbGlobalChars, { fetchState: globalCharFetch, env: charEnv });
    const charB = createRuntime(dbGlobalChars, {
      fetchState: globalCharFetch,
      env: charEnv,
      openid: OPENID_B
    });
    assert.strictEqual((await charA.runtime.main({ text: '甲乙' })).success, true);
    const globalCharsBlocked = await charB.runtime.main({ text: '丙丁' });
    assert.strictEqual(globalCharsBlocked.code, 'AI_GLOBAL_BUSY');
    assert.strictEqual(globalCharFetch.calls.length, 1);

    const dbWhite = new FakeDb();
    seedUser(dbWhite, UID_A, OPENID_A);
    dbWhite.setDocument('ai_quota_whitelist', UID_A, {
      reason: 'internal test',
      created_by: 'admin',
      created_at: FIXED_NOW,
      expires_at: new Date(FIXED_NOW.getTime() + 86400000),
      revoked_at: null
    });
    const whiteFetch = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const white = createRuntime(dbWhite, {
      fetchState: whiteFetch,
      env: {
        AI_USER_MINUTE_LIMIT: '1',
        AI_USER_DAILY_LIMIT: '1',
        AI_USER_DAILY_CHARS: '1',
        AI_GLOBAL_DAILY_LIMIT: '1',
        AI_GLOBAL_DAILY_CHARS: '1'
      }
    });
    const w1 = await white.runtime.main({ text: '白一' });
    const w2 = await white.runtime.main({ text: '白二' });
    assert.strictEqual(w1.success, true);
    assert.strictEqual(w2.success, true);
    assert.strictEqual(whiteFetch.calls.length, 2);
    assert.strictEqual(dbWhite.getCollection('ai_usage_daily').length, 0);
    assert.ok(white.capture.logs.every((log) => log.whitelist === true));

    dbWhite.setDocument('ai_usage_daily', `u_2026-12-17_${UID_A}`, {
      scope: 'user',
      date: '2026-12-17',
      uid: UID_A,
      minute_key: '2026-12-17T10:00',
      minute_requests: 1,
      daily_llm_requests: 0,
      daily_input_chars: 0,
      created_at: FIXED_NOW,
      updated_at: FIXED_NOW
    });
    dbWhite.setDocument('ai_quota_whitelist', UID_A, {
      reason: 'expired',
      created_by: 'admin',
      created_at: FIXED_NOW,
      expires_at: new Date(FIXED_NOW.getTime() + 86400000),
      revoked_at: FIXED_NOW
    });
    const revoked = await white.runtime.main({ text: '白三' });
    assert.strictEqual(revoked.code, 'AI_RATE_LIMITED');
    assert.strictEqual(whiteFetch.calls.length, 2);
  });

  await okAsync('UTC+8 跨日后每日计数自然重置', async () => {
    const db = new FakeDb();
    const clock = { now: new Date('2026-12-16T15:59:00.000Z') }; // 12-16 23:59 +08
    seedUser(db, UID_A, OPENID_A, clock.now);
    const fetchState = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const session = createRuntime(db, {
      fetchState,
      clock,
      env: {
        AI_USER_MINUTE_LIMIT: '20',
        AI_USER_DAILY_LIMIT: '1',
        AI_USER_DAILY_CHARS: '20',
        AI_GLOBAL_DAILY_LIMIT: '20',
        AI_GLOBAL_DAILY_CHARS: '20'
      }
    });
    const before = await session.runtime.main({ text: '甲' });
    assert.strictEqual(before.success, true);
    clock.now = new Date('2026-12-16T16:01:00.000Z'); // 12-17 00:01 +08
    const after = await session.runtime.main({ text: '乙' });
    assert.strictEqual(after.success, true);
    const userDocs = db.getCollection('ai_usage_daily').filter((doc) => doc.scope === 'user');
    assert.deepStrictEqual(userDocs.map((doc) => doc.date).sort(), ['2026-12-16', '2026-12-17']);
  });

  await okAsync('相同用户相同文本并发只调用一次 LLM', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let fetchCalls = 0;
    const fetchState = makeFetch(async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) await gate;
      return deepseekOk({ items: modelItems(1) });
    });
    const session = createRuntime(db, {
      fetchState,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 2)))
    });
    const first = session.runtime.main({ text: '并发买牛奶' });
    while (fetchCalls === 0) await Promise.resolve();
    const second = session.runtime.main({ text: '并发买牛奶' });
    await new Promise((resolve) => setTimeout(resolve, 6));
    release();
    const results = await Promise.all([first, second]);
    assert.strictEqual(results[0].success, true);
    assert.strictEqual(results[1].success, true);
    assert.strictEqual(fetchCalls, 1);
    assert.deepStrictEqual(results.map((item) => item.cacheHit).sort(), [false, true]);
  });

  await okAsync('并发不同文本仍受分钟额度原子约束', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    const fetchState = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const session = createRuntime(db, {
      fetchState,
      env: {
        AI_USER_MINUTE_LIMIT: '1',
        AI_USER_DAILY_LIMIT: '20',
        AI_USER_DAILY_CHARS: '200'
      }
    });
    const results = await Promise.all([
      session.runtime.main({ text: '并发甲' }),
      session.runtime.main({ text: '并发乙' })
    ]);
    assert.strictEqual(results.filter((item) => item.success).length, 1);
    assert.strictEqual(results.filter((item) => item.code === 'AI_RATE_LIMITED').length, 1);
    assert.strictEqual(fetchState.calls.length, 1);
  });

  await okAsync('上游超时/失败不自动重试且仍消耗已发起额度', async () => {
    const dbTimeout = new FakeDb();
    seedUser(dbTimeout, UID_A, OPENID_A);
    const timeoutFetch = makeFetch(async () => {
      const error = new Error('timeout');
      error.type = 'request-timeout';
      throw error;
    });
    const timeout = createRuntime(dbTimeout, { fetchState: timeoutFetch });
    const timedOut = await timeout.runtime.main({ text: '会超时' });
    assert.strictEqual(timedOut.code, 'AI_UPSTREAM_TIMEOUT');
    assert.strictEqual(timedOut.retryable, true);
    assert.strictEqual(timeoutFetch.calls.length, 1);
    const doc = dbTimeout.getCollection('ai_usage_daily').find((item) => item.scope === 'user');
    assert.strictEqual(doc.daily_llm_requests, 1);
    assert.strictEqual(doc.daily_input_chars, 3);
    const timeoutCache = dbTimeout.getCollection('ai_parse_cache');
    assert.strictEqual(timeoutCache.length, 1);
    assert.strictEqual(timeoutCache[0].status, 'released');

    const dbError = new FakeDb();
    seedUser(dbError, UID_A, OPENID_A);
    const errorFetch = makeFetch(async () => ({
      ok: false,
      status: 503,
      text: async () => 'upstream says secret text'
    }));
    const upstream = createRuntime(dbError, { fetchState: errorFetch });
    const failed = await upstream.runtime.main({ text: '会失败' });
    assert.strictEqual(failed.code, 'AI_UPSTREAM_ERROR');
    assert.strictEqual(errorFetch.calls.length, 1);
    assert.strictEqual(JSON.stringify(upstream.capture.logs).includes('secret text'), false);
  });

  await okAsync('剩余安全预算不足时不发起上游也不扣日额度', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    const fetchState = makeFetch(() => deepseekOk({ items: modelItems(1) }));
    const ticks = [0, 17800, 17800];
    const session = createRuntime(db, {
      fetchState,
      monotonic: () => (ticks.length > 1 ? ticks.shift() : ticks[0])
    });
    const result = await session.runtime.main({ text: '时间不够' });
    assert.strictEqual(result.code, 'AI_UPSTREAM_TIMEOUT');
    assert.strictEqual(result.retryable, true);
    assert.strictEqual(fetchState.calls.length, 0);
    const userDoc = db.getCollection('ai_usage_daily').find((doc) => doc.scope === 'user');
    assert.strictEqual(userDoc.minute_requests, 1);
    assert.strictEqual(userDoc.daily_llm_requests, 0);
    assert.strictEqual(
      db.getCollection('ai_usage_daily').filter((doc) => doc.scope === 'global').length,
      0
    );
  });

  await okAsync('模型非法 JSON 与缺少数组被判为结构错误', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    const badJson = createRuntime(db, {
      fetchState: makeFetch(() => deepseekOk('not-json'))
    });
    assert.strictEqual((await badJson.runtime.main({ text: '坏 JSON' })).code, 'AI_RESPONSE_INVALID');
    const noItems = createRuntime(db, {
      openid: OPENID_A,
      fetchState: makeFetch(() => deepseekOk({ ok: true }))
    });
    assert.strictEqual((await noItems.runtime.main({ text: '没有数组' })).code, 'AI_RESPONSE_INVALID');
  });

  await okAsync('缺少 API Key 与存储失败均 fail closed', async () => {
    const db = new FakeDb();
    seedUser(db, UID_A, OPENID_A);
    const noKey = createRuntime(db, { apiKey: '' });
    const missing = await noKey.runtime.main({ text: '买牛奶' });
    assert.strictEqual(missing.code, 'AI_NOT_CONFIGURED');
    assert.strictEqual(noKey.fetchState.calls.length, 0);

    const dbBroken = new FakeDb();
    seedUser(dbBroken, UID_A, OPENID_A);
    dbBroken.failCollections.add('ai_parse_cache');
    const broken = createRuntime(dbBroken);
    const failed = await broken.runtime.main({ text: '买牛奶' });
    assert.strictEqual(failed.code, 'AI_UNAVAILABLE');
    assert.strictEqual(failed.retryable, true);
    assert.strictEqual(broken.fetchState.calls.length, 0);
  });

  console.log(`[check-ai-cost] ${passed} passed`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
