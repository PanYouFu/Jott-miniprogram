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
const time = require(path.join(ROOT, 'miniprogram/utils/time.js'));

const events = [];
const cloudActions = [];
const redirects = [];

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
  showModal: (opts) => {
    if (opts && opts.success) opts.success({ confirm: true });
  },
  pageScrollTo: () => {},
  navigateBack: () => {},
  reLaunch: () => {},
  redirectTo: (opts) => { redirects.push(opts && opts.url); },
  getSystemInfoSync: () => ({ statusBarHeight: 20, windowWidth: 375 }),
  cloud: {
    callFunction: async (opts) => {
      const data = (opts && opts.data) || {};
      cloudActions.push(data.action);
      return { result: { success: true } };
    },
  },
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
  c.properties = {
    visible: true,
    task,
    canEdit: true,
    canDelete: true,
    saving: false,
  };
  c.setData = function (patch) { Object.assign(this.data, patch); };
  c.triggerEvent = (name, detail) => events.push({ name, detail });

  const observer = sheetDef.observers && sheetDef.observers['visible, task'];
  if (observer) observer.call(c, true, task);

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
  page._rawDone = [];
  page._unloaded = false;
  page._detailHintTimer = null;
  page._queue = {
    set: () => {},
    flush: () => Promise.resolve(),
    whenIdle: async () => true,
    hasPending: () => false,
    dispose: () => Promise.resolve(),
  };
  page._closing = new Set();
  page._closedLists = new Set();
  page._armed = new Map();
  page._closed = false;
  page._backing = false;
  return page;
}

const rawTask = (id, listId) => ({
  _id: id,
  content: id,
  list_id: listId,
  scene_id: null,
  status: 'pending',
  remind_at: null,
  created_at: new Date().toISOString(),
});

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

  const f5 = makePage(allTasksDef);
  f5.onDetail({detail:{taskId:'a'}});
  assert.equal(f5.data.detailTaskId,'a');
  assert(f5.data.detailVisible);
  let completed,refreshes=0;
  f5._completion={accept:data=>{completed=data;}};
  f5.refresh=()=>{refreshes++;};
  f5.onDetailCompleted({detail:{taskId:'a',completionId:'ok'}});
  assert.equal(completed.completionId,'ok');
  assert(!f5.data.detailVisible);
  assert.equal(refreshes,1);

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

  // 8. 时间工具
  const built = time.buildLocalDateTime('2026-11-25', '15:30');
  const builtDate = new Date(built);
  assert.strictEqual(builtDate.getHours(), 15);
  assert.strictEqual(builtDate.getMinutes(), 30);
  assert.strictEqual(time.toDateInput(built), '2026-11-25');
  assert.strictEqual(time.toTimeInput(built), '15:30');
  const allDay = new Date(time.buildLocalDateTime('2026-11-25', ''));
  assert.strictEqual(allDay.getHours(), 0);
  assert.strictEqual(allDay.getMinutes(), 0);
  assert.strictEqual(time.buildLocalDateTime('', '15:30'), null);

  // 9. 组件编辑：改内容、清空时间、保存
  events.length = 0;
  const editTask = {
    _id: 't1',
    content: '取快递',
    iconEmoji: '📦',
    badgeText: '明天 15:00',
    sceneLabel: '🛒 购物',
    remind_at: time.buildLocalDateTime('2026-11-25', '15:30'),
  };
  const editSheet = makeSheet(editTask);
  editSheet.onEdit();
  assert.strictEqual(editSheet.data.mode, 'edit');
  editSheet.onContentInput({ detail: { value: '取两个快递' } });
  editSheet.onClearTime();
  assert.strictEqual(editSheet.data.hasTime, false);
  editSheet.onSave();
  assert.deepStrictEqual(events, [{
    name: 'save',
    detail: { taskId: 't1', content: '取两个快递', remindAt: null },
  }]);

  // 10. 组件编辑：空内容不保存
  events.length = 0;
  const emptySheet = makeSheet(editTask);
  emptySheet.onEdit();
  emptySheet.onContentInput({ detail: { value: '   ' } });
  emptySheet.onSave();
  assert.strictEqual(events.length, 0);
  assert.strictEqual(emptySheet.data.errorText, '写点什么');

  f5.onDetail({detail:{taskId:'a'}});
  f5.onChange();
  assert(!f5.data.detailVisible);
  assert.equal(refreshes,2);

  // 12. F4 保存：timeLabel 更新
  const f4SavePending = [{
    _id: 'b',
    content: 'B',
    status: 'pending',
    remind_at: null,
    timeLabel: null,
    iconName: null,
    iconEmoji: '📋',
  }];
  const f4Save = makePage(sceneDef, { detailVisible: true, pending: f4SavePending }, []);
  f4Save.onDetailSave({
    detail: {
      taskId: 'b',
      content: 'B2',
      remindAt: time.buildLocalDateTime('2026-11-26', '15:30'),
    },
  });
  await sleep(20);
  assert.strictEqual(f4Save.data.pending[0].content, 'B2');
  assert.ok(f4Save.data.pending[0].timeLabel);
  assert.strictEqual(f4Save.data.detailVisible, false);

  // 13. 组件删除事件
  events.length = 0;
  const delSheet = makeSheet(task);
  delSheet.onDelete();
  assert.deepStrictEqual(events, [{
    name: 'delete',
    detail: { taskId: 't1' },
  }]);

  // 16. F4 删除最后一项：关清单 + 回空
  redirects.length = 0;
  const f4Del = makePage(sceneDef, {
    detailVisible: true,
    listId: 'L3',
    pending: [{
      ...rawTask('d', 'L3'),
      iconName: null,
      iconEmoji: '📋',
      timeLabel: null,
    }],
  }, []);
  const beforeF4 = cloudActions.length;
  f4Del.onDetailDelete({ detail: { taskId: 'd' } });
  await sleep(40);
  assert.strictEqual(f4Del.data.pending.length, 0);
  assert.ok(cloudActions.slice(beforeF4).includes('deleteTask'));
  assert.ok(cloudActions.slice(beforeF4).includes('closeList'));
  assert.ok(redirects.some((url) => url && url.indexOf('scene-empty') >= 0));

  clearTimeout(sheet._timer);
  clearTimeout(sheet2._timer);

  console.log('F6 checks passed: 入口手势、详情展示、完成回传、编辑保存、删除关闭');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
