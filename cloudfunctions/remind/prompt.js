/**
 * Jott — F7 AI 摘要 prompt
 *
 * 输入只包含当前窗口的任务内容与时间，不传 openid、不传历史。
 */
const { SLOT_LABEL, formatTaskClock } = require('./logic');

function buildSummaryPrompt(tasks, slotKey) {
  const label = SLOT_LABEL[slotKey] || '';
  const lines = (tasks || [])
    .slice(0, 5)
    .map((task) => {
      const time = task.remind_at ? formatTaskClock(task) : '无时间';
      return `- ${time} ${String(task.content || '').trim()}`;
    })
    .join('\n');

  return [
    '你是 Jott 的记忆提醒助手。根据下面这个时间段的任务，写一句不超过 20 个汉字的中文提醒。',
    '要求：',
    '- 只输出提醒本身，不要引号、不要解释',
    '- 优先保留时间点和关键动作',
    '- 多条任务合并成一句，用顿号或分号分隔',
    '- 不超过 20 个汉字',
    `时间段：${label}`,
    '任务：',
    lines,
  ].join('\n');
}

module.exports = { buildSummaryPrompt };
