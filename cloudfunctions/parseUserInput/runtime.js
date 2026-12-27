'use strict';

const crypto = require('crypto');
const { createAuthenticator } = require('./vendor/cloud-auth');
const { isDocumentNotFound } = require('./vendor/cloud-auth/auth');
const { buildSystemPrompt, PROMPT_VERSION } = require('./prompt');
const {businessInput,head,scan} = require('./vendor/interaction/operations');
const policy = require('./policy');

const ALLOWED_STATUSES = Object.freeze(['active', 'pending_deletion']);
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_MODEL = 'deepseek-v4-flash';
// 云函数超时 20 秒（config.json，平台上限 60 秒）；18 秒安全预算，上游最多 12 秒。
// 放宽超时不改变成本策略：每日次数/字符数与全站额度仍由 policy 控制，计费大头是 token。
const UPSTREAM_TIMEOUT_MS = 12000;
const MAX_TOKENS = 3000;
// 云函数硬上限 20000ms；内部留 2 秒给直写缓存、响应和平台回收。
const FUNCTION_SAFE_BUDGET_MS = 18000;
const MIN_UPSTREAM_BUDGET_MS = 250;
const LOCK_WAIT_MS = 400;
const LOCK_POLL_MS = 100;
const LOG_SAMPLE_BYTES = 8;

const ERROR_DEFS = Object.freeze({
  CONFLICT: { message:'场景已变化，请刷新',retryable:false },
  INVALID_ARGUMENT: { message:'请求参数无效',retryable:false },
  NOT_FOUND: { message:'场景不存在',retryable:false },
  INPUT_EMPTY: { message: '请输入内容', retryable: false },
  INPUT_TOO_LONG: { message: '内容太长，请精简到 1000 字以内', retryable: false },
  AI_RATE_LIMITED: { message: '操作有点频繁，请稍后再试', retryable: true },
  AI_DAILY_LIMIT: { message: '今天的整理次数已用完，明天再来', retryable: false },
  AI_GLOBAL_BUSY: { message: '整理服务暂时繁忙，请稍后再试', retryable: true },
  AI_IN_PROGRESS: { message: '内容正在整理，请稍候再试', retryable: true },
  AI_UPSTREAM_TIMEOUT: { message: '整理超时，请重试', retryable: true },
  AI_UPSTREAM_ERROR: { message: '整理失败，请重试', retryable: true },
  AI_RESPONSE_INVALID: { message: '暂时没整理出来，请重试', retryable: true },
  AI_NOT_CONFIGURED: { message: '整理服务暂不可用，请稍后再试', retryable: true },
  AI_UNAVAILABLE: { message: '整理服务暂不可用，请稍后再试', retryable: true }
});

