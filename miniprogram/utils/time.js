/**
 * 时间工具 — 首页胶囊 / 清单页共用
 */

/**
 * 转时间戳，用于排序
 * 非法或空值返回 Infinity（配合升序排序时自然排到最后）
 *
 * @param {string|Date|null} value
 * @returns {number}
 */
function timestamp(value) {
  if (!value) return Infinity;
  const t = new Date(value).getTime();
  return isNaN(t) ? Infinity : t;
}

/**
 * 格式化为展示用短文本
 *
 * @param {string|Date|null} remindAt
 * @returns {string|null} 如 "今天 15:00"、"明天"、"8月3日"
 */
function formatRemindTime(remindAt) {
  if (!remindAt) return null;

  const d = new Date(remindAt);
  if (isNaN(d.getTime())) return null;

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today.getTime() + 86400000);
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());

  const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const dateStr = `${d.getMonth() + 1}月${d.getDate()}日`;

  if (target.getTime() === today.getTime()) {
    return `今天 ${timeStr}`;
  }
  if (target.getTime() === tomorrow.getTime()) {
    return d.getHours() ? `明天 ${timeStr}` : '明天';
  }
  return dateStr;
}

/**
 * 本地零点（用于按「设备本地日期」分组）
 *
 * @param {Date|string} date
 * @returns {Date|null}
 */
function startOfLocalDay(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** HH:MM */
function formatClock(value) {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 本地日期输入值 YYYY-MM-DD */
function toDateInput(value) {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 本地时间输入值 HH:MM */
function toTimeInput(value) {
  return formatClock(value);
}

/**
 * 本地日期 + 时间 → ISO 字符串
 * 缺日期返回 null；缺时间按 00:00（全天）
 */
function buildLocalDateTime(dateStr, timeStr) {
  if (!dateStr) return null;

  const parts = String(dateStr).split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return null;

  let hours = 0;
  let minutes = 0;
  if (timeStr) {
    const t = String(timeStr).split(':').map(Number);
    if (t.length >= 2 && !isNaN(t[0]) && !isNaN(t[1])) {
      hours = t[0];
      minutes = t[1];
    }
  }

  const d = new Date(parts[0], parts[1] - 1, parts[2], hours, minutes, 0, 0);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}

/**
 * 任意可解析时间 → 本地 naive ISO（无时区）
 * 用于 ai-result 展示/编辑；跨端时再转绝对时间。
 */
function toLocalNaive(value) {
  if (!value) return null;
  const d = new Date(value);
  if (isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:00`;
}

/**
 * AI 返回的时间按“墙上时间”处理：
 * `20:00Z` / `20:00+08:00` / `20:00` 都视为用户说的 20:00，
 * 不把 Z 当成 UTC 再换算，避免 20:00 变成次日 04:00。
 */
function toLocalWall(value) {
  if (!value) return null;
  if (value instanceof Date || typeof value === 'number') {
    return toLocalNaive(value);
  }

  const raw = String(value).trim();
  const wall = raw
    .replace(/[Zz]$/, '')
    .replace(/[+-]\d{2}:?\d{2}$/, '');
  return toLocalNaive(wall);
}

/**
 * 本地 naive（或任意可解析时间）→ 绝对 ISO（带 Z）
 * 发往云函数前必须转成绝对时间，避免云端按 UTC 解释。
 */
function toAbsoluteIso(value) {
  if (!value) return null;
  const d = new Date(value);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}

/**
 * 全部待办用的短徽章
 *
 * 全天 / HH:MM / 昨天 HH:MM / 明天 [HH:MM] / 周X / M月D日 / 随时
 *
 * @param {string|Date|null} remindAt
 * @param {Date} now
 * @returns {string}
 */
function formatBadgeTime(remindAt, now = new Date()) {
  if (!remindAt) return '随时';

  const d = new Date(remindAt);
  if (isNaN(d.getTime())) return '随时';

  const from = startOfLocalDay(now);
  const to = startOfLocalDay(d);
  if (!from || !to) return '随时';

  const dayDiff = Math.round((to.getTime() - from.getTime()) / 86400000);
  const timeStr = formatClock(d);
  const isMidnight = d.getHours() === 0 && d.getMinutes() === 0;
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

  if (dayDiff < 0) {
    return dayDiff === -1 ? `昨天 ${timeStr}` : `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  if (dayDiff === 0) return isMidnight ? '全天' : timeStr;
  if (dayDiff === 1) return isMidnight ? '明天' : `明天 ${timeStr}`;
  if (dayDiff <= 6) return `周${weekdays[d.getDay()]}`;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 气泡上的短时间：今天 HH:MM / 全天；明天；周X；M/D
 * 无时间返回空字符串（不显示药丸）
 */
function formatBubbleTime(remindAt, now = new Date()) {
  if (!remindAt) return '';

  const d = new Date(remindAt);
  if (isNaN(d.getTime())) return '';

  const from = startOfLocalDay(now);
  const to = startOfLocalDay(d);
  if (!from || !to) return '';

  const dayDiff = Math.round((to.getTime() - from.getTime()) / 86400000);
  const isMidnight = d.getHours() === 0 && d.getMinutes() === 0;
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

  if (dayDiff < 0) {
    return dayDiff === -1 ? '昨天' : `${d.getMonth() + 1}/${d.getDate()}`;
  }
  if (dayDiff === 0) return isMidnight ? '全天' : formatClock(d);
  if (dayDiff === 1) return '明天';
  if (dayDiff <= 6) return `周${weekdays[d.getDay()]}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

module.exports = {
  timestamp,
  formatRemindTime,
  startOfLocalDay,
  formatClock,
  formatBadgeTime,
  formatBubbleTime,
  toDateInput,
  toTimeInput,
  buildLocalDateTime,
  toLocalNaive,
  toLocalWall,
  toAbsoluteIso,
};
