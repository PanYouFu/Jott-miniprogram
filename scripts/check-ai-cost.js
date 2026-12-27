/**
 * AI 解析契约与成本保护 — 无头自测
 * 覆盖三模式结构、真实时间不补造、存清单建议闸门、鉴权、额度、缓存、超时与隐私日志。
 */
'use strict';
const assert = require('assert/strict');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { identityDocumentId } = require(path.join(ROOT, 'shared/cloud-auth'));
const policy = require(path.join(ROOT, 'cloudfunctions/parseUserInput/policy'));
const { PROMPT_VERSION, buildSystemPrompt } = require(path.join(ROOT, 'cloudfunctions/parseUserInput/prompt'));
const { createParseRuntime } = require(path.join(ROOT, 'cloudfunctions/parseUserInput/runtime'));

const APP_ID = 'wx-ai-test';
const OPENID_A = 'openid-ai-a';
const OPENID_B = 'openid-ai-b';
const UID_A = 'u' + 'a'.repeat(31);
const UID_B = 'u' + 'b'.repeat(31);
const API_KEY = 'sk-test-secret-key';
const NOW = new Date('2026-12-17T02:00:00.000Z'); // 10:00 UTC+8
let passed = 0;

function clone(value) { return structuredClone(value); }
function ok(name, fn) { fn(); passed += 1; console.log('  ✓ ' + name); }
async function okAsync(name, fn) { await fn(); passed += 1; console.log('  ✓ ' + name); }

class Tx {
  constructor(db) { this.db = db; this.writes = new Map(); }
  collection(name) {
    if (this.db.fail.has(name)) throw Error('storage unavailable');
    return { doc: (id) => ({
      get: async () => {
        const record = this.db.collections.get(name) && this.db.collections.get(name).get(id);
        if (!record) { const error = new Error('document.get:fail document with _id ' + id + ' does not exist'); error.errCode = -1; throw error; }
        return { data: clone(record.value) };
      },
      set: async ({ data }) => { this.writes.set(name + '\0' + id, { name, id, value: Object.assign({ _id: id }, clone(data)) }); return { _id: id }; }
    }) };
  }
  commit() {
    for (const write of this.writes.values()) {
      if (!this.db.collections.has(write.name)) this.db.collections.set(write.name, new Map());
      const previous = this.db.collections.get(write.name).get(write.id);
      this.db.collections.get(write.name).set(write.id, { value: write.value, version: previous ? previous.version + 1 : 1 });
    }
  }
}

class FakeDb {
  constructor() { this.collections = new Map(); this.fail = new Set(); }
  collection(name) {
    const db = this;
    if (db.fail.has(name)) throw Error('storage unavailable');
    return {
      doc: (id) => ({
        get: async () => {
          const record = db.collections.get(name) && db.collections.get(name).get(id);
          if (!record) { const error = new Error('document.get:fail document with _id ' + id + ' does not exist'); error.errCode = -1; throw error; }
          return { data: clone(record.value) };
        },
        set: async ({ data }) => { db.setDocument(name, id, data); return { _id: id }; },
        update: async ({ data }) => {
          const previous = db.collections.get(name) && db.collections.get(name).get(id);
          if (!previous) throw Error('missing');
          db.setDocument(name, id, Object.assign({}, previous.value, clone(data)));
          return { stats: { updated: 1 } };
        }
      })
    };
  }
  async runTransaction(callback) {
    const before = this.epoch || 0;
    const tx = new Tx(this); const result = await callback(tx);
    if (before !== (this.epoch || 0)) throw Object.assign(Error('transaction conflict'), { code: 'TRANSACTION_CONFLICT' });
    tx.commit(); if (tx.writes.size) this.epoch = before + 1; return result;
  }
  setDocument(name, id, value) {
    if (!this.collections.has(name)) this.collections.set(name, new Map());
    const previous = this.collections.get(name).get(id);
    this.collections.get(name).set(id, { value: clone(Object.assign({ _id: id }, value)), version: previous ? previous.version + 1 : 1 });
  }
  getCollection(name) { const rows = this.collections.get(name); return rows ? [...rows.values()].map((row) => clone(row.value)) : []; }
}

