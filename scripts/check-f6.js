/**
 * F6 待办详情 — 无头自测（切片 1）
 *
 * 覆盖：task-row 轻点/长按/滑动抑制、详情浮层展示态、F4/F5 打开与完成。
 * 运行：node scripts/check-f6.js
 */
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const events = [];

global.getApp = () => ({
  globalData: {
    presetScenes: [
      { id: 'work', name: '上班', icon: '💼' },
    ],
  },
});
global.Page = (options) => { global.__lastPage = options; };
global.Component = (options) => { global.__lastComponent = options; };
global.wx = {
  getStorageSync: () => 'list',
  setStorageSync: () => {},
  showToast: () => {},
  pageScrollTo: () => {},
  navigateBack: () => {},
  reLaunch: () => {},
  getSystemInfoSync: () => ({ statusBarHeight: 20, windowWidth: 375 }),
  cloud: { callFunction: async () => ({ result: { success: true } }) },
};

require(path.join(ROOT, 'miniprogram/components/task-row/index.js'));
const rowDef = global.__lastComponent;

require(path.join(ROOT, 'miniprogram/components/task-detail-sheet/index.js'));
const sheetDef = global.__lastComponent;

require(path.join(ROOT, 'miniprogram/pages/all-tasks/index.js'));
const allTasksDef = global.__lastPage;

require(path.join(ROOT, 'miniprogram/pages/scene-checklist/index.js'));
const sceneDef = global.__lastPage;

function makeRow() {
  const c = Object.create(rowDef.methods);
  c.data = JSON.parse(JSON.stringify(rowDef.data));
  c.properties = { task: { _id: 't1', content: 'T' }, disabled: false };
  c.setData = function (patch) { Object.assign(this.data, patch); };
  c.triggerEvent = (name, detail) => events.push({ name, detail });
  return c;
}

function makeSheet(task) {
  const c = Object.create(sheetDef.methods);
  c.data = JSON.parse(JSON.stringify(sheetDef.data));
  c.properties = { visible: true, task };
  c.setData = function (patch) { Object.assign(this.data, patch); };
  c.triggerEvent = (name, detail) => events.push({ name, detail });
  return c;
}

function makePage(def, overrides, pending) {
  const page = Object.create(def);
  page.data = Object.assign(JSON.parse(JSON.stringify(def.data)), overrides || {});
  page.setData = function (patch, cb) {
    Object.assign(this.data, patch);
    if (cb) cb.call(this);
  };
  page._rawPending = pending ? pending.slice() : [];
  page._unloaded = false;
  page._detailHintTimer = null;
  return page;
}

async function main() {
  // 1. task-row：轻点 → detail
  events.length = 0;
  const row1 = makeRow();
  row1.onTap();
  assert.deepStrictEqual(events, [{ name: 'detail', detail: { taskId: 't1' } }]);

  // 2. task-row：长按 → detail，且不重复触发 tap
  events.length = 0;
  const row2 = makeRow();
  row2.onLongPress();
  row2.onTap();
  assert.strictEqual(events.length, 1, '长按后 tap 应被抑制');
  assert.strictEqual(events[0].name, 'detail');
  clearTimeout(row2._suppressTimer);

  // 3. task-row：左滑后 tap 不打开详情
  events.length = 0;
  const row3 = makeRow();
  row3.onTouchStart({ touches: [{ clientX: 100, clientY: 100 }] });
  row3.onTouchMove({ touches: [{ clientX: 50, clientY: 100 }] });
  row3.onTouchEnd();
  row3.onTap();
  assert.strictEqual(events.length, 0, '滑动后 tap 不应打开详情');
  clearTimeout(row3._suppressTimer);

  // 4. 详情浮层：点卡 → complete（160ms 后）
  events.length = 0;
  const task = {
    _id: 't1',
    content: '取快递',
    iconEmoji: '📦',
    badgeText: '明天 15:00',
    sceneLabel: '🛒 购物',
  };
  const sheet = makeSheet(task);
  sheet.onCardTap();
  await sleep(200);
  assert.deepStrictEqual(events, [{ name: 'complete', detail: { taskId: 't1' } }]);

  // 5. 详情浮层：点遮罩 → close
  events.length = 0;
  const sheet2 = makeSheet(task);
  sheet2.onBackdrop();
  await sleep(200);
  assert.deepStrictEqual(events, [{ name: 'close', detail: {} }]);

  // 6. F5 打开/完成
  events.length = 0;
  const allPending = [{
    _id: 'a',
    content: 'A',
    status: 'pending',
    scene_id: 'work',
    icon_name: null,
    emoji: '📦',
    remind_at: null,
    created_at: new Date().toISOString(),
  }];
  const f5 = makePage(allTasksDef, {}, allPending);
  let completed = null;
  f5.onComplete = (e) => { completed = e; };

  f5.onOpenDetail({ detail: { taskId: 'a' } });
  assert.strictEqual(f5.data.detailVisible, true);
  assert.strictEqual(f5.data.detailTask.content, 'A');
  assert.strictEqual(f5.data.detailTask.sceneLabel, '💼 上班');

  f5.onDetailComplete({ detail: { taskId: 'a' } });
  assert.strictEqual(f5.data.detailVisible, false);
  assert.deepStrictEqual(completed, { detail: { taskId: 'a' } });

  // 7. F4 打开/完成
  const f4Pending = [{
    _id: 'b',
    content: 'B',
    iconName: null,
    iconEmoji: '📋',
    badgeText: '随时',
    sceneLabel: '随记',
  }];
  const f4 = makePage(sceneDef, { pending: f4Pending }, []);
  let f4Completed = null;
  f4.onComplete = (e) => { f4Completed = e; };

  f4.onOpenDetail({ detail: { taskId: 'b' } });
  assert.strictEqual(f4.data.detailVisible, true);
  assert.strictEqual(f4.data.detailTask.content, 'B');

  f4.onDetailComplete({ detail: { taskId: 'b' } });
  assert.strictEqual(f4.data.detailVisible, false);
  assert.deepStrictEqual(f4Completed, { detail: { taskId: 'b' } });

  clearTimeout(sheet._timer);
  clearTimeout(sheet2._timer);

  console.log('F6 checks passed: 入口手势、详情展示、完成回传');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
