/**
 * F7 订阅摘要提醒 — 无头自测（P4 起按片扩展）
 *
 * 当前覆盖：1A 的共享工具 + 云端设置校验。
 * 运行：node scripts/check-f7.js
 */
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let storage = {};
global.wx = {
  getStorageSync: (key) => storage[key],
  setStorageSync: (key, value) => { storage[key] = value; },
  showToast: () => {},
};

const reminder = require(path.join(ROOT, 'miniprogram/utils/reminder.js'));
const settings = require('../cloudfunctions/remind/review-settings');
const review = require('../cloudfunctions/remind/daily-review');

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function times(overrides) {
  const base = reminder.DEFAULT_TIMES.map((t) => ({ ...t }));
  (overrides || []).forEach((patch) => {
    const item = base.find((t) => t.key === patch.key);
    if (item) Object.assign(item, patch);
  });
  return base;
}

console.log('[check-f7] 1A utils');

ok('默认三档是 08:30 / 13:30 / 20:30', () => {
  assert.deepStrictEqual(
    reminder.DEFAULT_TIMES.map((t) => t.time),
    ['08:30', '13:30', '20:30']
  );
  assert.strictEqual(reminder.formatTimesSummary(reminder.DEFAULT_TIMES), '08:30 / 13:30 / 20:30');
});

ok('normalizeTimes 补缺档并保持顺序', () => {
  const normalized = reminder.normalizeTimes([{ key: 'evening', time: '21:00', enabled: false }]);
  assert.deepStrictEqual(normalized.map((t) => t.key), ['morning', 'noon', 'evening']);
  assert.strictEqual(normalized[0].time, '08:30');
  assert.strictEqual(normalized[2].time, '21:00');
  assert.strictEqual(normalized[2].enabled, false);
});

ok('normalizeTimes 非法时间回默认', () => {
  const normalized = reminder.normalizeTimes(times([{ key: 'noon', time: '25:99' }]));
  assert.strictEqual(normalized[1].time, '13:30');
});

ok('validateTimes 接受合法三档', () => {
  assert.deepStrictEqual(reminder.validateTimes(times()), { ok: true, error: '' });
});

ok('validateTimes 拒绝非递增', () => {
  const result = reminder.validateTimes(times([
    { key: 'morning', time: '14:00' },
    { key: 'noon', time: '13:30' },
  ]));
  assert.strictEqual(result.ok, false);
  assert.ok(result.error.includes('早→午→晚'));
});

ok('validateTimes 拒绝非法格式 / 缺档', () => {
  assert.strictEqual(reminder.validateTimes(times([{ key: 'morning', time: '8:30' }])).ok, false);
  assert.strictEqual(reminder.validateTimes(times().slice(0, 2)).ok, false);
});

ok('hasEnabledSlot', () => {
  assert.strictEqual(reminder.hasEnabledSlot(times()), true);
  assert.strictEqual(
    reminder.hasEnabledSlot(times().map((t) => ({ ...t, enabled: false }))),
    false
  );
});

ok('isReminderCardVisible 只在未开启且未提示时显示', () => {
  assert.strictEqual(reminder.isReminderCardVisible({ enabled: false, prompted_at: null }), true);
  assert.strictEqual(reminder.isReminderCardVisible({ enabled: false, prompted_at: 'x' }), false);
  assert.strictEqual(reminder.isReminderCardVisible({ enabled: true, prompted_at: null }), false);
});

ok('formatProfileDays 无任务 / 首日 / 次日', () => {
  assert.strictEqual(reminder.formatProfileDays(0, null).line, '刚刚开始');

  const now = new Date(2026, 10, 26, 12, 0, 0);
  const first = new Date(2026, 10, 24, 9, 0, 0);
  const result = reminder.formatProfileDays(12, first, now);
  assert.strictEqual(result.totalText, '已记录 12 件事');
  assert.strictEqual(result.daysText, '使用 3 天');
});

ok('truncateSummary 按码点截到 20 字', () => {
  const long = '一二三四五六七八九十一二三四五六七八九十甲乙丙丁';
  const cut = reminder.truncateSummary(long, 20);
  assert.strictEqual(Array.from(cut).length, 20);
  assert.ok(cut.endsWith('…'));
});

ok('缓存读写 + 归一化', () => {
  reminder.cacheSettings({ enabled: true, times: times() });
  const cached = reminder.readCachedSettings();
  assert.strictEqual(cached.enabled, true);
  assert.strictEqual(cached.times.length, 3);
});