function seed(db, uid, openid, at = NOW) {
  db.setDocument('users', uid, { nickname: 'Jott 用户', status: 'active', created_at: at, updated_at: at });
  const id = identityDocumentId({ provider: 'wechat_mp', appId: APP_ID, subject: openid });
  db.setDocument('user_identities', id, { uid, provider: 'wechat_mp', subject: openid, app_id: APP_ID, status: 'active', created_at: at, updated_at: at });
}

function makeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body); calls.push({ url, options, body });
    if (handler) return handler({ url, options, body, index: calls.length - 1 });
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ items: [{ content: '取快递', time: { kind: 'none' }, icon_name: 'package', emoji: '📦', routine: false }], checklistSuggestion: null }) } }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } }) };
  };
  return { calls, fetchImpl };
}

function runtime(db, options = {}) {
  const openid = options.openid === undefined ? OPENID_A : options.openid;
  const logs = [];
  const logger = { info: (line) => { try { logs.push(JSON.parse(line)); } catch { logs.push({ raw: line }); } }, warn: () => {}, error: () => {} };
  const clock = options.clock || { now: new Date(NOW) };
  const fetchState = options.fetchState || makeFetch(options.fetchHandler);
  const instance = createParseRuntime({
    cloud: { getWXContext: () => (options.trustedContext === undefined ? { APPID: APP_ID, OPENID: openid, ENV: 'env-test' } : options.trustedContext) },
    db, fetchImpl: fetchState.fetchImpl, env: Object.assign({ DEEPSEEK_API_KEY: options.apiKey === undefined ? API_KEY : options.apiKey }, options.env || {}),
    logger, now: () => clock.now, monotonic: options.monotonic || (() => 0),
    sleep: options.sleep || (() => Promise.resolve()), requestId: options.requestId
  });
  return { main: instance.main, fetchState, logs, clock };
}

