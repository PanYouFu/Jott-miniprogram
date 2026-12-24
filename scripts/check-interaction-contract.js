'use strict';
const assert = require('assert/strict');
const { setup, UID_A, UID_B, OPENID_A, OPENID_B, cloudFor } = require('./fixtures/interaction');
(async () => {
  const { db, task, item, request, advance, options, now } = setup();
  const call = task();
  const other = task(OPENID_B);
  const {createParseRuntime} = require('../cloudfunctions/parseUserInput/runtime');
  const {createReminder} = require('../cloudfunctions/remind/runtime');
  const parse = createParseRuntime({...options,env:{DEEPSEEK_API_KEY:'test'},fetchImpl:async()=>({
    ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({items:[{content:'取件',
      time:'2026-12-22T15:00:00+08:00',scene:{proposalId:'p',name:'出门',icon:null}}]})}}]})
  })}).main;
  const ok = async promise=>{
    const value=await promise;
    assert(value.success && value.data,JSON.stringify(value));
    assert(!JSON.stringify(value).includes(UID_A));
    return value.data;
  };
  // 模拟微信注入元数据。即使其中的身份与上下文不同，也不能改变数据归属。
  const metadata={userInfo:{openId:OPENID_B,appId:'wx-app'},platformTrace:'test',platformContext:{uid:UID_B}};
  const {items} = await ok(parse({action:'parse',text:'取件',...metadata}));
  assert.equal(items[0].planned_at,'2026-12-22T07:00:00.000Z');
  const save=request('commitReview',{source:'text',items:[{...item,...items[0],created_by:'ai'}]});
  const {taskIds:[taskId],createdSceneIds:[sceneId],revision}=await ok(call(save));
  assert((await ok(call({...save,...metadata}))).idempotent);
  const home=await ok(call({action:'getHomeView',...metadata}));
  assert.equal(home.total,1);
  assert.equal(home.sceneCounts[sceneId],1);
  const sceneView=await ok(call({action:'getSceneView',sceneId,...metadata}));
  assert.equal(sceneView.total,1);
  assert.equal(sceneView.sceneCounts[sceneId],1);
  await ok(call({action:'getScenes',...metadata}));
  assert.equal((await ok(call({action:'getProfileStats',...metadata}))).totalCount,1);
  for (const field of ['uid','openid','touser','sent_at','reserved','apiVersion','sceneId']) {
    assert.equal((await call({action:'getScenes',...metadata,[field]:'x'})).code,'INVALID_ARGUMENT',field);
  }
  const stored = db.getDocument('tasks',taskId);
  db.setDocument('tasks',taskId,{...stored,private_column:'hidden'});
  assert(!('private_column' in (await ok(call({action:'getItem',taskId}))).task));
  await ok(call(request('updateItem',{taskId,revision,patch:{content:'取快递'}})));
  await ok(call(request('updateScene',{sceneId,name:'快递'})));
  const complete=()=>call(request('completeItem',{taskId}));
  const {completionId}=await ok(complete());
  await ok(call(request('restoreItem',{completionId,taskId})));
  await ok(complete());
  advance(3000);
  const {records}=await ok(call({action:'getHistory'}));
  assert.equal(records[0].sceneLabel,'快递');
  assert.equal(records[0].created_by,'ai');
  assert.equal((await ok(call({action:'getProfileStats'}))).totalCount,1);
  const remind=createReminder(options).main;
  await ok(remind({...request('reserveDailyReview',{}),...metadata}));
  assert.equal((await ok(createReminder({...options,cloud:cloudFor(OPENID_B)}).main({action:'getDailyReviewSettings'}))).state,'idle');
  const bad=[{action:'getItem',taskId},{action:'getSceneView',sceneId},request('completeItem',{taskId}),
    request('restoreItem',{taskId,completionId}),request('updateScene',{sceneId,name:'别名'}),
    request('deleteItem',{taskId,revision:0}),request('deleteScene',{sceneId,sceneRevision:0}),
    request('commitReview',{source:'text',items:[{...item,scene:{id:sceneId}}]})];
  for (const e of bad) {
    const result=await other(e);
    assert.equal(result.code,'NOT_FOUND',e.action);
    assert.equal(result.retryable,false);
  }
  for (const e of [{action:'batchAdd'},{action:'getHistory',apiVersion:2},{action:'getScenes',uid:UID_A}]) {
    assert.equal((await call(e)).code,'INVALID_ARGUMENT');
  }
  console.log('interaction-contract passed');
})();
