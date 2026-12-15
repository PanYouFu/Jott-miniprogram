/**
 * Jott — F7 订阅提醒云函数
 *
 * 1A：getSettings / saveSettings / sendTest
 * 2 ：Timer 分支、窗口筛选、AI 摘要、发送日志
 *
 * 部署：cloudfunctions/remind，需 openapi subscribeMessage.send 权限；
 * 定时触发器需在控制台上传 config.json 的 triggers。
 */
const cloud = require('wx-server-sdk');
const fetch = require('node-fetch');
const settings = require('./settings');
const logic = require('./logic');
const { buildSummaryPrompt } = require('./prompt');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const TEMPLATE_ID = 'LPRr2vYacRme6jsQCSItnSSX2D5plRX5zWygsmVNlO8';
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_MODEL = 'deepseek-v4-flash';
const DEEPSEEK_API_KEY = String(process.env.DEEPSEEK_API_KEY || '').trim();
const MINIPROGRAM_STATE = 'developer'; // 上线前改 formal
const TIMER_CONCURRENCY = 10;
const MAX_TIMER_USERS = 1000;
let missingKeyLogged = false;

exports.main = async (event = {}) => {
  if (event.Type === 'Timer' || event.TriggerName === 'remindTick') {
    try {
      return await runTimer();
    } catch (err) {
      console.error('[remind] timer 失败', err);
      return { success: false, error: err.message || '定时提醒失败' };
    }
  }

  const { action } = event;
  const { OPENID } = cloud.getWXContext();

  if (!OPENID) {
    return { success: false, error: '未获取到用户身份' };
  }

  try {
    switch (action) {
      case 'getSettings':
        return await getSettings(OPENID);
      case 'saveSettings':
        return await settings.saveSettings(db, OPENID, event);
      case 'sendTest':
        return await sendTest(OPENID);
      default:
        return { success: false, error: `未知的 action: ${action || '(空)'}` };
    }
  } catch (err) {
    console.error('[remind] 调用失败', err);
    return { success: false, error: err.message || '云函数调用失败' };
  }
};

async function getSettings(openid) {
  const data = await settings.loadSettings(db, openid);
  return { success: true, ...data };
}

/**
 * 测试发送：验证模板字段与订阅配额。
 * 消耗 1 次一次性订阅额度；入口只在开发/体验版显示。
 */