function main() {
  console.log('[check-ai-cost] policy');

  ok('空白规范化、Unicode 计数与环境额度', () => {
    assert.equal(policy.normalizeInputText('  你  好　 '), '你 好');
    assert.equal(policy.countUnicodeChars('a😀'), 2);
    assert.deepEqual(policy.parseLimits({}).userMinuteLimit, 5);
    assert.equal(policy.parseLimits({ AI_USER_DAILY_LIMIT: '7' }).userDailyLimit, 7);
    assert.equal(policy.utc8DateKey(new Date('2026-12-16T16:01:00Z')), '2026-12-17');
  });

  ok('普通解析：精确时刻、仅日期、模糊、无时间互斥且不补造', () => {
    const raw = { items: [
      { content: '明天15点开会', time: { kind: 'exact', iso: '2026-12-18T15:00:00+08:00' }, icon_name: 'clock', emoji: '⏰', routine: false },
      { content: '明天交电费', time: { kind: 'date', date: '2026-12-18' }, routine: false },
      { content: '周末露营带帐篷', time: { kind: 'vague', text: '周末' }, routine: false },
      { content: '买牛奶', time: { kind: 'none' }, routine: false }
    ], checklistSuggestion: { name: '露营准备', reason: 'packing' } };
    const result = policy.normalizeModelOutput(raw, NOW, 'now');
    assert.equal(result.items[0].planned_at, new Date('2026-12-18T07:00:00Z').toISOString());
    assert.equal(result.items[0].planned_date, null);
    assert.equal(result.items[1].planned_at, null);
    assert.equal(result.items[1].planned_date, '2026-12-18');
    assert.equal(result.items[2].time_text, '周末');
    assert.equal(result.items[2].planned_at, null);
    assert.equal(result.items[3].planned_at, null);
    assert.deepEqual(result.checklistSuggestion, { name: '露营准备', reason: 'packing' });
    assert.equal(JSON.stringify(result).includes('scene'), false);
  });

  ok('非法时间/缺失钟点降级 warning，不生成默认 09:00', () => {
    const result = policy.normalizeModelOutput({ items: [
      { content: 'A', time: { kind: 'exact', iso: '2026-12-18T09:00:00' }, routine: false },
      { content: 'B', time: { kind: 'date', date: '2026-12-18' }, routine: true },
      { content: 'C', time: { kind: 'vague', text: '今晚' }, routine: false }
    ] }, NOW, 'now');
    assert.equal(result.items[0].planned_at, null);
    assert.equal(result.items[0].planned_date, null);
    assert.equal(result.items[1].planned_at, null);
    assert.equal(result.items[1].planned_date, null);
    assert.equal(result.items[2].time_text, '今晚');
    assert.ok(result.warnings.includes('invalid_time'));
  });

  ok('存清单建议只作附属候选；结构/数量/日常/原因不合法时丢弃但主结果成功', () => {
    const raw = { items: [{ content: '帐篷', time: { kind: 'none' } }, { content: '充电宝', time: { kind: 'none' } }], checklistSuggestion: { name: '露营准备', reason: 'packing' } };
    assert.equal(policy.normalizeModelOutput(raw, NOW).checklistSuggestion.name, '露营准备');
    assert.equal(policy.normalizeModelOutput({ ...raw, checklistSuggestion: { name: '露营', reason: 'other' } }, NOW).checklistSuggestion, null);
    assert.equal(policy.normalizeModelOutput({ ...raw, checklistSuggestion: { name: '', reason: 'packing' } }, NOW).checklistSuggestion, null);
    assert.equal(policy.normalizeModelOutput({ ...raw, items: [raw.items[0]] }, NOW).checklistSuggestion, null);
    assert.equal(policy.normalizeModelOutput({ ...raw, items: [{ ...raw.items[0], routine: true }, raw.items[1]] }, NOW).checklistSuggestion, null);
  });

  ok('清单起草模式只返回名称和条目，不提取时间/日常/日历', () => {
    const result = policy.normalizeModelOutput({ checklist: { name: ' 体检材料 ', items: [{ content: '身份证' }, { content: '预约短信' }], planned_at: '2026-12-20T01:00:00Z' } }, NOW, 'checklistCreate');
    assert.deepEqual(result.checklist, { name: '体检材料', items: [{ content: '身份证' }, { content: '预约短信' }] });
    assert.equal(JSON.stringify(result).includes('planned_at'), false);
    assert.throws(() => policy.normalizeModelOutput({ checklist: { name: '', items: [{ content: 'x' }] } }, NOW, 'checklistCreate'), { code: 'AI_RESPONSE_INVALID' });
    assert.throws(() => policy.normalizeModelOutput({ checklist: { name: 'x', items: [] } }, NOW, 'checklistCreate'), { code: 'AI_RESPONSE_INVALID' });
  });

  ok('核对补充模式只返回候选，超长/超量按策略裁剪', () => {
    const result = policy.normalizeModelOutput({ items: [{ content: '折叠椅', planned_at: '2026-12-20T01:00:00Z' }, { content: '手电筒' }] }, NOW, 'checklistSupplement');
    assert.deepEqual(result.items, [{ content: '折叠椅' }, { content: '手电筒' }]);
    const sixteen = policy.normalizeModelOutput({ items: Array.from({ length: 16 }, (_, i) => ({ content: '项' + i })) }, NOW, 'checklistSupplement');
    assert.equal(sixteen.items.length, 15);
    assert.equal(sixteen.truncated, true);
    assert.ok(sixteen.warnings.includes('output_truncated'));
  });

  ok('三种模式使用不同系统提示且均不含 scenes 协议', () => {
    const now = buildSystemPrompt('now');
    const create = buildSystemPrompt('checklistCreate');
    const supplement = buildSystemPrompt('checklistSupplement');
    assert.notEqual(now, create);
    assert.notEqual(now, supplement);
    assert.ok(now.includes('checklistSuggestion'));
    assert.ok(now.includes('不得把模糊时间补成具体时间'));
    assert.ok(create.includes('不提取时间'));
    assert.ok(supplement.includes('只生成候选'));
  });

  console.log('[check-ai-cost] runtime');
  return runRuntime();
}

