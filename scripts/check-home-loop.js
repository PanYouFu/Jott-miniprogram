'use strict';
const assert = require('assert/strict');
const {setup, UID_A, UID_B, OPENID_B} = require('./fixtures/interaction');
const {bubbleLayout, displayMode, dayKey} = require('../miniprogram/utils/scene-layout');
const {resolveSwipe} = require('../miniprogram/utils/swipe-navigation');

function checkScreens() {
  for (const [width,height,top,safe] of [
    [320,568,26,0],[360,640,44,24],[375,667,26,0],[360,780,48,24],
    [375,812,48,34],[390,844,52,34],[393,852,60,34],[412,915,48,28],[430,932,60,34]
  ]) {
    const w = width-40, h = height-top-safe-285;
    for (let n=1;n<=5;n++) {
      const {slots,height:used} = bubbleLayout(n,w,h);
      assert.equal(slots.length,n);
      assert(used<=h);
      slots.forEach(({x,y,size},i)=>{
        assert(size>=100 && x>=0 && y>=0 && x+size<=w && y+size<=h);
        for (const b of slots.slice(i+1)) assert(Math.hypot(x-b.x,y-b.y)>=size+7);
      });
    }
  }
  assert.equal(bubbleLayout(12,320,320).slots.length,12);
  assert.deepEqual(bubbleLayout(1,0,400),{height:400,slots:[]});
  assert.equal(bubbleLayout(5,335,492).slots[0].size,130);
  assert.equal(bubbleLayout(5,280,257).slots[0].size,100);
  assert.equal(displayMode(5),'bubble');
  assert.equal(displayMode(6),'list');
  assert.equal(displayMode(10,'bubble'),'bubble');
  assert.equal(dayKey(Date.parse('2026-12-22T16:00:00Z')),'2026-12-23');
  assert.equal(resolveSwipe({dx:-90,dy:8,onCard:true}),'next','卡片左滑切换下一个');
  assert.equal(resolveSwipe({dx:90,dy:8,onCard:false}),'previous','空白右滑返回上一个');
  assert.equal(resolveSwipe({dx:90,dy:8,onCard:true}),'','卡片右滑保留给完成，不切换');
  assert.equal(resolveSwipe({dx:90,dy:100,onCard:false}),'','纵向滚动不误触切换');
  assert.equal(resolveSwipe({dx:30,dy:2,onCard:false}),'','未到阈值不切换');
}

