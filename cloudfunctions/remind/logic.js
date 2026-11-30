/**
 * Jott — F7 定时摘要纯逻辑
 *
 * 不依赖 wx-server-sdk，方便 scripts/check-f7.js 直接测。
 * 时间统一按 UTC+8 墙上时间计算：把绝对时间 +8h 后读 UTC 字段。
 */

const SLOT_ORDER = ['morning', 'noon', 'evening'];
const SLOT_LABEL = { morning: '上午', noon: '下午', evening: '晚上' };
const DAY_MS = 24 * 3600 * 1000;
const UTC8_MS = 8 * 3600 * 1000;

function pad(num) {
  return String(num).padStart(2, '0');
}

function parseHHmm(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    return null;
  }
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function slotIndex(slotKey) {
  return SLOT_ORDER.indexOf(slotKey);
}

/** 把 UTC+8 的日期 + HH:mm 表示成“墙上时间”的 UTC 毫秒数 */
function buildSlotWall(dateStr, hhmm) {
  const dateParts = String(dateStr || '').split('-').map(Number);
  const minutes = parseHHmm(hhmm);
  if (dateParts.length !== 3 || dateParts.some((n) => !Number.isFinite(n)) || minutes == null) {
    return null;
  }
  const [y, m, d] = dateParts;
  return Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
}

/** 任务 remind_at 转成 UTC+8 墙上时间毫秒；无时间返回 null */
function taskWall(task) {
  if (!task || !task.remind_at) return null;
  const ms = new Date(task.remind_at).getTime();
  return isNaN(ms) ? null : ms + UTC8_MS;
}

/** 当前时间是否在某个档位的 5 分钟窗口内（跨午夜安全） */
function shouldSendSlot(times, slotKey, nowMinutes) {
  const idx = slotIndex(slotKey);
  const slot = idx >= 0 && times ? times[idx] : null;
  if (!slot || slot.enabled === false) return false;
  const slotMinutes = parseHHmm(slot.time);
  if (slotMinutes == null) return false;
  const diff = (nowMinutes - slotMinutes + 1440) % 1440;
  return diff <= 5;
}

/**
 * 跨午夜时，档位属于前一天。
 * 例如 23:58 的晚报在次日 00:02 命中，slotDate 应该是昨天，
 * 否则会漏掉 23:58–00:02 之间的任务，日志日期也会错。
 */
function resolveSlotDate(dateStr, slotTime, nowMinutes) {
  const slotMinutes = parseHHmm(slotTime);
  if (slotMinutes == null) return dateStr;
  const diff = (nowMinutes - slotMinutes + 1440) % 1440;
  if (diff > 5 || nowMinutes >= slotMinutes) return dateStr;

  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr;
  const prev = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]) - DAY_MS);
  return prev.toISOString().slice(0, 10);
}

/**
 * 取某档窗口内要提醒的任务。
 * - 早报：过期 + [start,end) + 无时间
 * - 午/晚报：只取 [start,end) 内有时间的
 * - 晚报 end 跨到次日
 */
function pickWindowTasks(tasks, times, slotKey, dateStr) {
  const idx = slotIndex(slotKey);
  if (idx < 0 || !Array.isArray(times) || times.length !== SLOT_ORDER.length) {
    return [];
  }

  const start = times[idx] && times[idx].time;
  const end = times[(idx + 1) % SLOT_ORDER.length] && times[(idx + 1) % SLOT_ORDER.length].time;
  const startWall = buildSlotWall(dateStr, start);
  let endWall = buildSlotWall(dateStr, end);
  if (startWall == null || endWall == null) return [];

  // 晚报跨天；时间非递增时也按次日兜底
  if (idx === SLOT_ORDER.length - 1 || endWall <= startWall) {
    endWall += DAY_MS;
  }

  const timed = [];
  const noTime = [];

  (tasks || []).forEach((task) => {
    const wall = taskWall(task);
    if (wall == null) {
      if (slotKey === 'morning') noTime.push(task);
      return;
    }

    if (slotKey === 'morning' && wall < startWall) {
      timed.push(task); // 过期未完成，早报兜一次
      return;
    }

    if (wall >= startWall && wall < endWall) {
      timed.push(task);
    }
  });

  const picked = slotKey === 'morning' ? timed.concat(noTime) : timed;

  picked.sort((a, b) => {
    const ta = a.remind_at ? new Date(a.remind_at).getTime() : Infinity;
    const tb = b.remind_at ? new Date(b.remind_at).getTime() : Infinity;
    if (ta !== tb) return ta - tb;
    return new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();
  });

  return picked;
}

/** 任务时间显示：10点 / 14:30 */
function formatTaskClock(task) {
  if (!task || !task.remind_at) return '';
  const ms = new Date(task.remind_at).getTime();
  if (isNaN(ms)) return '';
  const d = new Date(ms + UTC8_MS);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  return m ? `${pad(h)}:${pad(m)}` : `${h}点`;
}

function clip(text, max) {
  const chars = Array.from(String(text || '').trim());
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, max - 1).join('') + '…';
}

function truncateSummary(text, max = 20) {
  const chars = Array.from(String(text || '').trim());
  if (chars.length <= max) return chars.join('');
  if (max <= 1) return '…';
  return chars.slice(0, max - 1).join('') + '…';
}

/**
 * 规则兜底：
 * - 多条无时间：`上午3件：钥匙、手机、耳机`
 * - 有时间：`10点评审会；取快递`
 */
function ruleSummary(tasks, slotKey) {
  const list = (tasks || []).slice(0, 3);
  if (!list.length) return '';

  const label = SLOT_LABEL[slotKey] || '';
  const allNoTime = list.every((t) => !t.remind_at);
  const items = list
    .map((task) => {
      const content = clip(task.content, 8);
      if (!content) return '';
      if (!task.remind_at) return content;
      return `${formatTaskClock(task)}${content}`;
    })
    .filter(Boolean);

  if (!items.length) return '';

  let text;
  if (allNoTime && list.length >= 2) {
    text = `${label}${(tasks || []).length}件：${items.join('、')}`;
  } else {
    text = items.join('；');
  }

  if ((tasks || []).length > list.length) {
    const suffix = `等${(tasks || []).length}件`;
    if (Array.from(text + suffix).length <= 20) text += suffix;
  }

  return truncateSummary(text, 20);
}

function formatDate4(dateStr, hhmm) {
  const parts = String(dateStr || '').split('-').map(Number);
  const minutes = parseHHmm(hhmm);
  if (parts.length !== 3 || minutes == null) return '';
  const [y, m, d] = parts;
  return `${y}年${m}月${d}日 ${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

function logId(dateStr, slotKey, openid) {
  return `${dateStr}_${slotKey}_${openid}`;
}

module.exports = {
  SLOT_ORDER,
  SLOT_LABEL,
  parseHHmm,
  buildSlotWall,
  shouldSendSlot,
  resolveSlotDate,
  pickWindowTasks,
  formatTaskClock,
  truncateSummary,
  ruleSummary,
  formatDate4,
  logId,
};
