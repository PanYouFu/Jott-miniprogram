'use strict';
const assert = require('assert/strict');
const { setup, UID_A, UID_B, OPENID_A, OPENID_B, cloudFor } = require('./fixtures/interaction');
(async () => {
  const { db, task, item, request, advance, options, now } = setup();
  const call = task();
  const other = task(OPENID_B);
  const {createReminder} = require('../cloudfunctions/remind/runtime');
  const {selectDailyReviewContent} = require('../cloudfunctions/remind/daily-review');
  const client = createReminder(options).main;
  const sends=[];
  const cloud = cloudFor(null,sends);
  const context = cloud.getWXContext();
  // 定时触发上下文不带 APPID，收件人仍需能从用户身份集合解析。
  const {APPID:_appId,...timerBase}=context;
  const timerContext=extra=>({...timerBase,...extra});
  cloud.getWXContext=()=>timerContext({SOURCE:'not_scf'});
  const timer = createReminder({...options,cloud}).main;
  const event = {Type:'Timer',TriggerName:'remindTick'};
  const tick = ()=>timer(event);
  const reserve = time=>client(request('reserveDailyReview',{time}));
  const settings = async()=> (await client({action:'getDailyReviewSettings'})).data;
  {
    const selection=selectDailyReviewContent({now:new Date('2026-12-22T04:00:00Z'),tasks:[
      {kind:'oneoff',status:'pending',planned_at:'2026-12-21T02:00:00Z'},
      {kind:'oneoff',status:'pending',planned_date:'2026-12-22'},
      {kind:'routine',status:'pending',occurrence_date:'2026-12-22'},
      {kind:'oneoff',status:'pending',planned_at:'2026-12-23T02:00:00Z'},
      {kind:'oneoff',status:'pending',planned_date:'2026-12-23'},
      {kind:'oneoff',status:'pending',planned_date:'2026-12-24'},
      {kind:'oneoff',status:'pending',planned_at:null,planned_date:null,time_text:'周末'},
      {kind:'oneoff',status:'done',planned_date:'2026-12-22'}
    ]});
    assert.equal(selection.todayCount,3,'以往/今天（含仅日期）及今天日常计入今天');
    assert.equal(selection.tomorrowCount,2,'仅明天（含仅日期）计入明天');
    assert.equal(selection.summary,'今天 3 件，明天 2 件');
  }
  assert.equal((await settings()).settings.time,'20:30');
  assert.equal((await client(event)).success,false);
  cloud.getWXContext=()=>({...context,OPENID:OPENID_A,SOURCE:'wx_client'});
  assert.equal((await tick()).code,'FORBIDDEN');
  cloud.getWXContext=()=>timerContext({SOURCE:'wx_http'});
  assert.equal((await tick()).code,'FORBIDDEN');
  cloud.getWXContext=()=>timerContext({SOURCE:'wx_timer'});
  assert.notEqual((await tick()).code,'FORBIDDEN');
  cloud.getWXContext=()=>timerContext({SOURCE:'not_scf'});
  assert.equal((await client(request('sendDailyReviewNow'))).code,'DEV_ONLY');
  const save = row=>call(request('commitReview',{source:'text',items:[row]}));
  const [taskId] = (await save({...item,routine:true})).data.taskIds;
  await call(request('completeItem',{taskId}));
  assert((await reserve('12:01')).success);
  assert.equal((await reserve()).code,'ALREADY_RESERVED');
  await tick();
  advance(60000);
  await tick();
  assert.equal(sends.length,0);
  assert.equal((await settings()).state,'reserved');
  assert.equal(db.getCollection('daily_review_logs')[0].status,'empty');
  await save({...item,planned_at:'2026-12-23T02:00:00Z'});
  await client(request('changeDailyReviewTime',{time:'12:02'}));
  advance(60000);
  await Promise.all([tick(),tick()]);
  assert.equal(sends.length,1);
  assert.equal(sends[0].touser,OPENID_A);
  assert.equal(sends[0].page,'pages/all-tasks/index?from=dailyReview');
  assert.equal(sends[0].data.thing2.value,'明天 1 件');
  assert.equal((await settings()).state,'sent');
  await reserve('12:03');
  advance(60000);
  cloud.openapi.subscribeMessage.send=async()=>{throw {errCode:43101,message:'secret'}};
  await tick();
  assert.equal((await settings()).state,'failed');
  assert(!JSON.stringify(db.getCollection('daily_review_logs')).includes('secret'));
  assert((await reserve('12:04')).success);
  advance(60000);
  let attempts=0;
  cloud.openapi.subscribeMessage.send=async()=>{attempts++;throw new Error('timeout')};
  await tick();
  await tick();
  assert.equal(attempts,1);
  assert.equal((await settings()).state,'unknown');
  assert.equal((await client(request('changeDailyReviewTime',{time:'12:05'}))).code,'REVIEW_UNKNOWN');
  assert.equal((await reserve('12:05')).code,'REVIEW_UNKNOWN');
  assert.equal(db.getCollection('daily_review_logs').at(-1).status,'unknown');
  assert.equal((await client(request('resolveDailyReviewUnknown',{received:false}))).data.state,'failed');
  assert((await reserve('12:05')).success);
  // 模拟函数在抢占后、调用或回写前被硬杀：超过租约由下一次 tick 转入待核实，且不调用微信。
  const staleAt=new Date(+now()-3*60000);
  const reservedRow=db.getCollection('daily_review_settings')[0];
  db.setDocument('daily_review_settings',UID_A,{...reservedRow,reserved:true,sending_at:staleAt,
    attemptId:'stale-attempt'});
  db.setDocument('daily_review_logs','stale-attempt',{uid:UID_A,date:'2026-12-22',status:'sending',
    task_count:1,summary:'明天 1 件',created_at:staleAt,updated_at:staleAt,sent_at:null});
  const recovered=await tick();
  assert.equal(recovered.data.unknown,1);
  assert.equal(sends.length,1);
  assert.equal((await settings()).state,'unknown');
  assert.equal(db.getCollection('daily_review_logs').find(log=>log._id==='stale-attempt').status,'unknown');
  assert.equal((await client(request('resolveDailyReviewUnknown',{received:true}))).data.state,'sent');
  assert.equal(db.getCollection('daily_review_logs').length,5);
  const second = setup();
  const debug = createReminder({...second.options,envVersion:'develop'}).main;
  const debugCall = action=>debug(second.request(action));
  await debugCall('reserveDailyReview');
  assert.equal((await debugCall('sendDailyReviewNow')).code,'EMPTY_CONTENT');
  await second.task()(second.request('commitReview',{source:'text',items:[{...item,planned_at:second.now().toISOString()}]}));
  let stale;
  second.options.cloud.openapi.subscribeMessage.send=async()=>{
    const {attemptId,reservationId,sending_at}=second.db.getCollection('daily_review_settings')[0];
    stale={attemptId,reservationId,selection:{uid:UID_A,totalCount:1,attempt:+sending_at}};
    second.advance(12*3600000);
    return {errCode:0};
  };
  const sent = await debugCall('sendDailyReviewNow');
  assert.equal(sent.data.log.date,'2026-12-22');
  assert.equal(sent.data.log.sent_at,'2026-12-22T16:00:00.000Z');
  await debugCall('reserveDailyReview');
  const {finish}=require('../cloudfunctions/remind/delivery');
  await assert.rejects(finish(second.options,UID_A,stale,43101),{code:'CONFLICT'});
  assert(second.db.getCollection('daily_review_settings')[0].reserved);
  console.log('daily-review passed');
})();