async function runRuntime() {
  await okAsync('鉴权失败不调用模型也不写用量', async () => {
    const db = new FakeDb(); const s = runtime(db, { trustedContext: null, openid: null });
    const r = await s.main({ action: 'parse', text: '买牛奶' });
    assert.equal(r.success, false); assert.match(r.code, /^AUTH_/); assert.equal(s.fetchState.calls.length, 0); assert.equal(db.getCollection('ai_usage_daily').length, 0);
  });

  await okAsync('空输入、超长、非法模式/sceneId 均不调用模型', async () => {
    const db = new FakeDb(); seed(db, UID_A, OPENID_A); const s = runtime(db);
    assert.equal((await s.main({ action: 'parse', text: '  ' })).code, 'INPUT_EMPTY');
    assert.equal((await s.main({ action: 'parse', text: '字'.repeat(1001) })).code, 'INPUT_TOO_LONG');
    assert.equal((await s.main({ action: 'parse', text: 'x', mode: 'scene' })).code, 'INVALID_ARGUMENT');
    assert.equal((await s.main({ action: 'parse', text: 'x', sceneId: 'old' })).code, 'INVALID_ARGUMENT');
    assert.equal(s.fetchState.calls.length, 0);
  });

  await okAsync('普通解析成功：只发送 text，新结构返回，日志不含正文/标识/密钥', async () => {
    const db = new FakeDb(); seed(db, UID_A, OPENID_A); const s = runtime(db);
    const raw = '  周末露营带帐篷和充电宝  ';
    const r = await s.main({ action: 'parse', text: raw, source: 'voice' });
    assert.equal(r.success, true); assert.equal(r.data.rawText, raw); assert.equal(r.data.promptVersion, PROMPT_VERSION);
    assert.equal(r.data.cacheHit, false); assert.equal(r.data.items[0].content, '取快递');
    assert.deepEqual(s.fetchState.calls[0].body.messages[1], { role: 'user', content: JSON.stringify({ text: raw.trim() }) });
    assert.equal(s.fetchState.calls[0].options.timeout, 12000);
    const doc = db.getCollection('ai_usage_daily').find((x) => x.scope === 'user'); assert.equal(doc.daily_input_chars, 11);
    const text = JSON.stringify(s.logs); assert.equal(text.includes(raw.trim()), false); assert.equal(text.includes(UID_A), false); assert.equal(text.includes(API_KEY), false);
    assert.equal(s.logs.at(-1).mode, 'now');
  });

  await okAsync('三种模式走各自提示，缓存按 mode 隔离', async () => {
    const db = new FakeDb(); seed(db, UID_A, OPENID_A);
    let response = { items: [{ content: '取快递', time: { kind: 'none' }, routine: false }], checklistSuggestion: null };
    const fetchState = makeFetch(({ body }) => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify(body.messages[0].content.includes('起草一份') ? { checklist: { name: '露营', items: [{ content: '帐篷' }] } } : body.messages[0].content.includes('新增的候选') ? { items: [{ content: '椅子' }] } : response) } }] })
    }));
    const s = runtime(db, { fetchState });
    const a = await s.main({ action: 'parse', text: '同样的话', mode: 'now' });
    const b = await s.main({ action: 'parse', text: '同样的话', mode: 'checklistCreate' });
    const c = await s.main({ action: 'parse', text: '同样的话', mode: 'checklistSupplement' });
    assert.equal(a.data.checklistSuggestion, null); assert.equal(b.data.checklist.name, '露营'); assert.deepEqual(c.data.items, [{ content: '椅子' }]);
    assert.equal(fetchState.calls.length, 3);
    const hit = await s.main({ action: 'parse', text: '同样的话', mode: 'checklistCreate' });
    assert.equal(hit.data.cacheHit, true); assert.equal(fetchState.calls.length, 3);
  });

  await okAsync('缓存按用户隔离且只存规范结果，不存原文', async () => {
    const db = new FakeDb(); seed(db, UID_A, OPENID_A); seed(db, UID_B, OPENID_B);
    const fetchState = makeFetch();
    const a = runtime(db, { fetchState }); const b = runtime(db, { fetchState, openid: OPENID_B });
    await a.main({ action: 'parse', text: ' 买牛奶 ' }); await a.main({ action: 'parse', text: '买牛奶' }); await b.main({ action: 'parse', text: '买牛奶' });
    assert.equal(fetchState.calls.length, 2);
    const cache = db.getCollection('ai_parse_cache'); assert.equal(cache.length, 2);
    assert.equal(JSON.stringify(cache).includes('买牛奶'), false);
    assert.ok(cache.every((doc) => doc.payload && doc.prompt_version === PROMPT_VERSION));
  });

  await okAsync('用户/全站额度阻断且白名单不扣额度', async () => {
    const db = new FakeDb(); seed(db, UID_A, OPENID_A); const fetchState = makeFetch();
    const s = runtime(db, { fetchState, env: { AI_USER_MINUTE_LIMIT: '1', AI_USER_DAILY_LIMIT: '20', AI_USER_DAILY_CHARS: '200' } });
    assert.equal((await s.main({ action: 'parse', text: '一' })).success, true);
    assert.equal((await s.main({ action: 'parse', text: '二' })).code, 'AI_RATE_LIMITED');
    assert.equal(fetchState.calls.length, 1);
    const dbWhite = new FakeDb(); seed(dbWhite, UID_A, OPENID_A);
    dbWhite.setDocument('ai_quota_whitelist', UID_A, { created_at: NOW, expires_at: new Date(+NOW + 86400000), revoked_at: null });
    const w = runtime(dbWhite, { fetchState: makeFetch(), env: { AI_USER_MINUTE_LIMIT: '1', AI_USER_DAILY_LIMIT: '1', AI_USER_DAILY_CHARS: '1', AI_GLOBAL_DAILY_LIMIT: '1', AI_GLOBAL_DAILY_CHARS: '1' } });
    assert.equal((await w.main({ action: 'parse', text: '白名单' })).success, true); assert.equal(dbWhite.getCollection('ai_usage_daily').length, 0);
  });

  await okAsync('上游超时/失败/非法 JSON 不自动重试，释放缓存锁', async () => {
    const make = async (handler, expected) => {
      const db = new FakeDb(); seed(db, UID_A, OPENID_A);
      const s = runtime(db, { fetchHandler: handler }); const r = await s.main({ action: 'parse', text: '测试' });
      assert.equal(r.code, expected); assert.equal(s.fetchState.calls.length, 1);
      assert.equal(db.getCollection('ai_parse_cache')[0].status, 'released');
    };
    await make(async () => { const e = Error('timeout'); e.type = 'request-timeout'; throw e; }, 'AI_UPSTREAM_TIMEOUT');
    await make(async () => ({ ok: false, status: 503 }), 'AI_UPSTREAM_ERROR');
    await make(async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'not-json' } }] }) }), 'AI_RESPONSE_INVALID');
  });

  await okAsync('缺少 API Key / 存储失败 fail closed', async () => {
    const db = new FakeDb(); seed(db, UID_A, OPENID_A);
    const noKey = runtime(db, { apiKey: '' }); assert.equal((await noKey.main({ action: 'parse', text: '买牛奶' })).code, 'AI_NOT_CONFIGURED');
    const broken = new FakeDb(); seed(broken, UID_A, OPENID_A); broken.fail.add('ai_parse_cache');
    const s = runtime(broken); const r = await s.main({ action: 'parse', text: '买牛奶' });
    assert.equal(r.code, 'AI_UNAVAILABLE'); assert.equal(s.fetchState.calls.length, 0);
  });

  console.log('[check-ai-cost] ' + passed + ' passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
