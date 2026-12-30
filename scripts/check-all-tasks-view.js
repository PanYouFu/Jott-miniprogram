'use strict';
const assert=require('assert/strict');
const {setup,UID_A,UID_B,OPENID_B}=require('./fixtures/interaction');
const {createView}=require('../miniprogram/utils/all-tasks-view');

(async()=>{
  const view=createView();
  const part=(ids,nextCursor)=>({groups:[{key:'today',label:'今天',stats:{done:1,total:4,text:'1/4'},
    items:ids.map(_id=>({_id}))}],revision:1,nextCursor});
  view.append(part(['a','b'],'next'));
  view.append(part(['b','c'],null));
  assert.equal(view.select().items.length,3);
  assert.equal(view.select().count,'1/4');
  assert.throws(()=>view.append(part([],'next')));
  const f=setup(),app={globalData:{currentUser:{uid:UID_A}}};
  let call=f.task(),def,readCount=0;
  const realNow=Date.now;
  Date.now=()=>+f.now();
  const storage=new Map();
  const invoke=async({data})=>{
    if (data.action==='getAllView') readCount++;
    return {result:await call(data)};
  };
  global.getApp=()=>app;
  global.Page=d=>{def=d;};
  global.wx={getWindowInfo:()=>({windowWidth:360,windowHeight:640,statusBarHeight:24}),
    cloud:{callFunction:invoke},getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v)};
  require('../miniprogram/pages/all-tasks/index');
  const page={...def,data:structuredClone(def.data),setData(p,cb){Object.assign(this.data,p);cb?.();}};
  const choose=key=>page.onGroup({currentTarget:{dataset:{key}}});
  const mode=mode=>page.onMode({currentTarget:{dataset:{mode}}});
  const save=async items=>{
    const res=await call(f.request('commitReview',{source:'text',items}));
    assert(res.success,JSON.stringify(res));
  };
  page.onLoad();
  try {
    for(let i=0;i<3;i++)await save(Array.from({length:14},(_,n)=>({...f.item,clientItemId:'t'+n,planned_at:'2026-12-20T04:00:00Z'})));
    await save([{...f.item,routine:true},{...f.item,clientItemId:'b',planned_at:'2026-12-23T04:00:00Z'}]);
    await page.onShow();
    assert.equal(readCount,2);
    assert.equal(page.data.tabs.length,5);
    assert.equal(page.data.active,'today');
    assert.equal(page.data.mode,'list');
    assert.equal(page.data.items[0].kind,'routine');
    page.onDetail({detail:{taskId:page.data.items[0]._id}});assert.equal(page.data.detailVisible,true);
    assert.equal(page.data.detailPreview.content,page.data.items[0].content);
    assert.equal(page.data.detailPreview.kind,'routine');
    await page.onDetailSaved({detail:{taskId:page.data.items[0]._id,keepOpen:true,calendar:{mode:'daily'}}});assert.equal(page.data.detailVisible,true,'全部页改时间激活日历后同样保留详情');
    await page.onDetailSaved({detail:{taskId:page.data.items[0]._id,keepOpen:false}});assert.equal(page.data.detailVisible,false,'全部页普通保存仍关闭详情');
    await page._switchGroupBySwipe(1);
    assert.equal(page.data.active,'tomorrow','左滑进入下一个时间分组');
    await page._switchGroupBySwipe(-1);
    assert.equal(page.data.active,'today','右滑返回上一个时间分组');
    await choose('tomorrow'); mode('bubble');
    assert.equal(page.data.active,'tomorrow');
    assert.equal(page.data.slots.length,1);
    const taskId=page.data.items[0]._id;
    await page.onComplete({detail:{taskId}});
    assert.equal(page.data.active,'tomorrow');
    assert.equal(page.data.count,'1/1');
    assert(page.data.undoVisible);
    await page.onUndo();
    assert.equal(page.data.items[0]._id,taskId);
    await choose('later');
    assert(!page.data.items.length && !page.data.empty);
    await choose('past');
    assert.equal(page.data.items.length,42);
    page.onHide();await page.onShow();
    assert.equal(page.data.mode,'bubble');
    let fail=true;
    wx.cloud.callFunction=opts=>{
      if(fail && opts.data.cursor)throw Error('offline');
      return invoke(opts);
    };
    await page.refresh();
    assert(page.data.moreError && page.data.items.length===30);
    fail=false;await page.retryMore();
    assert.equal(page.data.items.length,42);
    // 刷新和快速切换共用一份游标。旧组的加载失败不应遮住当前空组。
    let release;
    const started=new Promise(ready=>{
      wx.cloud.callFunction=opts=>{
        if (!opts.data.cursor) return invoke(opts);
        return new Promise((_,reject)=>{release=()=>reject(Error('offline'));ready();});
      };
    });
    await choose('later');
    await page.refresh();
    const delayed=choose('tomorrow');
    await started;
    await choose('later');
    release();await delayed;
    assert(!page.data.error && !page.data.loading && page.data.active==='later');
    let conflicts=0;
    wx.cloud.callFunction=opts=>{
      if (opts.data.cursor && !conflicts++) return {result:{success:false,code:'CONFLICT'}};
      return invoke(opts);
    };
    await choose('today');
    assert.equal(conflicts,2);
    assert.equal(page.data.active,'today');
    wx.cloud.callFunction=invoke;
    const first=page.data.items[0]._id;
    await page.onComplete({detail:{taskId:first}});
    f.advance(86400000);
    await page.refresh();
    assert(page.data.items.some(t=>t.kind==='routine' && t._id!==first));
    assert.equal((await call({action:'getHistory'})).data.records.length,0);
    const routine=page.data.items.find(t=>t.kind==='routine');
    const edit=async patch=>{
      const item=(await call({action:'getItem',taskId:routine._id})).data;
      assert((await call(f.request('updateItem',{taskId:routine._id,revision:item.revision,patch}))).success);
      await page.onChange();
    };
    await edit({content:'新的日常'});
    assert(page.data.items.some(t=>t.content==='新的日常'));
    await edit({routine:false});
    const updated=(await call({action:'getItem',taskId:routine._id})).data;
    assert.equal(updated.task.kind,'oneoff');
    assert((await call(f.request('deleteItem',{taskId:routine._id,revision:updated.revision}))).success);
    await page.onChange();
    assert(!page.data.items.some(t=>t._id===routine._id));
    await page.onComplete({detail:{taskId}});
    page.onHide();
    await new Promise(r=>setImmediate(r));
    assert.deepEqual((await call({action:'getHistory'})).data.records.map(t=>t._id),[taskId]);
    f.advance(86400000);
    await page.onShow();
    assert(!page.data.items.some(t=>t.kind==='routine'));
    let resolve;
    wx.cloud.callFunction=()=>new Promise(r=>{resolve=r;});
    const slow=page.refresh();
    app.globalData.currentUser.uid=UID_B;call=f.task(OPENID_B);
    wx.cloud.callFunction=invoke;
    await page.refresh();
    resolve({result:{success:true,data:part(['old'],null)}});await slow;
    assert(page.data.empty && !page.data.items.length && !page.data.undoVisible);
    console.log('all-tasks-view passed');
  } finally {page.onUnload();Date.now=realNow;}
})();
