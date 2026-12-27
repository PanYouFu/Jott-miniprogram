'use strict';
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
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

(async () => {
  global.wx = { showToast: () => {}, cloud: {} };
  global.Page = (def) => { global.__lastPage = def; };
  global.Component = (def) => { global.__lastComponent = def; };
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
    assert.ok(!wxml.includes('场景管理'));
    assert.ok(!wxml.includes('提醒设置'));
    assert.ok(!wxml.includes('onGear'));
    assert.ok(js.includes('loadDailyReview'));
    assert.ok(!js.includes("action: 'getSettings'"));
    assert.ok(!js.includes('/pages/scene-manage/index'));
  });

  await okAsync('我的页读取每日回看状态摘要，失败不伪装未预约', async () => {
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
    p.onReviewChanged({detail:{payload:{settings:{time:'20:30'},state:'unknown'}}});
    assert.equal(p.data.reviewSummary,'送达待确认');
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
      changeTime: async (time) => ({ok:true,payload:{settings:{time,next_at:new Date(Date.now()+3600000).toISOString()},state:'reserved'}}),
      resolveUnknown: async received => ({ok:true,payload:{settings:{time:'20:30'},state:received?'sent':'failed'}})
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
  await okAsync('发送结果待确认时可确认收到或未收到，期间不改时和重复预约', async () => {
    const fs = require('fs');
    const wxml = fs.readFileSync(path.join(ROOT, 'miniprogram/components/daily-review-sheet/index.wxml'), 'utf8');
    assert.ok(wxml.includes('onResolveReceived') && wxml.includes('onResolveMissed'));
    assert.ok(wxml.includes('disabled="{{saving || info.needsCheck}}"'));
    const c = makeReviewSheet();
    c._apply({settings:{time:'20:30'},state:'unknown'});
    assert.equal(c.data.info.summary,'送达待确认');
    assert.equal(c.data.info.canReserve,false);
    assert.equal(c.data.info.canEditTime,false);
    await c.onResolveReceived();
    assert.equal(c.data.info.state,'sent');
    c._apply({settings:{time:'20:30'},state:'unknown'});
    await c.onResolveMissed();
    assert.equal(c.data.info.state,'failed');
    assert.equal(c.data.info.canReserve,true);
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
