/**
 * Jott — F7 订阅提醒云函数
 *
 * 1A：getSettings / saveSettings / sendTest
 * 2 ：Timer 分支、全部未完成待办选择、AI 摘要、发送日志
 *
 * 部署：cloudfunctions/remind，需 openapi subscribeMessage.send 权限；
 * 定时触发器需在控制台上传 config.json 的 triggers（含 timeout: 60）。
 * 正式环境必须配置 MINIPROGRAM_STATE=formal，否则订阅消息只发给开发版用户。
 */
const settings = require('./settings');
const logic = require('./logic');
const { createAuthenticator } = require('./vendor/cloud-auth');
const { buildSummaryPrompt } = require('./prompt');

const DEFAULT_TEMPLATE_ID = 'LPRr2vYacRme6jsQCSItnSSX2D5plRX5zWygsmVNlO8';
const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4-flash';
const AI_REQUEST_TIMEOUT_MS = 3000;

function createReminder(options) {
  const config = options || {};
  const cloud = config.cloud;
  const db = config.db;
  const fetch = config.fetch;
  const logger = config.logger || console;
  const clock = typeof config.now === 'function' ? config.now : () => new Date();
  const templateId = config.templateId || DEFAULT_TEMPLATE_ID;
  const deepseekApiKey = config.deepseekApiKey !== undefined
    ? String(config.deepseekApiKey || '').trim()
    : String(process.env.DEEPSEEK_API_KEY || '').trim();
  const deepseekBaseUrl = config.deepseekBaseUrl || DEFAULT_DEEPSEEK_BASE_URL;
  const deepseekModel = config.deepseekModel || DEFAULT_DEEPSEEK_MODEL;
  // 正式环境必须配置 MINIPROGRAM_STATE=formal；开发/体验环境保持默认 developer。
  const miniprogramState = String(
    config.miniprogramState || process.env.MINIPROGRAM_STATE || 'developer'
  ).trim() || 'developer';
  const timerConcurrency = config.timerConcurrency || 10;
  // 单次 tick（60 秒超时）内可安全处理的上限；规模再大就拆调度器 + 执行器。
  const maxTimerUsers = config.maxTimerUsers || 200;
  let missingKeyLogged = false;

  if (!cloud || typeof cloud.getWXContext !== 'function') {
    throw new TypeError('cloud.getWXContext is required');
  }
  if (!db) throw new TypeError('database is required');

  const authenticator = createAuthenticator({ db, now: clock, logger });

  function getTrustedContext() {
    try {
      return cloud.getWXContext();
    } catch (error) {
      return null;
    }
  }

  async function main(event = {}) {
    const trustedContext = getTrustedContext();
    if (event.Type === 'Timer' || event.TriggerName === 'remindTick') {
      if (trustedContext && trustedContext.OPENID) {
        logger.warn('[remind] client timer trigger rejected');
        return { success: false, error: '无权触发定时任务' };
      }
      try {
        return await runTimer();
      } catch (err) {
        logger.error('[remind] timer failed');
        return { success: false, error: '定时提醒失败' };
      }
    }

    try {
      return await authenticator.withAuthenticatedUser({
        trustedContext,
        allowedStatuses: ['active', 'pending_deletion'],
        handler: ({ uid, identity }) => dispatch(event, uid, identity)
      });
    } catch (err) {
      logger.error('[remind] call failed');
      return { success: false, error: '云函数调用失败' };
    }
  }

  async function dispatch(event, uid, identity) {
    switch (event && event.action) {
      case 'getSettings':
        return getSettings(uid);
      case 'saveSettings':
        return settings.saveSettings(db, uid, event, clock());
      case 'sendTest':
        return sendTest(uid, identity);
      default:
        return { success: false, error: `未知的 action: ${(event && event.action) || '(空)'}` };
    }
  }

  async function getSettings(uid) {
    const data = await settings.loadSettings(db, uid);
    return { success: true, ...data };
  }

/**
 * 测试发送：验证模板字段与订阅配额。
 * 消耗 1 次一次性订阅额度；入口只在开发/体验版显示。
 */
async function sendTest(uid, identity) {
  const current = await settings.loadSettings(db, uid);
  if (!current.enabled) {
    return { success: false, error: '请先开启提醒' };
  }
  const recipient = identity && identity.subject;
  if (!recipient) {
    return { success: false, error: '未获取到用户身份' };
  }

  const res = await db.collection('tasks')
    .where({
      uid,
      status: 'pending',
      list_closed_at: null,
    })
    .orderBy('created_at', 'desc')
    .limit(20)
    .get();

  const tasks = (res && res.data) || [];
  const summary = buildTestSummary(tasks);
  const at = clock();
  const target = new Date(at.getTime() + 5 * 60 * 1000);
  const date4 = formatDate4(target);
  const dateStr = formatDateOnly(at);
  const timeStr = formatTime(at);

  let sendError = null;
  try {
    await cloud.openapi.subscribeMessage.send({
      touser: recipient,
      templateId: templateId,
      page: 'pages/all-tasks/index',
      miniprogramState: miniprogramState,
      lang: 'zh_CN',
      data: {
        thing2: { value: summary },
        date4: { value: date4 },
      },
    });
  } catch (err) {
    sendError = err;
    logger.error('[remind] test send failed', {
      code: err && err.errCode ? err.errCode : null
    });
  }

  await writeTestLog({
    uid,
    dateStr,
    timeStr,
    taskCount: tasks.length,
    summary,
    error: sendError,
    at
  });

  if (sendError) {
    return {
      success: false,
      error_code: sendError.errCode || null,
      error_msg: sendError.errMsg || sendError.message || '发送失败',
    };
  }

  return { success: true, summary, date4 };
}

function buildTestSummary(tasks) {
  const prefix = '提醒测试：';
  const items = tasks
    .slice(0, 2)
    .map((t) => clip(String(t.content || '').trim(), 6))
    .filter(Boolean);

  if (!items.length) {
    return prefix + '钥匙、手机、耳机';
  }

  return clip(prefix + items.join('、'), 20);
}

async function writeTestLog({ uid, dateStr, timeStr, taskCount, summary, error, at }) {
  try {
    await db.collection('reminder_logs').add({
      data: {
        _id: `test_${at.getTime()}_${uid}`,
        uid,
        date: dateStr,
        slot: 'test',
        slot_time: timeStr,
        status: error ? 'failed' : 'sent',
        task_count: taskCount,
        summary,
        ai_failed: false,
        error_code: error ? error.errCode || null : null,
        error_msg: error
          ? (error.errCode ? `errcode:${error.errCode}` : 'send_failed')
          : null,
        created_at: at,
        sent_at: error ? null : at,
      },
    });
  } catch (err) {
    // 日志失败不影响发送结果
    logger.warn('[remind] write test log failed');
  }
}

// ============================================================================
// 切片 2：定时摘要
// ============================================================================

async function runTimer() {
  const nowUtc8 = new Date(clock().getTime() + 8 * 3600 * 1000);
  const dateStr = nowUtc8.toISOString().slice(0, 10);
  const nowMin = nowUtc8.getUTCHours() * 60 + nowUtc8.getUTCMinutes();

  const users = await loadEnabledUsers();
  const counters = { users: users.length, sent: 0, skipped: 0, failed: 0 };

  await mapLimit(users, timerConcurrency, async (user) => {
    try {
      await processUser(user, dateStr, nowMin, counters);
    } catch (err) {
      counters.failed += 1;
      logger.error('[remind] timer user failed');
    }
  });

  logger.log('[remind] timer done', {
    date: dateStr,
    time: `${pad(nowUtc8.getUTCHours())}:${pad(nowUtc8.getUTCMinutes())}`,
    counters
  });
  return { success: true, ...counters };
}

async function loadEnabledUsers() {
  const users = [];
  let skip = 0;

  while (users.length < maxTimerUsers) {
    const res = await db.collection('reminder_settings')
      .where({ enabled: true })
      .skip(skip)
      .limit(100)
      .get();

    const batch = (res && res.data) || [];
    for (const user of batch) {
      if (user && typeof user.uid === 'string' && user.uid) {
        users.push(user);
      }
    }
    if (batch.length < 100) break;
    skip += batch.length;
  }

  return users.slice(0, maxTimerUsers);
}

async function resolveWechatRecipient(uid) {
  const res = await db.collection('user_identities')
    .where({ uid })
    .limit(20)
    .get();
  const subjects = new Set(
    (res && res.data ? res.data : [])
      .filter((identity) => (
        identity
        && identity.provider === 'wechat_mp'
        && identity.status === 'active'
        && typeof identity.subject === 'string'
        && identity.subject
      ))
      .map((identity) => identity.subject)
  );
  if (subjects.size !== 1) return null;
  return [...subjects][0];
}

async function processUser(user, dateStr, nowMin, counters) {
  const uid = user && typeof user.uid === 'string' ? user.uid : '';
  if (!uid) return;
  const recipient = await resolveWechatRecipient(uid);
  if (!recipient) {
    counters.failed += 1;
    logger.warn('[remind] recipient unavailable');
    return;
  }

  const times = settings.normalizeTimes(user.times);

  for (let i = 0; i < logic.SLOT_ORDER.length; i += 1) {
    const slotKey = logic.SLOT_ORDER[i];
    if (!logic.shouldSendSlot(times, slotKey, nowMin)) continue;

    const slotTime = times[i].time;
    const slotDate = logic.resolveSlotDate(dateStr, slotTime, nowMin);
    const logId = logic.logId(slotDate, slotKey, uid);
    const claimed = await claimLog(logId, uid, slotDate, slotKey, slotTime);
    if (!claimed) continue;

    try {
      const tasksRes = await db.collection('tasks')
        .where({
          uid,
          status: 'pending',
          list_closed_at: null,
        })
        .limit(100)
        .get();

      const picked = logic.selectReminderTasks(tasksRes.data || []);
      if (!picked.length) {
        await updateLog(logId, { status: 'skipped', task_count: 0 });
        counters.skipped += 1;
        continue;
      }

      let aiFailed = false;
      let summary = await aiSummary(picked, slotKey);
      if (!summary) {
        aiFailed = true;
        summary = logic.ruleSummary(picked, slotKey);
      }

      if (!summary) {
        await updateLog(logId, { status: 'skipped', task_count: picked.length, ai_failed: aiFailed });
        counters.skipped += 1;
        continue;
      }

      await cloud.openapi.subscribeMessage.send({
        touser: recipient,
        templateId: templateId,
        page: 'pages/all-tasks/index',
        miniprogramState: miniprogramState,
        lang: 'zh_CN',
        data: {
          thing2: { value: summary },
          date4: { value: logic.formatDate4(slotDate, slotTime) },
        },
      });

      await updateLog(logId, {
        status: 'sent',
        task_count: picked.length,
        summary,
        ai_failed: aiFailed,
        sent_at: clock(),
      });
      counters.sent += 1;
    } catch (err) {
      counters.failed += 1;
      logger.error('[remind] send failed', {
        slot: slotKey,
        code: err && err.errCode ? err.errCode : null
      });
      await updateLog(logId, {
        status: 'failed',
        error_code: err.errCode || null,
        error_msg: err.errCode ? `errcode:${err.errCode}` : 'send_failed',
      });
    }
  }
}

async function claimLog(id, uid, dateStr, slotKey, slotTime) {
  const existingRes = await db.collection('reminder_logs')
    .where({ _id: id })
    .limit(1)
    .get();
  const existing = existingRes && existingRes.data && existingRes.data[0];

  if (existing) {
    if (existing.status !== 'skipped' && existing.status !== 'failed') return false;
    if (existing.slot_time === slotTime) return false;

    const updated = await db.collection('reminder_logs')
      .where({
        _id: id,
        uid,
        status: existing.status,
        slot_time: existing.slot_time,
      })
      .update({
        data: {
          status: 'pending',
          slot_time: slotTime,
          task_count: 0,
          summary: null,
          ai_failed: false,
          error_code: null,
          error_msg: null,
          created_at: clock(),
          sent_at: null,
        },
      });
    return Boolean(
      updated
      && updated.stats
      && updated.stats.updated === 1
    );
  }

  try {
    await db.collection('reminder_logs').add({
      data: {
        _id: id,
        uid,
        date: dateStr,
        slot: slotKey,
        slot_time: slotTime,
        status: 'pending',
        task_count: 0,
        summary: null,
        ai_failed: false,
        error_code: null,
        error_msg: null,
        created_at: clock(),
        sent_at: null,
      },
    });
    return true;
  } catch (err) {
    if (isDuplicateKey(err)) return false;
    throw err;
  }
}

function isDuplicateKey(err) {
  const msg = String((err && (err.errMsg || err.message)) || '');
  return (err && err.errCode === -502001) || /duplicate|已存在|E11000/i.test(msg);
}

async function updateLog(id, patch) {
  try {
    await db.collection('reminder_logs').doc(id).update({ data: patch });
  } catch (err) {
    logger.warn('[remind] update log failed');
  }
}

async function aiSummary(tasks, slotKey) {
  if (!deepseekApiKey) {
    if (!missingKeyLogged) {
      logger.warn('[remind] deepseekApiKey 未配置，使用规则摘要');
      missingKeyLogged = true;
    }
    return null;
  }

  try {
    const response = await fetch(`${deepseekBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${deepseekApiKey}`,
      },
      body: JSON.stringify({
        model: deepseekModel,
        messages: [{ role: 'user', content: buildSummaryPrompt(tasks, slotKey) }],
        temperature: 0.3,
        max_tokens: 80,
      }),
      timeout: AI_REQUEST_TIMEOUT_MS,
    });

    if (!response.ok) {
      logger.error('[remind] AI HTTP', response.status);
      return null;
    }

    const data = await response.json();
    const raw = data && data.choices && data.choices[0] &&
      data.choices[0].message && data.choices[0].message.content;

    const cleaned = String(raw || '')
      .replace(/^["“”'‘’\s]+|["“”'‘’\s]+$/g, '')
      .split('\n')[0]
      .trim();

    return cleaned ? logic.truncateSummary(cleaned, 20) : null;
  } catch (err) {
    logger.error('[remind] AI summary failed');
    return null;
  }
}

async function mapLimit(items, limit, fn) {
  const list = items || [];
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, limit), list.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < list.length) {
      const idx = cursor;
      cursor += 1;
      await fn(list[idx], idx);
    }
  });
  await Promise.all(workers);
}

// ============================================================================
// 工具
// ============================================================================

function utc8(date) {
  return new Date(date.getTime() + 8 * 3600 * 1000);
}

function pad(num) {
  return String(num).padStart(2, '0');
}

function formatDate4(date) {
  const d = utc8(date);
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function formatDateOnly(date) {
  const d = utc8(date);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function formatTime(date) {
  const d = utc8(date);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function clip(text, max) {
  const chars = Array.from(text || '');
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, max - 1).join('') + '…';
}

  return { main };
}

module.exports = {
  createReminder
};
