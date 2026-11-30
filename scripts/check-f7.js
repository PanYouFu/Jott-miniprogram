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
const settings = require(path.join(ROOT, 'cloudfunctions/remind/settings.js'));
const logic = require(path.join(ROOT, 'cloudfunctions/remind/logic.js'));
const prompt = require(path.join(ROOT, 'cloudfunctions/remind/prompt.js'));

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

console.log('[check-f7] 1A cloud settings');

ok('validatePayload 接受合法设置', () => {
  assert.strictEqual(settings.validatePayload({ enabled: true, times: times() }).ok, true);
});

ok('validatePayload 拒绝开启但三档全关', () => {
  const allOff = times().map((t) => ({ ...t, enabled: false }));
  const result = settings.validatePayload({ enabled: true, times: allOff });
  assert.strictEqual(result.ok, false);
  assert.ok(result.error.includes('至少开启一档'));
});

ok('validatePayload 允许关闭总开关 + 三档全关', () => {
  const allOff = times().map((t) => ({ ...t, enabled: false }));
  assert.strictEqual(settings.validatePayload({ enabled: false, times: allOff }).ok, true);
});

ok('validatePayload 拒绝非递增 / 非法格式', () => {
  assert.strictEqual(
    settings.validatePayload({
      enabled: true,
      times: times([{ key: 'morning', time: '20:00' }]),
    }).ok,
    false
  );
  assert.strictEqual(
    settings.validatePayload({
      enabled: true,
      times: times([{ key: 'noon', time: '9:30' }]),
    }).ok,
    false
  );
});

ok('normalizeSettings 在没有记录时回默认', () => {
  const normalized = settings.normalizeSettings({ exists: false });
  assert.strictEqual(normalized.exists, false);
  assert.strictEqual(normalized.enabled, false);
  assert.strictEqual(normalized.times[0].time, '08:30');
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

console.log('[check-f7] 2 logic');

ok('shouldSendSlot 命中 5 分钟窗口，跨午夜安全', () => {
  const t = times();
  assert.strictEqual(logic.shouldSendSlot(t, 'morning', 510), true); // 08:30
  assert.strictEqual(logic.shouldSendSlot(t, 'morning', 515), true); // 08:35
  assert.strictEqual(logic.shouldSendSlot(t, 'morning', 516), false);

  const disabled = times().map((x) => (x.key === 'morning' ? { ...x, enabled: false } : x));
  assert.strictEqual(logic.shouldSendSlot(disabled, 'morning', 510), false);

  const late = times([{ key: 'evening', time: '23:58' }]);
  assert.strictEqual(logic.shouldSendSlot(late, 'evening', 2), true); // 00:02
});

ok('resolveSlotDate 跨午夜归属前一天', () => {
  assert.strictEqual(logic.resolveSlotDate('2026-11-27', '23:58', 2), '2026-11-26');
  assert.strictEqual(logic.resolveSlotDate('2026-11-27', '23:58', 1438), '2026-11-27');
  assert.strictEqual(logic.resolveSlotDate('2026-11-27', '00:05', 5), '2026-11-27');
});

ok('pickWindowTasks 早报收过期/窗口内/无时间，午晚不收无时间', () => {
  const dateStr = '2026-11-26';
  const task = (id, content, remind) => ({
    _id: id,
    content,
    remind_at: remind,
    created_at: '2026-11-25T00:00:00.000Z',
  });

  const tasks = [
    task('overdue', '过期事项', '2026-11-25T23:00:00.000Z'), // 07:00
    task('m10', '十点会', '2026-11-26T02:00:00.000Z'), // 10:00
    task('b1330', '十三点半', '2026-11-26T05:30:00.000Z'), // 13:30
    task('n14', '下午事', '2026-11-26T06:00:00.000Z'), // 14:00
    task('b2030', '二十点半', '2026-11-26T12:30:00.000Z'), // 20:30
    task('e21', '晚上事', '2026-11-26T13:00:00.000Z'), // 21:00
    task('next8', '次日八点', '2026-11-27T00:00:00.000Z'), // 次日 08:00
    task('none', '无时间事', null),
  ];

  const morning = logic.pickWindowTasks(tasks, times(), 'morning', dateStr).map((t) => t._id);
  assert.deepStrictEqual(morning, ['overdue', 'm10', 'none']);

  const noon = logic.pickWindowTasks(tasks, times(), 'noon', dateStr).map((t) => t._id);
  assert.deepStrictEqual(noon, ['b1330', 'n14']);

  const evening = logic.pickWindowTasks(tasks, times(), 'evening', dateStr).map((t) => t._id);
  assert.deepStrictEqual(evening, ['b2030', 'e21', 'next8']);
});

ok('ruleSummary 兜底文案符合示例', () => {
  const noTime = [
    { content: '钥匙' },
    { content: '手机' },
    { content: '耳机' },
  ];
  assert.strictEqual(logic.ruleSummary(noTime, 'morning'), '上午3件：钥匙、手机、耳机');

  const timed = [{ content: '评审会', remind_at: '2026-11-26T02:00:00.000Z' }];
  assert.strictEqual(logic.ruleSummary(timed, 'morning'), '10点评审会');
  assert.ok(Array.from(logic.ruleSummary(timed, 'morning')).length <= 20);
});

ok('formatDate4 / logId / prompt', () => {
  assert.strictEqual(logic.formatDate4('2026-11-26', '08:30'), '2026年11月26日 08:30');
  assert.strictEqual(logic.logId('2026-11-26', 'morning', 'o1'), '2026-11-26_morning_o1');
  assert.ok(logic.parseHHmm('08:30') === 510);

  const text = prompt.buildSummaryPrompt(
    [{ content: '评审会', remind_at: '2026-11-26T02:00:00.000Z' }],
    'morning'
  );
  assert.ok(text.includes('不超过 20'));
  assert.ok(text.includes('评审会'));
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

  console.log('[check-f7] cloud loadSettings');

  function fakeDb(resultOrError) {
    return {
      collection: () => ({
        where: () => ({
          limit: () => ({
            get: async () => {
              if (resultOrError instanceof Error) throw resultOrError;
              return resultOrError;
            },
          }),
        }),
      }),
    };
  }

  await okAsync('设置不存在时返回默认值，不误报错', async () => {
    const loaded = await settings.loadSettings(fakeDb({ data: [] }), 'openid');
    assert.strictEqual(loaded.exists, false);
    assert.strictEqual(loaded.enabled, false);
    assert.strictEqual(loaded.times[0].time, '08:30');
  });

  await okAsync('集合不存在时抛出可读错误', async () => {
    const err = new Error('collection not exists');
    err.errCode = -502005;
    let caught = null;
    try {
      await settings.loadSettings(fakeDb(err), 'openid');
    } catch (e) {
      caught = e;
    }
    assert.ok(caught);
    assert.ok(caught.message.includes('创建集合'));
    assert.strictEqual(caught.code, 'COLLECTION_NOT_EXIST');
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