ok('一次预约跨日且不叠加', () => {
  const now = new Date('2026-12-22T12:30:00Z');
  const row = settings.reserveDailyReview({uid:'u',now});
  assert.equal(row.next_at.toISOString(),'2026-12-23T12:30:00.000Z');
  assert.throws(()=>settings.reserveDailyReview({settings:row,now}),{code:'ALREADY_RESERVED'});
  for (const time of ['25:01','9:00','12:60','']) {
    assert.throws(()=>settings.changeDailyReviewTime({settings:row,time,now}),{code:'INVALID_REVIEW_TIME'});
  }
});

console.log('[check-f7] 1A reminder-sheet');

global.Component = (def) => { global.__lastComponent = def; };
require(path.join(ROOT, 'miniprogram/components/reminder-sheet/index.js'));
const sheetDef = global.__lastComponent;
const events = [];

function makeSheet(sheetSettings, visible = true) {
  const c = Object.create(sheetDef.methods);
  c.data = JSON.parse(JSON.stringify(sheetDef.data));
  c.properties = {
    visible,
    settings: sheetSettings,
    saving: false,
    showTest: true,
  };
  c.setData = function (patch) { Object.assign(this.data, patch); };
  c.triggerEvent = (name, detail) => events.push({ name, detail });

  const observer = sheetDef.observers && sheetDef.observers['visible, settings'];
  if (observer) observer.call(c, visible, sheetSettings);
  return c;
}

ok('弹窗保存合法设置时触发 save', () => {
  events.length = 0;
  const c = makeSheet({ enabled: true, times: times() });
  c.onSave();
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].name, 'save');
  assert.strictEqual(events[0].detail.enabled, true);
  assert.strictEqual(events[0].detail.times.length, 3);
});

ok('弹窗拦截非递增时间', () => {
  events.length = 0;
  const c = makeSheet({
    enabled: true,
    times: times([{ key: 'morning', time: '20:00' }]),
  });
  c.onSave();
  assert.strictEqual(events.length, 0);
  assert.ok(c.data.errorText.includes('早→午→晚'));
});

ok('弹窗拦截开启但三档全关', () => {
  events.length = 0;
  const c = makeSheet({
    enabled: true,
    times: times().map((t) => ({ ...t, enabled: false })),
  });
  c.onSave();
  assert.strictEqual(events.length, 0);
  assert.strictEqual(c.data.errorText, '至少开启一档');
});

ok('总开关关闭时档位开关不生效', () => {
  const c = makeSheet({ enabled: false, times: times() });
  c.onToggleSlot({ currentTarget: { dataset: { key: 'morning' } }, detail: { value: false } });
  assert.strictEqual(c.data.draftTimes[0].enabled, true);
});

ok('总开关开启时档位开关可切换', () => {
  const c = makeSheet({ enabled: true, times: times() });
  c.onToggleSlot({ currentTarget: { dataset: { key: 'morning' } }, detail: { value: false } });
  assert.strictEqual(c.data.draftTimes[0].enabled, false);
});

let lastSave = null;
if (!global.wx.cloud) global.wx.cloud = {};
global.wx.showToast = () => {};
global.Page = (def) => { global.__lastPage = def; };

ok('首页已移除旧首次提醒卡和三档写入', () => {
  const fs = require('fs');
  const wxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/home/index.wxml'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/home/index.js'), 'utf8');
  assert.strictEqual(wxml.includes('reminder-card'), false);
  assert.strictEqual(js.includes('loadReminderCard'), false);
  assert.strictEqual(js.includes("action: 'saveSettings'"), false);
});

ok('今日统计含逾期，明日排除未来日常，摘要不含原文', () => {
  const now = new Date('2026-12-22T15:59:59Z');
  const task = {status:'pending',kind:'oneoff',content:'私人事项'};
  const tasks = [
    {...task,planned_at:'2026-12-21T10:00:00Z'},
    {...task,planned_at:'2026-12-22T16:00:00Z'},
    {...task,kind:'routine',occurrence_date:'2026-12-23'},
    task
  ];
  assert.equal(review.selectDailyReviewContent({tasks,now}).summary,'今天 1 件，明天 1 件');
});

async function okAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

