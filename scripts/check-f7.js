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

console.log('[check-f7] 1B home card');

global.getApp = () => ({ globalData: { currentScene: null } });
global.Page = (def) => { global.__lastPage = def; };
require(path.join(ROOT, 'miniprogram/pages/home/index.js'));
const homeDef = global.__lastPage;

function makeHome() {
  const p = Object.create(homeDef);
  p.data = JSON.parse(JSON.stringify(homeDef.data));
  p.setData = function (patch) { Object.assign(this.data, patch); };
  return p;
}

let lastSave = null;
if (!global.wx.cloud) global.wx.cloud = {};
global.wx.showToast = () => {};
global.wx.cloud.callFunction = (opts) => {
  lastSave = opts && opts.data;
  return Promise.resolve({
    result: {
      success: true,
      settings: {
        enabled: lastSave ? lastSave.enabled : false,
        times: lastSave ? lastSave.times : times(),
        prompted_at: 'x',
      },
    },
  });
};

ok('首页开启提醒：接受后保存 enabled=true', () => {
  lastSave = null;
  global.wx.requestSubscribeMessage = (opts) => {
    opts.success({ [reminder.TEMPLATE_ID]: 'accept' });
  };
  const p = makeHome();
  p.onEnableReminder();
  assert.ok(lastSave);
  assert.strictEqual(lastSave.action, 'saveSettings');
  assert.strictEqual(lastSave.enabled, true);
  assert.strictEqual(lastSave.prompted, true);
  assert.strictEqual(lastSave.times.length, 3);
  assert.strictEqual(p.data.reminderCardVisible, false);
});

ok('首页开启提醒：拒绝后保存 enabled=false', () => {
  lastSave = null;
  global.wx.requestSubscribeMessage = (opts) => {
    opts.success({ [reminder.TEMPLATE_ID]: 'reject' });
  };
  const p = makeHome();
  p.onEnableReminder();
  assert.ok(lastSave);
  assert.strictEqual(lastSave.enabled, false);
  assert.strictEqual(lastSave.prompted, true);
  assert.strictEqual(p.data.reminderCardVisible, false);
});

ok('首页授权技术失败：不写 prompted，只本次隐藏', () => {
  lastSave = null;
  global.wx.requestSubscribeMessage = (opts) => {
    opts.fail(new Error('boom'));
  };
  const p = makeHome();
  p.data.reminderCardVisible = true;
  p.onEnableReminder();
  assert.strictEqual(lastSave, null);
  assert.strictEqual(p.data.reminderCardVisible, false);
  assert.strictEqual(p._reminderCardFailed, true);
});

ok('首页以后再说：写 prompted 并隐藏卡片', () => {
  lastSave = null;
  const p = makeHome();
  p.data.reminderCardVisible = true;
  p.onDismissReminder();
  assert.ok(lastSave);
  assert.strictEqual(lastSave.enabled, false);
  assert.strictEqual(lastSave.prompted, true);
  assert.strictEqual(p.data.reminderCardVisible, false);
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
  console.log('[check-f7] 1A settings page');

  require(path.join(ROOT, 'miniprogram/pages/settings/index.js'));
  const settingsPageDef = global.__lastPage;

  function makeSettingsPage(current) {
    const p = Object.create(settingsPageDef);
    p.data = JSON.parse(JSON.stringify(settingsPageDef.data));
    p.data.settings = current;
    p.data.sheetVisible = true;
    p.setData = function (patch) { Object.assign(this.data, patch); };
    return p;
  }

  let requestCalled = false;
  global.wx.cloud.callFunction = (opts) => {
    lastSave = opts && opts.data;
    return Promise.resolve({
      result: {
        success: true,
        settings: {
          enabled: lastSave ? lastSave.enabled : false,
          times: lastSave ? lastSave.times : times(),
          prompted_at: lastSave && lastSave.prompted ? 'x' : null,
        },
      },
    });
  };

  await okAsync('我的页：关闭总开关保存不写 prompted', () => {
    lastSave = null;
    requestCalled = false;
    const p = makeSettingsPage({ enabled: true, times: times() });
    p.onSheetSave({ detail: { enabled: false, times: times() } });
    assert.strictEqual(requestCalled, false);
    assert.ok(lastSave);
    assert.strictEqual(lastSave.enabled, false);
    assert.strictEqual(lastSave.prompted, false);
  });

  await okAsync('我的页：接受授权保存 enabled=true / prompted=true', () => {
    lastSave = null;
    requestCalled = false;
    global.wx.requestSubscribeMessage = (opts) => {
      requestCalled = true;
      opts.success({ [reminder.TEMPLATE_ID]: 'accept' });
    };
    const p = makeSettingsPage({ enabled: false, times: times() });
    p.onSheetSave({ detail: { enabled: true, times: times() } });
    assert.strictEqual(requestCalled, true);
    assert.ok(lastSave);
    assert.strictEqual(lastSave.enabled, true);
    assert.strictEqual(lastSave.prompted, true);
  });

  await okAsync('我的页：拒绝授权不开启、不写 prompted', () => {
    lastSave = null;
    global.wx.requestSubscribeMessage = (opts) => {
      opts.success({ [reminder.TEMPLATE_ID]: 'reject' });
    };
    const p = makeSettingsPage({ enabled: false, times: times() });
    p.onSheetSave({ detail: { enabled: true, times: times() } });
    assert.ok(lastSave);
    assert.strictEqual(lastSave.enabled, false);
    assert.strictEqual(lastSave.prompted, false);
  });

  await okAsync('我的页：requestSubscribeMessage 技术失败不保存、弹窗不关', () => {
    lastSave = null;
    global.wx.requestSubscribeMessage = (opts) => {
      opts.fail(new Error('boom'));
    };
    const p = makeSettingsPage({ enabled: false, times: times() });
    p.onSheetSave({ detail: { enabled: true, times: times() } });
    assert.strictEqual(lastSave, null);
    assert.strictEqual(p.data.sheetVisible, true);
    assert.strictEqual(p.data.saving, false);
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

  console.log('[check-f7] 1B home load race');

  await okAsync('旧的 getSettings 不覆盖已点“以后再说”的状态', async () => {
    storage = {};
    let resolveGet = null;
    global.wx.cloud.callFunction = (opts) => {
      if (opts.data.action === 'getSettings') {
        return new Promise((resolve) => { resolveGet = resolve; });
      }
      lastSave = opts.data;
      return Promise.resolve({ result: { success: true } });
    };

    const p = makeHome();
    p.loadReminderCard();
    p.onDismissReminder();

    resolveGet({
      result: {
        success: true,
        enabled: false,
        prompted_at: null,
        times: times(),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.strictEqual(p.data.reminderCardVisible, false);
  });

  console.log(`[check-f7] ${passed} passed`);
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