function asDate(value) {
  if (value instanceof Date) return value;
  return new Date(value);
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

async function readOptional(reference) {
  try {
    const result = await reference.get();
    return result && result.data ? result.data : null;
  } catch (error) {
    if (isDocumentNotFound(error)) return null;
    throw error;
  }
}

function stripId(document) {
  const next = Object.assign({}, document || {});
  delete next._id;
  return next;
}

function failure(code) {
  const definition = ERROR_DEFS[code] || ERROR_DEFS.AI_UNAVAILABLE;
  return {
    success:false, code:ERROR_DEFS[code] ? code : 'AI_UNAVAILABLE',
    error:definition.message, retryable:definition.retryable
  };
}

function isTimeoutError(error) {
  const marker = [
    error && error.type,
    error && error.name,
    error && error.code,
    error && error.message
  ].filter(Boolean).join(' ').toLowerCase();
  return marker.includes('timeout') || marker.includes('timedout') || marker.includes('etimedout');
}

function tokenUsageFrom(raw) {
  const usage = raw && typeof raw === 'object' ? raw : {};
  return {
    prompt_tokens: numberOrZero(usage.prompt_tokens),
    completion_tokens: numberOrZero(usage.completion_tokens),
    total_tokens: numberOrZero(usage.total_tokens)
  };
}

function userUsageId(date, uid) {
  return `u_${date}_${uid}`;
}

function globalUsageId(date) {
  return `g_${date}`;
}

function defaultUserUsage(date, uid, at) {
  return {
    scope: 'user',
    date,
    uid,
    minute_key: '',
    minute_requests: 0,
    daily_llm_requests: 0,
    daily_input_chars: 0,
    created_at: at,
    updated_at: at
  };
}

function defaultGlobalUsage(date, at) {
  return {
    scope: 'global',
    date,
    daily_llm_requests: 0,
    daily_input_chars: 0,
    created_at: at,
    updated_at: at
  };
}

const inputFields = new Set(['action','text','source','sceneId']);
function createParseRuntime(options) {
  const config = options || {};
  const cloud = config.cloud;
  const db = config.db;
  const fetchImpl = config.fetchImpl || config.fetch;
  const logger = config.logger || console;
  const env = config.env || process.env;
  const now = typeof config.now === 'function' ? config.now : () => new Date();
  const monotonic = typeof config.monotonic === 'function' ? config.monotonic : () => Date.now();
  const sleep = typeof config.sleep === 'function'
    ? config.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const makeRequestId = typeof config.requestId === 'function'
    ? config.requestId
    : () => crypto.randomBytes(LOG_SAMPLE_BYTES).toString('hex');

  if (!cloud || typeof cloud.getWXContext !== 'function') {
    throw new TypeError('cloud.getWXContext is required');
  }
  if (!db || typeof db.runTransaction !== 'function') {
    throw new TypeError('database with runTransaction is required');
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetch implementation is required');
  }

  const limits = policy.parseLimits(env, (key) => {
    try {
      logger.warn(`[parseUserInput] invalid limit config ${key}, using default`);
    } catch (error) {
      // 日志失败不影响主流程
    }
  });
  const apiKey = String(env.DEEPSEEK_API_KEY || '').trim();
  const promptVersion = config.promptVersion || PROMPT_VERSION;
  const authenticator = createAuthenticator({ db, now, logger });

  function emitLog(record) {
    try {
      logger.info(JSON.stringify(Object.assign({ event: 'ai_parse' }, record)));
    } catch (error) {
      // 日志失败不影响响应
    }
  }

  async function isWhitelisted(uid, at) {
    const record = await readOptional(db.collection('ai_quota_whitelist').doc(uid));
    if (!record || record.revoked_at) return false;
    if (record.expires_at) {
      const expiresAt = asDate(record.expires_at);
      if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= at.getTime()) {
        return false;
      }
    }
    return true;
  }

  async function consumeMinute(uid, date, minuteKey, at) {
    return db.runTransaction(async (transaction) => {
      const id = userUsageId(date, uid);
      const reference = transaction.collection('ai_usage_daily').doc(id);
      const existing = await readOptional(reference);
      const sameMinute = existing && existing.minute_key === minuteKey;
      const count = sameMinute ? numberOrZero(existing.minute_requests) : 0;
      if (count >= limits.userMinuteLimit) return { allowed: false };

      const next = stripId(existing || defaultUserUsage(date, uid, at));
      next.scope = 'user';
      next.date = date;
      next.uid = uid;
      next.minute_key = minuteKey;
      next.minute_requests = count + 1;
      next.daily_llm_requests = numberOrZero(next.daily_llm_requests);
      next.daily_input_chars = numberOrZero(next.daily_input_chars);
      next.last_request_at = at;
      next.created_at = next.created_at || at;
      next.updated_at = at;
      await reference.set({ data: next });
      return { allowed: true };
    });
  }

  async function claimCache(cacheId, uid, requestId, at) {
    return db.runTransaction(async (transaction) => {
      const reference = transaction.collection('ai_parse_cache').doc(cacheId);
      const existing = await readOptional(reference);
      const expiresAt = existing && existing.expires_at ? asDate(existing.expires_at).getTime() : 0;
      const lockExpiresAt = existing && existing.lock_expires_at
        ? asDate(existing.lock_expires_at).getTime()
        : 0;

      if (
        existing
        && existing.status === 'ready'
        && expiresAt > at.getTime()
        && existing.uid === uid
        && existing.prompt_version === promptVersion
      ) {
        return { kind: 'hit', document: existing };
      }
      if (existing && existing.status === 'processing' && lockExpiresAt > at.getTime()) {
        return { kind: 'busy' };
      }
      if (
        existing
        && existing.status === 'ready'
        && expiresAt > at.getTime()
        && existing.uid !== uid
      ) {
        return { kind: 'busy' };
      }

      const data = {
        uid,
        prompt_version: promptVersion,
        status: 'processing',
        request_id: requestId,
        lock_expires_at: new Date(at.getTime() + policy.LOCK_TTL_MS),
        created_at: existing && existing.created_at ? existing.created_at : at,
        updated_at: at
      };
      await reference.set({ data });
      return { kind: 'owned' };
    });
  }

  async function waitForCacheOrClaim(cacheId, uid, requestId, at) {
    const attempts = Math.ceil(LOCK_WAIT_MS / LOCK_POLL_MS);
    let current = await claimCache(cacheId, uid, requestId, at);
    for (let attempt = 0; current.kind === 'busy' && attempt < attempts; attempt += 1) {
      await sleep(LOCK_POLL_MS);
      current = await claimCache(cacheId, uid, requestId, at);
    }
    return current;
  }

  async function reserveBudget(uid, date, inputChars, at) {
    return db.runTransaction(async (transaction) => {
      const userId = userUsageId(date, uid);
      const globalId = globalUsageId(date);
      const userReference = transaction.collection('ai_usage_daily').doc(userId);
      const globalReference = transaction.collection('ai_usage_daily').doc(globalId);
      const userExisting = await readOptional(userReference);
      const globalExisting = await readOptional(globalReference);
      const user = stripId(userExisting || defaultUserUsage(date, uid, at));
      const global = stripId(globalExisting || defaultGlobalUsage(date, at));

      const userRequests = numberOrZero(user.daily_llm_requests);
      const userChars = numberOrZero(user.daily_input_chars);
      if (userRequests + 1 > limits.userDailyLimit) {
        return { ok: false, code: 'AI_DAILY_LIMIT', reason: 'daily_requests' };
      }
      if (userChars + inputChars > limits.userDailyChars) {
        return { ok: false, code: 'AI_DAILY_LIMIT', reason: 'daily_chars' };
      }

      const globalRequests = numberOrZero(global.daily_llm_requests);
      const globalChars = numberOrZero(global.daily_input_chars);
      if (globalRequests + 1 > limits.globalDailyLimit) {
        return { ok: false, code: 'AI_GLOBAL_BUSY', reason: 'global_requests' };
      }
      if (globalChars + inputChars > limits.globalDailyChars) {
        return { ok: false, code: 'AI_GLOBAL_BUSY', reason: 'global_chars' };
      }

      user.daily_llm_requests = userRequests + 1;
      user.daily_input_chars = userChars + inputChars;
      user.updated_at = at;
      user.created_at = user.created_at || at;
      global.daily_llm_requests = globalRequests + 1;
      global.daily_input_chars = globalChars + inputChars;
      global.updated_at = at;
      global.created_at = global.created_at || at;

      await userReference.set({ data: user });
      await globalReference.set({ data: global });
      return { ok: true };
    });
  }

  async function releaseLock(cacheId, requestId, at) {
    try {
      // 锁 TTL 30 秒大于云函数 20 秒超时上限，不可能在本次执行期间被接管；
      // 直接单次更新，避免超时收尾再走事务而撞上平台硬杀。
      await db.collection('ai_parse_cache').doc(cacheId).update({
        data: {
          status: 'released',
          request_id: null,
          lock_expires_at: new Date(at.getTime() - 1),
          updated_at: at
        }
      });
    } catch (error) {
      try {
        logger.warn('[parseUserInput] cache lock release failed');
      } catch (logError) {
        // 忽略日志失败
      }
    }
  }

  async function storeReadyCache(cacheId, requestId, payload, at) {
    await db.collection('ai_parse_cache').doc(cacheId).update({
      data: {
        status: 'ready',
        request_id: null,
        lock_expires_at: new Date(at.getTime() - 1),
        items: payload.items,
        truncated: payload.truncated,
        warnings: payload.warnings,
        expires_at: new Date(at.getTime() + policy.CACHE_TTL_MS),
        updated_at: at
      }
    });
    return true;
  }

  async function main(event) {
    const input = event && typeof event === 'object' ? event : {};
    const rawInput = typeof input.text === 'string' ? input.text : '';
    const source = input.source === 'voice' ? 'voice' : 'text';
    const requestId = makeRequestId();
    const startedAt = monotonic();
    let uid = null;
    let whitelist = false;
    let inputChars = 0;

    function finish(response, details) {
      const info = details && typeof details === 'object' ? details : {};
      emitLog({
        request_id: requestId,
        uid_hash: uid ? policy.uidLogHash(uid) : null,
        source,
        cache_hit: Boolean(info.cacheHit),
        input_chars: inputChars,
        token_usage: info.tokenUsage || null,
        duration_ms: Math.max(0, monotonic() - startedAt),
        status: info.status || (response && response.success ? 'success' : 'error'),
        error_code: info.errorCode || (response && response.code) || null,
        limit_reason: info.limitReason || null,
        whitelist,
        truncated: Boolean(info.truncated)
      });
      if (!response.success) return response;
      const {success,items,...metadata} = response;
      return {success,data:{...metadata,items:items.map(({content,planned_at,planned_date,time_text,icon_name,emoji,scene,routine})=>({
        content,
        planned_at:planned_at ? new Date(planned_at).toISOString() : null,
        planned_date:planned_date || null,
        time_text:time_text || null,
        icon_name,emoji,scene,routine:routine===true
      }))}};
    }

    let trustedContext = null;
    try {
      trustedContext = cloud.getWXContext();
    } catch (error) {
      trustedContext = null;
    }
    const authResult = await authenticator.authenticate(trustedContext, ALLOWED_STATUSES);
    if (!authResult.ok) {
      const authCode = authResult.failure && authResult.failure.code
        ? authResult.failure.code
        : 'AUTH_UNAVAILABLE';
      return finish(authResult.failure, {
        status: 'auth_error',
        errorCode: authCode
      });
    }
    uid = authResult.context.uid;
    if (input.action!=='parse' || Object.keys(input).some(k=>!inputFields.has(k))
      || (input.source!==undefined && !['text','voice'].includes(input.source))) {
      return finish(failure('INVALID_ARGUMENT'));
    }

    const normalizedText = policy.normalizeInputText(rawInput);
    inputChars = policy.countUnicodeChars(normalizedText);
    if (!normalizedText) {
      return finish(failure('INPUT_EMPTY'), {
        status: 'validation_error',
        errorCode: 'INPUT_EMPTY'
      });
    }
    if (inputChars > policy.MAX_INPUT_CHARS) {
      return finish(failure('INPUT_TOO_LONG'), {
        status: 'validation_error',
        errorCode: 'INPUT_TOO_LONG'
      });
    }
    if (!apiKey) {
      return finish(failure('AI_NOT_CONFIGURED'), {
        status: 'error',
        errorCode: 'AI_NOT_CONFIGURED'
      });
    }

    const at = now();
    const date = policy.utc8DateKey(at);
    const minuteKey = policy.utc8MinuteKey(at);

    try {
      whitelist = await isWhitelisted(uid, at);
    } catch (error) {
      try {
        logger.error('[parseUserInput] whitelist lookup failed');
      } catch (logError) {}
      return finish(failure('AI_UNAVAILABLE'), {
        status: 'error',
        errorCode: 'AI_UNAVAILABLE'
      });
    }

    if (!whitelist) {
      let minute;
      try {
        minute = await consumeMinute(uid, date, minuteKey, at);
      } catch (error) {
        try {
          logger.error('[parseUserInput] usage transaction failed');
        } catch (logError) {}
        return finish(failure('AI_UNAVAILABLE'), {
          status: 'error',
          errorCode: 'AI_UNAVAILABLE'
        });
      }
      if (!minute.allowed) {
        return finish(failure('AI_RATE_LIMITED'), {
          status: 'limited',
          errorCode: 'AI_RATE_LIMITED',
          limitReason: 'minute'
        });
      }
    }

    const sceneId = input.sceneId ?? null;
    const {sceneRevision} = await head(db,uid);
    const scenes = (await scan(db,'scenes',{uid})).map(({_id,name})=>({id:_id,name}));
    const context = {sceneRevision,sceneId,scenes};
    const changed = async()=> (await head(db,uid)).sceneRevision !== sceneRevision;
    if (await changed()) return finish(failure('CONFLICT'));
    if (sceneId!==null && !scenes.some(s=>s.id===sceneId)) return finish(failure('NOT_FOUND'));
    const cacheId = policy.cacheDocumentId({
      uid,
      normalizedText,
      promptVersion,
      date,
      context, secret: apiKey
    });

    let cacheState;
    try {
      cacheState = await waitForCacheOrClaim(cacheId, uid, requestId, at);
    } catch (error) {
      try {
        logger.error('[parseUserInput] cache transaction failed');
      } catch (logError) {}
      return finish(failure('AI_UNAVAILABLE'), {
        status: 'error',
        errorCode: 'AI_UNAVAILABLE'
      });
    }

    if (cacheState.kind === 'busy') {
      return finish(failure('AI_IN_PROGRESS'), {
        status: 'limited',
        errorCode: 'AI_IN_PROGRESS'
      });
    }
    if (cacheState.kind === 'hit') {
      if (await changed()) return finish(failure('CONFLICT'));
      const cached = cacheState.document;
      return finish({
        success: true,
        items: Array.isArray(cached.items) ? cached.items : [],
        rawText: rawInput,
        truncated: Boolean(cached.truncated),
        warnings: Array.isArray(cached.warnings) ? cached.warnings : [],
        cacheHit: true,
        promptVersion
      }, {
        status: 'success',
        cacheHit: true,
        truncated: Boolean(cached.truncated)
      });
    }

    const remainingBeforeBudget = FUNCTION_SAFE_BUDGET_MS - Math.max(0, monotonic() - startedAt);
    if (remainingBeforeBudget < MIN_UPSTREAM_BUDGET_MS + 200) {
      await releaseLock(cacheId, requestId, at);
      return finish(failure('AI_UPSTREAM_TIMEOUT'), {
        status: 'error',
        errorCode: 'AI_UPSTREAM_TIMEOUT',
        limitReason: 'function_budget'
      });
    }

    if (!whitelist) {
      let budget;
      try {
        budget = await reserveBudget(uid, date, inputChars, at);
      } catch (error) {
        await releaseLock(cacheId, requestId, at);
        try {
          logger.error('[parseUserInput] budget transaction failed');
        } catch (logError) {}
        return finish(failure('AI_UNAVAILABLE'), {
          status: 'error',
          errorCode: 'AI_UNAVAILABLE'
        });
      }
      if (!budget.ok) {
        await releaseLock(cacheId, requestId, at);
        return finish(failure(budget.code), {
          status: 'limited',
          errorCode: budget.code,
          limitReason: budget.reason
        });
      }
    }

    const elapsedBeforeUpstream = Math.max(0, monotonic() - startedAt);
    const remainingMs = FUNCTION_SAFE_BUDGET_MS - elapsedBeforeUpstream;
    const upstreamTimeoutMs = Math.min(UPSTREAM_TIMEOUT_MS, remainingMs);
    if (upstreamTimeoutMs < MIN_UPSTREAM_BUDGET_MS) {
      await releaseLock(cacheId, requestId, at);
      return finish(failure('AI_UPSTREAM_TIMEOUT'), {
        status: 'error',
        errorCode: 'AI_UPSTREAM_TIMEOUT',
        limitReason: 'function_budget'
      });
    }

    let response;
    try {
      response = await fetchImpl(`${DEEPSEEK_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: DEEPSEEK_MODEL,
          messages: [
            { role: 'system', content: buildSystemPrompt() },
            { role: 'user', content: JSON.stringify({text:normalizedText,scenes,sceneId}) }
          ],
          temperature: 0.1,
          max_tokens: MAX_TOKENS,
          response_format: { type: 'json_object' }
        }),
        timeout: upstreamTimeoutMs
      });
    } catch (error) {
      await releaseLock(cacheId, requestId, at);
      const code = isTimeoutError(error) ? 'AI_UPSTREAM_TIMEOUT' : 'AI_UPSTREAM_ERROR';
      return finish(failure(code), {
        status: 'error',
        errorCode: code
      });
    }

    if (!response || !response.ok) {
      await releaseLock(cacheId, requestId, at);
      return finish(failure('AI_UPSTREAM_ERROR'), {
        status: 'error',
        errorCode: 'AI_UPSTREAM_ERROR'
      });
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      await releaseLock(cacheId, requestId, at);
      return finish(failure('AI_RESPONSE_INVALID'), {
        status: 'error',
        errorCode: 'AI_RESPONSE_INVALID'
      });
    }

    const usage = tokenUsageFrom(data && data.usage);
    const content = data
      && Array.isArray(data.choices)
      && data.choices[0]
      && data.choices[0].message
      ? data.choices[0].message.content
      : null;
    const completedAt = now();
    let normalized;
    try {
      normalized = policy.parseModelContent(content, completedAt, scenes);
    } catch (error) {
      await releaseLock(cacheId, requestId, completedAt);
      return finish(failure('AI_RESPONSE_INVALID'), {
        status: 'error',
        errorCode: 'AI_RESPONSE_INVALID',
        tokenUsage: usage
      });
    }

    try {
      const stored = await storeReadyCache(cacheId, requestId, normalized, completedAt);
      if (!stored) {
        try {
          logger.warn('[parseUserInput] cache owner changed before completion');
        } catch (logError) {}
      }
    } catch (error) {
      await releaseLock(cacheId, requestId, completedAt);
      // LLM 已成功，但缓存不可写时不向用户丢弃结果；仍返回结果并留日志。
      try {
        logger.warn('[parseUserInput] cache store failed');
      } catch (logError) {}
    }

    if (await changed()) return finish(failure('CONFLICT'));
    return finish({
      success: true,
      items: normalized.items,
      rawText: rawInput,
      truncated: normalized.truncated,
      warnings: normalized.warnings,
      cacheHit: false,
      promptVersion
    }, {
      status: 'success',
      tokenUsage: usage,
      truncated: normalized.truncated
    });
  }

  return { main: async event => {
    try { return await main(businessInput(event,inputFields)); }
    catch { return failure('AI_UNAVAILABLE'); }
  } };
}

module.exports = {
  ALLOWED_STATUSES,
  DEEPSEEK_BASE_URL,
  DEEPSEEK_MODEL,
  ERROR_DEFS,
  FUNCTION_SAFE_BUDGET_MS,
  LOCK_POLL_MS,
  LOCK_WAIT_MS,
  MAX_TOKENS,
  UPSTREAM_TIMEOUT_MS,
  createParseRuntime,
  failure
};