async function sendTest(openid) {
  const current = await settings.loadSettings(db, openid);
  if (!current.enabled) {
    return { success: false, error: '请先开启提醒' };
  }

  const res = await db.collection('tasks')
    .where({
      _openid: openid,
      status: 'pending',
      list_closed_at: null,
    })
    .orderBy('created_at', 'desc')
    .limit(20)
    .get();

  const tasks = (res && res.data) || [];
  const summary = buildTestSummary(tasks);
  const now = new Date();
  const target = new Date(now.getTime() + 5 * 60 * 1000);
  const date4 = formatDate4(target);
  const dateStr = formatDateOnly(now);
  const timeStr = formatTime(now);

  let sendError = null;
  try {
    await cloud.openapi.subscribeMessage.send({
      touser: openid,
      templateId: TEMPLATE_ID,
      page: 'pages/all-tasks/index',
      miniprogramState: MINIPROGRAM_STATE,
      lang: 'zh_CN',
      data: {
        thing2: { value: summary },
        date4: { value: date4 },
      },
    });
  } catch (err) {
    sendError = err;
    console.error('[remind] 测试发送失败', err);
  }

  await writeTestLog({
    openid,
    dateStr,
    timeStr,
    taskCount: tasks.length,
    summary,
    error: sendError,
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

async function writeTestLog({ openid, dateStr, timeStr, taskCount, summary, error }) {
  try {
    await db.collection('reminder_logs').add({
      data: {
        _id: `test_${Date.now()}_${openid}`,
        _openid: openid,
        date: dateStr,
        slot: 'test',
        slot_time: timeStr,
        status: error ? 'failed' : 'sent',
        task_count: taskCount,
        summary,
        ai_failed: false,
        error_code: error ? error.errCode || null : null,
        error_msg: error ? error.errMsg || error.message || null : null,
        created_at: new Date(),
        sent_at: error ? null : new Date(),
      },
    });
  } catch (err) {
    // 日志失败不影响发送结果
    console.warn('[remind] 写测试日志失败', err);
  }
}

// ============================================================================
// 切片 2：定时摘要
// ============================================================================

async function runTimer() {
  const nowUtc8 = new Date(Date.now() + 8 * 3600 * 1000);
  const dateStr = nowUtc8.toISOString().slice(0, 10);
  const nowMin = nowUtc8.getUTCHours() * 60 + nowUtc8.getUTCMinutes();

  const users = await loadEnabledUsers();
  const counters = { users: users.length, sent: 0, skipped: 0, failed: 0 };

  await mapLimit(users, TIMER_CONCURRENCY, async (user) => {
    try {
      await processUser(user, dateStr, nowMin, counters);
    } catch (err) {
      counters.failed += 1;
      console.error('[remind] timer 处理用户失败', user && (user._id || user._openid), err);
    }
  });

  console.log('[remind] timer done', dateStr, `${pad(nowUtc8.getUTCHours())}:${pad(nowUtc8.getUTCMinutes())}`, counters);
  return { success: true, ...counters };
}

async function loadEnabledUsers() {
  const users = [];
  let skip = 0;

  while (users.length < MAX_TIMER_USERS) {
    const res = await db.collection('reminder_settings')
      .where({ enabled: true })
      .skip(skip)
      .limit(100)
      .get();

    const batch = (res && res.data) || [];
    users.push(...batch);
    if (batch.length < 100) break;
    skip += batch.length;
  }

  return users.slice(0, MAX_TIMER_USERS);
}

async function processUser(user, dateStr, nowMin, counters) {
  const openid = user && (user._openid || user._id);
  if (!openid) return;

  const times = settings.normalizeTimes(user.times);

  for (let i = 0; i < logic.SLOT_ORDER.length; i += 1) {
    const slotKey = logic.SLOT_ORDER[i];
    if (!logic.shouldSendSlot(times, slotKey, nowMin)) continue;

    const slotTime = times[i].time;
    const slotDate = logic.resolveSlotDate(dateStr, slotTime, nowMin);
    const logId = logic.logId(slotDate, slotKey, openid);
    const claimed = await claimLog(logId, openid, slotDate, slotKey, slotTime);
    if (!claimed) continue;

    try {
      const tasksRes = await db.collection('tasks')
        .where({
          _openid: openid,
          status: 'pending',
          list_closed_at: null,
        })
        .limit(100)
        .get();

      const picked = logic.pickWindowTasks(tasksRes.data || [], times, slotKey, slotDate);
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
        touser: openid,
        templateId: TEMPLATE_ID,
        page: 'pages/all-tasks/index',
        miniprogramState: MINIPROGRAM_STATE,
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
        sent_at: new Date(),
      });
      counters.sent += 1;
    } catch (err) {
      counters.failed += 1;
      console.error('[remind] 发送失败', openid, slotKey, err);
      await updateLog(logId, {
        status: 'failed',
        error_code: err.errCode || null,
        error_msg: err.errMsg || err.message || null,
      });
    }
  }
}

async function claimLog(id, openid, dateStr, slotKey, slotTime) {
  try {
    await db.collection('reminder_logs').add({
      data: {
        _id: id,
        _openid: openid,
        date: dateStr,
        slot: slotKey,
        slot_time: slotTime,
        status: 'pending',
        task_count: 0,
        summary: null,
        ai_failed: false,
        error_code: null,
        error_msg: null,
        created_at: new Date(),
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
    console.warn('[remind] 更新日志失败', id, err);
  }
}

async function aiSummary(tasks, slotKey) {
  if (!DEEPSEEK_API_KEY) {
    if (!missingKeyLogged) {
      console.warn('[remind] DEEPSEEK_API_KEY 未配置，使用规则摘要');
      missingKeyLogged = true;
    }
    return null;
  }

  try {
    const response = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        messages: [{ role: 'user', content: buildSummaryPrompt(tasks, slotKey) }],
        temperature: 0.3,
        max_tokens: 80,
      }),
      timeout: 5000,
    });

    if (!response.ok) {
      console.error('[remind] AI HTTP', response.status);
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
    console.error('[remind] AI 摘要失败', err.message);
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
