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

const raw=(_id,completed_at,sceneLabel=null)=>({_id,content:'事项'+_id,kind:'oneoff',status:'done',completed_at,sceneLabel});
const records=[
  raw('a','2026-12-31T16:00:00Z','合并后场景'),
  raw('b','2026-12-31T15:59:59Z'),
  raw('c','2026-10-30T12:00:00Z','已删除场景')
];
ok('按 UTC+8 跨年分月，使用服务端场景名和删除快照',()=>{
  const rows=records.map(clientHistory.normalizeHistoryRecord);
  const groups=clientHistory.groupHistory(rows,new Date('2027-01-03T00:00:00Z'));
  assert.deepStrictEqual(groups.map(g=>g.label),['本月','上月','2026 年 10 月']);
  assert.equal(rows[0].dateLabel,'1月1日');
  assert.deepStrictEqual(rows.map(r=>r.sceneLabel),['合并后场景','','已删除场景']);
  assert.equal(clientHistory.normalizeHistoryRecord({...records[0],kind:'routine'}),null);
});
ok('同月跨页去重，完成时间相同保留服务端 ID 顺序',()=>{
  const rows=['c','b','a'].map(id=>clientHistory.normalizeHistoryRecord(raw(id,'2026-12-20T04:00:00Z')));
  const merged=clientHistory.mergeHistoryPage(rows.slice(0,2),rows.slice(1));
  const groups=clientHistory.groupHistory(merged,new Date('2026-12-22T00:00:00Z'));
  assert.equal(groups.length,1);
  assert.deepStrictEqual(groups[0].items.map(r=>r._id),['c','b','a']);
});

async function runPageChecks() {
  console.log('[check-f8] history page');

  global.getApp = () => ({ globalData: { currentUser:{uid:'test'} } });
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

  const page=makePage(historyPageDefinition);
  page.onLoad();
  const response=(records,hasMore=false,nextSkip=records.length,revision=1)=>({
    result:{success:true,data:{records,hasMore,nextSkip,revision}}
  });
  await okAsync('历史从 data 读记录，失败保留首屏，续页去重',async()=>{
    let fail=true;
    wx.cloud.callFunction=async({data})=>{
      assert.equal(data.action,'getHistory');
      if (!data.skip) return response(records.slice(0,2),true);
      assert.equal(data.skip,2);
      if(fail) throw Error('offline');
      return response(records.slice(1),false,3);
    };
    await page.onShow();
    assert(page.data.hasMore && !page.data.empty);
    await page.onReachBottom();
    assert(page.data.loadMoreError && page.data.groups.length===2);
    fail=false;
    await page.onLoadMoreTap();
    assert.deepStrictEqual(page.data.groups.flatMap(g=>g.items.map(t=>t._id)),['a','b','c']);
    assert(!page.data.hasMore);
  });
  await okAsync('版本变化重取首屏，空结果与失败分开',async()=>{
    const calls=[];
    wx.cloud.callFunction=async({data})=>{
      calls.push(data.skip);
      return calls.length===1?response(records,true):response([],false,0,2);
    };
    await page.onShow();await page.onReachBottom();
    assert.deepStrictEqual(calls,[0,3,0]);
    assert(page.data.empty && !page.data.loadError);
    wx.cloud.callFunction=async()=>({result:{success:false,code:'INTERNAL'}});
    await page.onShow();
    assert(page.data.loadError && !page.data.empty);
  });
  await okAsync('离页后响应失效',async()=>{
    let resolve;
    wx.cloud.callFunction=()=>new Promise(r=>{resolve=r;});
    const loading=page.onShow();page.onHide();resolve(response(records));await loading;
    assert.deepStrictEqual(page.data.groups,[]);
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