(async()=>{
  checkScreens();
  const f=setup();
  const {item,task,request,advance}=f;
  const realNow=Date.now;
  Date.now=()=>f.now().getTime();
  let call=task();
  const storage = new Map();
  const app={globalData:{currentUser:null}};
  let resolveUserReady;
  app.userReady=new Promise(resolve=>{resolveUserReady=()=>{app.globalData.currentUser={uid:UID_A};resolve({success:true});};});
  global.getApp=()=>app;
  let def;
  let memoryDef;
  global.Page=p=>{def=p;};
  global.Component=value=>{memoryDef=value;};
  const actions=[];
  const invoke=async ({name,data})=>{
    assert.equal(name,'taskCrud');
    actions.push(data.action);
    return {result:await call({...data,platformTrace:'test',platformContext:{},userInfo:{openId:OPENID_B,appId:'wx-app'}})};
  };
  global.wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),
    cloud:{callFunction:invoke},getWindowInfo:()=>({windowWidth:375,windowHeight:812,statusBarHeight:44}),
    showToast(){},getMenuButtonBoundingClientRect:()=>({left:276,top:48,height:32})};
  require('../miniprogram/pages/home/index');
  require('../miniprogram/components/memory-item/index');
  const page={...def,data:structuredClone(def.data),setData(p,cb){Object.assign(this.data,p);if(cb)cb();}};
  page._initVoice=()=>{};
  page.onLoad();
  try {
    await page.onShow();
    assert(page.data.empty && !page.data.showScenes);
    assert.deepEqual(actions,['getHomeView'],'首页一次云函数读取同时返回视图和场景目录');
    assert.equal(page._uid,'','账号预热未返回也不阻塞首页视图');
    resolveUserReady();
    await new Promise(done=>setImmediate(done));
    assert.equal(page._uid,UID_A,'账号预热完成后补齐本页归属');
    const a=(await call(request('createScene',{name:'旅行'}))).data.scene._id;
    const b=(await call(request('createScene',{name:'工作'}))).data.scene._id;
    await page.refresh();
    assert(page.data.empty && !page.data.showScenes);
    const save=async count=>call(request('commitReview',{source:'text',items:Array.from({length:count},(_,i)=>({
      ...item,clientItemId:String(i),scene:{id:a},routine:i===0
    }))}));
    await save(5);
    await page.refresh();
    assert(page.data.showScenes);
    assert.deepEqual(page.data.sceneTabs.map(scene=>scene._id),[a]);
    assert.deepEqual(page.data.scenes.map(scene=>scene._id),[a,b]);
    assert.equal(page.data.items.length,5);
    assert.equal(page.data.gestureHint,true,'首次出现事项时展示手势提示');
    await page._switchSceneBySwipe(1);
    assert.equal(page.data.sceneId,a,'左滑进入下一个场景');
    await page._switchSceneBySwipe(-1);
    assert.equal(page.data.sceneId,'','空白右滑回到现在');
    const choose=id=>page.onTapScene({currentTarget:{dataset:{id}}});
    await choose(a);
    assert.equal(page.data.mode,'bubble');
    let started,voiceText;
    page._voiceSession={release(){},reset(){},destroy(){},isGestureActive(){return false;}};
    page.selectComponent=id=>id==='#capture'?{start:settings=>{started=settings;},
      receiveVoice:text=>{voiceText=text;}}:null;
    await page.onTapJot();
    assert.equal(started.daily,false);
    assert.equal(started.sceneId,a);
    await page.onDaily();
    assert.equal(started.daily,true);
    page._handleVoiceFinal({text:'明天带身份证'});
    assert.equal(voiceText,'明天带身份证');
    page.onDetail({detail:{taskId:page.data.items[0]._id}});
    assert(page.data.detailVisible && page.data.detailTaskId===page.data.items[0]._id);
    assert.equal(page.data.gestureHint,false,'打开详情后不再重复提示');
    assert.equal(storage.get('jott.gestureHint.v1'),true);
    page.onDetailClose();
    assert(!page.data.detailVisible);
    const completedId=page.data.items[0]._id;
    await page.onComplete({detail:{taskId:completedId}});
    assert(page.data.undoVisible && page.data.undoTaskId===completedId);
    const firstCompletion=page.data.undoCompletionId;
    const nextId=page.data.items[0]._id;
    await page.onComplete({detail:{taskId:nextId}});
    assert.equal(page.data.undoTaskId,nextId);
    assert.notEqual(page.data.undoCompletionId,firstCompletion);
    const stale=await call(request('confirmCompletion',{taskId:completedId,completionId:firstCompletion}));
    assert.equal(stale.data.confirmed,false);
    assert(page.data.undoVisible);
    await page.onUndo();
    assert(!page.data.undoVisible);
    assert((await call({action:'getItem',taskId:nextId})).data.task.status==='pending');
    const failedTask=page.data.items[0]._id;
    f.db.failWrite='tasks';
    await page.onComplete({detail:{taskId:failedTask}});
    assert(!page.data.undoVisible && !page.data.completing[failedTask]);
    f.db.failWrite=null;
    const replayId=page.data.items[0]._id;
    let droppedComplete=false;
    const sentIds=[];
    wx.cloud.callFunction=async opts=>{
      if (opts.data.action==='completeItem') sentIds.push(opts.data.requestId);
      const response=await invoke(opts);
      if (opts.data.action==='completeItem' && !droppedComplete) {
        droppedComplete=true;
        throw Error('响应丢失');
      }
      return response;
    };
    await page.onComplete({detail:{taskId:replayId}});
    assert(page._completion.hasPending(replayId));
    assert(!page.data.undoVisible);
    await page.onComplete({detail:{taskId:replayId}});
    assert(!page._completion.hasPending(replayId));
    assert.equal(sentIds[0],sentIds[1]);
    assert.equal(f.db.getDocument('tasks',replayId).status,'done');
    assert(!page.data.undoVisible);
    wx.cloud.callFunction=invoke;
    const confirmedId=page.data.items[0]._id;
    await page.onComplete({detail:{taskId:confirmedId}});
    const pendingCompletion=page.data.undoCompletionId;
    page.onHide();
    await new Promise(done=>setImmediate(done));
    const confirmed=await call(request('confirmCompletion',{taskId:confirmedId,completionId:pendingCompletion}));
    assert.equal(confirmed.data.confirmed,false);
    page._visible=true;
    await choose(b);
    assert.equal(page.data.sceneId,'');
    assert(!page.data.sceneTabs.some(scene=>scene._id===b));
    assert.equal(page.data.items.length,page.data.total);
    await choose(a);
    await save(32);
    await page.refresh();
    assert.equal(page.data.mode,'list');
    assert.equal(page.data.items.length,30);
    await page.loadMore();
    assert.equal(new Set(page.data.items.map(t=>t._id)).size,34);
    page.onMode({currentTarget:{dataset:{mode:'bubble'}}});
    await choose('');
    assert.equal(page.data.items.length,5);
    await choose(a);
    assert.equal(page.data.mode,'bubble');
    const c=(await call(request('createScene',{name:'临时'}))).data.scene._id;
    await call(request('commitReview',{source:'text',items:[{
      ...item,clientItemId:'temporary-scene',scene:{id:c}
    }]}));
    await page.refresh();
    assert(page.data.sceneTabs.some(scene=>scene._id===c));
    await choose(c);
    assert.equal(page.data.sceneId,c);
    assert.equal(page.data.items.length,1);
    await page.onComplete({detail:{taskId:page.data.items[0]._id}});
    assert.equal(page.data.sceneId,'');
    assert(!page.data.sceneTabs.some(scene=>scene._id===c));
    assert(page.data.sceneTabs.some(scene=>scene._id===a));
    let resolve;
    wx.cloud.callFunction=opts=>opts.data.action==='getSceneView' && opts.data.sceneId===b
      ? new Promise(done=>{resolve=()=>done(invoke(opts));}) : invoke(opts);
    const slow=choose(b);
    await new Promise(done=>setImmediate(done));
    await choose(a);
    resolve();
    await slow;
    assert.equal(page.data.sceneId,a);
    assert.equal(page.data.items.length,30);
    const warnings=[];
    const originalWarn=console.warn;
    console.warn=(...args)=>warnings.push(args);
    try {
      wx.cloud.callFunction=async opts=>opts.data.action==='getSceneView'
        ? {result:{success:false,code:'INVALID_ARGUMENT',error:'private'}} : invoke(opts);
      await page.refresh();
      assert.deepEqual(warnings,[['[Jott] 首页读取失败','getSceneView','INVALID_ARGUMENT']]);
      wx.cloud.callFunction=async()=>{throw Error('offline');};
      await page.refresh();
    } finally { console.warn=originalWarn; }
    assert(page.data.error && page.data.items.length===30);
    wx.cloud.callFunction=invoke;
    advance(86400000);
    await page.refresh();
    assert(!page.data.error);
    app.globalData.currentUser={uid:UID_B};
    call=task(OPENID_B);
    await page.onShow();
    assert(page.data.empty && !page.data.items.length && !page.data.sceneId);
    const memory={data:{offset:0,item:{_id:'x'}},properties:{item:{_id:'x'},bubble:false,busy:false,diameter:0},events:[],
      setData(patch){Object.assign(this.data,patch);},triggerEvent(name,detail){this.events.push({name,detail});}};
    Object.assign(memory,memoryDef.methods);
    memory.onStart({touches:[{clientX:20,clientY:10}]});
    memory.onMove({touches:[{clientX:40,clientY:12}]});
    memory.onEnd();
    assert(!memory.events.some(event=>['complete','detail','next'].includes(event.name)),'未到完成阈值的拖动不触发动作');
    memory.onStart({touches:[{clientX:20,clientY:10}]});
    memory.onEnd();
    memory.open();
    assert.equal(memory.events.at(-1).name,'detail');
    memory.onStart({touches:[{clientX:20,clientY:10}]});
    memory.onMove({touches:[{clientX:180,clientY:12}]});
    assert(memory.data.offset>0);
    memory.onEnd();
    assert.equal(memory.events.at(-1).name,'complete');
    memory.open();
    assert.equal(memory.events.at(-1).name,'complete');
    const leftItem={data:{offset:0,item:{_id:'y'}},properties:{item:{_id:'y'},bubble:false,busy:false,diameter:0},events:[],
      setData(patch){Object.assign(this.data,patch);},triggerEvent(name,detail){this.events.push({name,detail});}};
    Object.assign(leftItem,memoryDef.methods);
    leftItem.onStart({touches:[{clientX:220,clientY:10}]});
    leftItem.onMove({touches:[{clientX:60,clientY:14}]});
    leftItem.onEnd();
    assert.equal(leftItem.events.filter(event=>event.name==='next').length,1,'左滑只切下一个，不触发完成');
    assert(!leftItem.events.some(event=>event.name==='complete'));
    leftItem.open();
    assert(!leftItem.events.some(event=>event.name==='detail'),'左滑切换后不误开详情');
    clearTimeout(memory._leaveTimer);
    console.log('home-loop passed');
  } finally { Date.now=realNow; page.onUnload(); }
})();