(async () => {
  console.log('[check-f7] P13 settings page');
  require(path.join(ROOT, 'miniprogram/pages/settings/index.js'));
  const settingsPageDef = global.__lastPage;
  function makeSettingsPage() {
    const p = Object.create(settingsPageDef);
    p.data = JSON.parse(JSON.stringify(settingsPageDef.data));
    p.setData = function (patch) { Object.assign(this.data, patch); };
    return p;
  }

  ok('我的页按 P13 清理旧入口并接入每日回看', () => {
    const fs = require('fs');
    const wxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/settings/index.wxml'), 'utf8');
    const js = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/settings/index.js'), 'utf8');
    assert.ok(wxml.includes('每日回看'));
    assert.ok(wxml.includes('daily-review-sheet'));
    assert.ok(wxml.includes('历史'));
    assert.ok(wxml.includes('场景管理'));
    assert.ok(!wxml.includes('提醒设置'));
    assert.ok(!wxml.includes('onGear'));
    assert.ok(js.includes('loadDailyReview'));
    assert.ok(!js.includes("action: 'getSettings'"));
    assert.ok(js.includes('/pages/scene-manage/index'));
  });

  await okAsync('我的页读取每日回看四态摘要，失败不伪装未预约', async () => {
    global.wx.cloud.callFunction = async (opts) => {
      assert.equal(opts.name, 'remind');
      assert.equal(opts.data.action, 'getDailyReviewSettings');
      return {result:{success:true,data:{settings:{time:'20:30'},state:'idle'}}};
    };
    const p = makeSettingsPage();
    await p.loadDailyReview();
    assert.equal(p.data.reviewSummary, '未预约');
    p.onReviewChanged({detail:{payload:{settings:{time:'20:30',next_at:new Date(Date.now()+3600000).toISOString()},state:'reserved'}}});
    assert.ok(p.data.reviewSummary.includes('已预约'));
    global.wx.cloud.callFunction = async () => ({result:{success:false,code:'INTERNAL'}});
    const failed = makeSettingsPage();
    await failed.loadDailyReview();
    assert.equal(failed.data.reviewSummary, '暂不可用');
  });

  console.log('[check-f7] P14 daily-review-sheet');
  require(path.join(ROOT, 'miniprogram/components/daily-review-sheet/index.js'));
  const reviewSheetDef = global.__lastComponent;
  function makeReviewSheet() {
    const events = [];
    const c = Object.create(reviewSheetDef.methods);
    c.data = JSON.parse(JSON.stringify(reviewSheetDef.data));
    c.properties = {visible:true};
    c.setData = function (patch) { Object.assign(this.data, patch); };
    c.triggerEvent = (name, detail) => events.push({name, detail});
    c._token = 0;
    c._events = events;
    c._client = {
      getSettings: async () => ({settings:{time:'20:30'},state:'idle'}),
      reserve: async () => ({ok:true,payload:{settings:{time:'20:30',next_at:new Date(Date.now()+3600000).toISOString()},state:'reserved'}}),
      changeTime: async (time) => ({ok:true,payload:{settings:{time,next_at:new Date(Date.now()+3600000).toISOString()},state:'reserved'}})
    };
    return c;
  }
  await okAsync('设置层展示未预约、预约成功与修改时间', async () => {
    const c = makeReviewSheet();
    await c.load();
    assert.equal(c.data.time, '20:30');
    assert.equal(c.data.info.statusText, '下一次回看未预约');
    assert.equal(c.data.info.canReserve, true);
    await c.onReserve();
    assert.ok(c.data.info.statusText.includes('已预约'));
    assert.ok(c._events.some(e => e.name === 'changed'));
    await c.onTimePicked({detail:{value:'21:00'}});
    assert.equal(c.data.time, '21:00');
    c.close();
    assert.ok(c._events.some(e => e.name === 'close'));
  });
  await okAsync('无设置返回默认时间，存储异常不伪装成未预约', async () => {
    const {options,db} = require('./fixtures/interaction').setup();
    const client = require('../cloudfunctions/remind/runtime').createReminder(options).main;
    const get = ()=>client({action:'getDailyReviewSettings'});
    assert.equal((await get()).data.settings.time,'20:30');
    const collection = db.collection.bind(db);
    db.collection = name=>{
      if (name==='daily_review_settings') throw Error('storage unavailable');
      return collection(name);
    };
    assert.equal((await get()).code,'INTERNAL');
  });

  console.log(`[check-f7] ${passed} passed`);
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
