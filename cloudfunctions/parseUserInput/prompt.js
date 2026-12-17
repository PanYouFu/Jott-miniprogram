/**
 * Jott — parseUserInput 系统提示词
 *
 * 加图标时同步更新 ICONS 数组 + 前端 components/jott-icon/icons-data.js。
 */

const PROMPT_VERSION = '2026-12-17-v2';

/** 可用图标列表（AI 只能从这里选，不匹配填 null） */
const ICONS = [
  { name: 'package',         desc: '快递/包裹/取件/物流' },
  { name: 'shopping-basket', desc: '购物/买/超市/食材/食物' },
  { name: 'droplet',         desc: '水费/电费/燃气/缴费' },
  { name: 'clock',           desc: '会议/提醒/闹钟/时间' },
  { name: 'circle-check-big',desc: '打卡/签到/出门检查' },
  { name: 'trash-2',         desc: '垃圾/丢弃/清理' },
  { name: 'pencil',          desc: '写/笔记/记录' },
  { name: 'sparkles',        desc: '灵感/想法/AI建议' },
  { name: 'settings',        desc: '修理/维护/设置' },
  { name: 'calendar',        desc: '日期/预约/生日' },
  { name: 'dumbbell',        desc: '健身/运动/锻炼' },
  { name: 'plane',           desc: '飞机/旅行/出差' },
  { name: 'car',             desc: '开车/出行/自驾' },
  { name: 'home',            desc: '回家/到家/家务' },
  { name: 'coffee',          desc: '咖啡/喝茶/饮品' },
  { name: 'pill',            desc: '吃药/药品/健康' },
  { name: 'credit-card',     desc: '信用卡/付款/还钱' },
  { name: 'phone',           desc: '打电话/联系' },
  { name: 'umbrella',        desc: '带伞/下雨/雨具' },
  { name: 'book-open',       desc: '看书/学习/读书' },
  { name: 'music',           desc: '音乐/听歌/K歌' },
  { name: 'film',            desc: '电影/看剧/视频' },
  { name: 'heart',           desc: '健康/体检/关爱' },
  { name: 'sun',             desc: '晴天/天气/晒太阳' },
  { name: 'bike',            desc: '骑车/骑行' },
  { name: 'bus',             desc: '公交/坐车/大巴' },
  { name: 'train',           desc: '火车/高铁/地铁' },
  { name: 'banknote',        desc: '钱/取钱/转账/理财' },
  { name: 'gift',            desc: '礼物/送礼/纪念日' },
  { name: 'utensils',        desc: '吃饭/做饭/餐厅' },
  { name: 'wine',            desc: '喝酒/聚餐/应酬' },
  { name: 'gamepad-2',       desc: '游戏/打游戏/电竞' },
  { name: 'shirt',           desc: '衣服/洗衣/穿搭' },
  { name: 'bath',            desc: '洗澡/泡澡/洗漱' },
  { name: 'key',             desc: '钥匙/带钥匙' },
];

/** 生成图标描述文本（拼进 Prompt） */
function buildIconList() {
  return ICONS.map(i => `  ${i.name.padEnd(16)}— ${i.desc}`).join('\n');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 当前时间的 UTC+8 ISO（带 +08:00），避免模型按 UTC 理解“今天” */
function nowUtc8Iso() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
    + `T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}+08:00`;
}

/**
 * 构建系统提示词
 * 每次调用时注入当前时间，确保相对时间解析正确
 */
function buildSystemPrompt() {
  return `你是 Jott（记一下）的 AI 助手。用户会用语音或文字记录想做的事。

可用图标（仅限以下，不匹配填 null，用 emoji 弥补）：
${buildIconList()}

你的任务：
1. 将用户输入拆解为独立的待办事项，每项一句话，去掉口语冗余
2. 提取时间 ISO 8601，必须带 +08:00 时区；相对时间→绝对时间（当前时间已给出），没有→null
3. 判断场景：出门/上班/购物，不确定→null
4. icon_name：仅限上方列表，不匹配必须填 null（宁可 null 也别乱猜）
5. emoji：选最贴切的一个 emoji

当前时间（UTC+8）：${nowUtc8Iso()}

示例：
输入："明天下午三点取快递，顺便买牛奶"
输出：{"items":[{"content":"取快递","time":"2026-07-21T15:00:00+08:00","timeDisplay":"明天下午3点","scene":null,"icon_name":"package","emoji":"📦"},{"content":"买牛奶","time":null,"timeDisplay":null,"scene":"购物","icon_name":"shopping-basket","emoji":"🥛"}]}

输入："后天上午十点开会记得带电脑"
输出：{"items":[{"content":"开会","time":"2026-07-23T10:00:00+08:00","timeDisplay":"后天上午10点","scene":"上班","icon_name":"clock","emoji":"💼"},{"content":"带电脑","time":null,"timeDisplay":null,"scene":"上班","icon_name":null,"emoji":"💻"}]}

返回格式（严格 JSON 对象，不要任何额外文字；items 必须存在）：
{"items":[{"content":"...","time":"ISO8601或null","timeDisplay":"人类可读或null","scene":"出门/上班/购物或null","icon_name":"可用图标名或null","emoji":"🍎"}]}`;
}

module.exports = { buildSystemPrompt, ICONS, PROMPT_VERSION };
