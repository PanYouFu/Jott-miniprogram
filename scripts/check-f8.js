/**
 * F8 历史记录 — 无头自测
 *
 * 运行：node scripts/check-f8.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const history = require(path.join(ROOT, 'cloudfunctions/taskCrud/task-views.js'));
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

ok('历史按完成时间和同毫秒 ID 倒序，排除日常和当前撤销目标', () => {
  const at = new Date('2026-12-22T10:00:00Z');
  const task = {_id:'a',uid:'u',kind:'oneoff',completed_at:at,status:'done'};
  const rows = [task,{...task,_id:'b'},{...task,_id:'c',kind:'routine'},
    {...task,_id:'d',completed_at:new Date(+at-1)},{...task,_id:'e',status:'pending'}];
  const read = options=>history.getHistoryView(rows,[],at,options);
  assert.deepStrictEqual(read({undoTaskId:'b'}).records.map(t=>t._id),['a','d']);
  assert.deepStrictEqual(read({}).records.map(t=>t._id),['b','a','d']);
  const first = read({limit:2});
  assert(first.hasMore);
  assert.equal(read({skip:first.nextSkip}).records[0]._id,'d');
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
