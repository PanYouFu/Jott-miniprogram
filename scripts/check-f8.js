/**
 * F8 历史记录 — 无头自测
 *
 * 运行：node scripts/check-f8.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const history = require(path.join(ROOT, 'cloudfunctions/taskCrud/history.js'));
const clientHistory = require(path.join(ROOT, 'miniprogram/utils/history.js'));

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

async function okAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function waitAsync() {
  return new Promise((resolve) => setImmediate(resolve));
}

function iso(value) {
  return value.toISOString();
}

console.log('[check-f8] history window');

ok('2026-11-30 的 7 天窗口和自然月边界正确', () => {
  const window = history.historyWindow(new Date('2026-11-30T10:00:00+08:00'));
  assert.strictEqual(iso(window.cutoff), '2026-11-22T16:00:00.000Z');
  assert.strictEqual(iso(window.currentMonthStart), '2026-10-31T16:00:00.000Z');
  assert.strictEqual(iso(window.previousMonthStart), '2026-09-30T16:00:00.000Z');
});

ok('完成时间刚好满 7 天时包含，晚 1ms 时排除', () => {
  const now = new Date('2026-11-30T10:00:00+08:00');
  const cutoff = history.historyWindow(now).cutoff;
  assert.strictEqual(history.isHistoryEligible(cutoff, now), true);
  assert.strictEqual(
    history.isHistoryEligible(new Date(cutoff.getTime() + 1), now),
    false
  );
});

ok('跨年月份边界正确', () => {
  const window = history.historyWindow(new Date('2027-01-03T00:00:00+08:00'));
  assert.strictEqual(iso(window.currentMonthStart), '2026-12-31T16:00:00.000Z');
  assert.strictEqual(iso(window.previousMonthStart), '2026-11-30T16:00:00.000Z');
});

ok('非法 now 抛错', () => {
  assert.throws(() => history.historyWindow('not-a-date'), /now 非法/);
});

console.log('[check-f8] pagination');

ok('默认 limit=30、skip=0', () => {
  assert.deepStrictEqual(history.safePagination(), { limit: 30, skip: 0 });
});

ok('limit 超上限截断，非法值回默认', () => {
  assert.strictEqual(history.safePagination({ limit: 100 }).limit, 50);
  assert.strictEqual(history.safePagination({ limit: 0 }).limit, 30);
  assert.strictEqual(history.safePagination({ limit: 'bad' }).limit, 30);
});

ok('skip 向下取整，负值回 0', () => {
  assert.strictEqual(history.safePagination({ skip: 12.9 }).skip, 12);
  assert.strictEqual(history.safePagination({ skip: -4 }).skip, 0);
});

console.log('[check-f8] record projection');

ok('只保留客户端需要的字段', () => {
  const record = {
    _id: 'task-1',
    _openid: 'openid',
    content: '取快递',
    scene_id: 'shop',
    completed_at: new Date('2026-11-23T01:00:00.000Z'),
    list_id: 'list-1',
    status: 'done',
    created_at: new Date('2026-11-20T00:00:00.000Z'),
  };

  assert.deepStrictEqual(
    history.projectRecord(record),
    {
      _id: 'task-1',
      content: '取快递',
      scene_id: 'shop',
      completed_at: new Date('2026-11-23T01:00:00.000Z'),
      list_id: 'list-1',
    }
  );
});

ok('无 _id 或非法 completed_at 返回 null', () => {
  assert.strictEqual(history.projectRecord({ content: 'x' }), null);
  assert.strictEqual(
    history.projectRecord({ _id: 'x', completed_at: 'bad' }),
    null
  );
});

ok('空场景与空清单归为 null', () => {
  const record = history.projectRecord({
    _id: 'task-2',
    content: '买牛奶',
    completed_at: new Date(),
  });
  assert.strictEqual(record.scene_id, null);
  assert.strictEqual(record.list_id, null);
});

console.log('[check-f8] client grouping');

const SCENES = [
  { id: 'goout', name: '出门' },
  { id: 'work', name: '上班' },
  { id: 'shop', name: '购物' },
];

function viewRecord(id, completedAt, sceneId = null) {
  return clientHistory.normalizeHistoryRecord({
    _id: id,
    content: `事项-${id}`,
    scene_id: sceneId,
    completed_at: completedAt,
  }, { scenes: SCENES });
}

ok('按 UTC+8 自然月分成本月、上月、更早', () => {
  const now = new Date('2026-11-30T10:00:00+08:00');
  const records = [
    viewRecord('current', '2026-11-23T01:00:00.000Z', 'shop'),
    viewRecord('previous', '2026-10-18T01:00:00.000Z', 'goout'),
    viewRecord('earlier', '2026-09-18T01:00:00.000Z'),
  ];
  const groups = clientHistory.groupHistory(records, null, now);

  assert.deepStrictEqual(groups.map((group) => group.key), ['current', 'previous', 'earlier']);
  assert.deepStrictEqual(groups.map((group) => group.label), ['本月归档', '上月归档', '更早']);
  assert.deepStrictEqual(groups.map((group) => group.count), [1, 1, 1]);
});

ok('跨年分组正确', () => {
  const now = new Date('2027-01-03T10:00:00+08:00');
  const groups = clientHistory.groupHistory([
    viewRecord('current', '2027-01-01T01:00:00.000Z'),
    viewRecord('previous', '2026-12-20T01:00:00.000Z'),
    viewRecord('earlier', '2026-11-20T01:00:00.000Z'),
  ], null, now);
  assert.deepStrictEqual(groups.map((group) => group.key), ['current', 'previous', 'earlier']);
});

ok('counts 优先，缺失时回退已加载条数', () => {
  const now = new Date('2026-11-30T10:00:00+08:00');
  const records = [
    viewRecord('a', '2026-11-23T01:00:00.000Z'),
    viewRecord('b', '2026-11-24T01:00:00.000Z'),
  ];
  const withCounts = clientHistory.groupHistory(records, {
    currentMonth: 18,
    previousMonth: 0,
    earlier: 0,
  }, now);
  const withoutCounts = clientHistory.groupHistory(records, null, now);
  assert.strictEqual(withCounts[0].count, 18);
  assert.strictEqual(withoutCounts[0].count, 2);
});

ok('两页合并按 _id 去重并保持完成时间倒序', () => {
  const first = [
    viewRecord('a', '2026-11-23T01:00:00.000Z'),
    viewRecord('b', '2026-11-22T01:00:00.000Z'),
  ];
  const second = [
    viewRecord('b', '2026-11-22T01:00:00.000Z'),
    viewRecord('c', '2026-11-21T01:00:00.000Z'),
  ];
  const merged = clientHistory.mergeHistoryPage(first, second);
  assert.deepStrictEqual(merged.map((item) => item._id), ['a', 'b', 'c']);
});

ok('完成日期和场景标签正确', () => {
  const record = viewRecord('a', '2026-11-23T01:00:00.000Z', 'shop');
  assert.strictEqual(record.dateLabel, '11月23日');
  assert.strictEqual(record.sceneLabel, '购物');
  assert.strictEqual(clientHistory.sceneLabel(null, SCENES), '记一下');
  assert.strictEqual(clientHistory.sceneLabel('unknown', SCENES), '记一下');
});

async function runPageChecks() {
  console.log('[check-f8] history page');

  global.getApp = () => ({ globalData: { presetScenes: SCENES } });
  global.getCurrentPages = () => [{ route: 'pages/history/index' }];
  global.Page = (definition) => { global.__lastPage = definition; };
  global.wx = {
    getSystemInfoSync: () => ({ statusBarHeight: 24 }),
    reLaunch: () => {},
    cloud: { callFunction: null },
  };

  require(path.join(ROOT, 'miniprogram/pages/history/index.js'));
  const historyPageDefinition = global.__lastPage;

  function makePage(definition) {
    const page = Object.create(definition);
    page.data = JSON.parse(JSON.stringify(definition.data));
    page.setData = function (patch) { Object.assign(this.data, patch); };
    return page;
  }

  await okAsync('首屏加载后生成分组和分页状态', async () => {
    global.wx.cloud.callFunction = () => Promise.resolve({
      result: {
        success: true,
        records: [
          {
            _id: 'a',
            content: '取快递',
            scene_id: 'shop',
            completed_at: '2026-11-23T01:00:00.000Z',
          },
        ],
        hasMore: false,
        nextSkip: 1,
        counts: { currentMonth: 17, previousMonth: 17, earlier: 0 },
      },
    });

    const page = makePage(historyPageDefinition);
    page.onLoad();
    await waitAsync();

    assert.strictEqual(page.data.loading, false);
    assert.strictEqual(page.data.empty, false);
    assert.strictEqual(page.data.hasMore, false);
    assert.strictEqual(page.data.groups.length, 1);
    assert.strictEqual(page.data.groups[0].count, 17);
  });

  await okAsync('首屏空结果只进入空状态', async () => {
    global.wx.cloud.callFunction = () => Promise.resolve({
      result: {
        success: true,
        records: [],
        hasMore: false,
        nextSkip: 0,
        counts: { currentMonth: 0, previousMonth: 0, earlier: 0 },
      },
    });

    const page = makePage(historyPageDefinition);
    page.onLoad();
    await waitAsync();
    assert.strictEqual(page.data.empty, true);
    assert.deepStrictEqual(page.data.groups, []);
  });

  console.log('[check-f8] settings entry');

  global.Page = (definition) => { global.__lastPage = definition; };
  global.wx.navigateTo = (options) => { global.__navigateTo = options; };
  global.wx.getMenuButtonBoundingClientRect = () => ({ left: 280, height: 32, top: 26 });
  global.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } });
  global.wx.getStorageSync = () => null;
  global.wx.setStorageSync = () => {};

  require(path.join(ROOT, 'miniprogram/pages/settings/index.js'));
  const settingsPageDefinition = global.__lastPage;

  ok('“我的”页历史入口跳转正确', () => {
    const page = makePage(settingsPageDefinition);
    page.onOpenHistory();
    assert.deepStrictEqual(global.__navigateTo, { url: '/pages/history/index' });
  });

  ok('历史行不使用 ellipsis 截断内容', () => {
    const wxss = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/history/index.wxss'),
      'utf8'
    );
    const wxml = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/history/index.wxml'),
      'utf8'
    );
    assert.strictEqual(wxss.includes('text-overflow: ellipsis'), false);
    assert.ok(wxss.includes('overflow-wrap: anywhere'));
    assert.strictEqual(wxss.includes('color: var(--color-text-muted)'), false);
    assert.ok(wxml.includes('aria-label="返回"'));
  });
}

runPageChecks()
  .then(() => console.log(`[check-f8] ${passed} passed`))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
