/**
 * Slice 1 phone-calendar — 无头自测
 * 覆盖真实时间不补造、普通/日常日历能力、详情与保存结果层入口、系统适配和本地标记。
 */
'use strict';
const assert=require('assert/strict');
const fs=require('fs');
const path=require('path');
const ROOT=path.resolve(__dirname,'..');
const {setup,UID_A}=require('./fixtures/interaction');
const policy=require('../cloudfunctions/parseUserInput/policy');
const {PROMPT_VERSION}=require('../cloudfunctions/parseUserInput/prompt');
const {describeCalendar}=require('../cloudfunctions/taskCrud/calendar-capability');
const {createPhoneCalendar,SUCCESS_TEXT,DENIED_TEXT,AUTO_CLOSE_MS,buttonLabel,markerKey,allRowsAdded}=require('../miniprogram/utils/phone-calendar');

let passed=0;async function ok(name,fn){await fn();passed+=1;console.log('  ✓ '+name);}
const NOW=new Date('2026-12-22T04:00:00.000Z'); // 12:00 UTC+8
const future=new Date(NOW.getTime()+3600000).toISOString();
const past=new Date(NOW.getTime()-3600000).toISOString();

(async()=>{
  console.log('[check-phone-calendar] time policy');
  await ok('now 明确时刻/仅日期/模糊/无时间互不收；模糊与仅日期不补钟点',async()=>{
    const result=policy.normalizeModelOutput({items:[
      {content:'明天15点开会',time:{kind:'exact',iso:'2026-12-23T15:00:00+08:00'},scene:null,icon_name:'clock',emoji:'⏰',routine:false},
      {content:'明天交电费',time:{kind:'date',date:'2026-12-23'},scene:null,icon_name:'droplet',emoji:'💡',routine:false},
      {content:'周末带帐篷',time:{kind:'vague',text:'周末'},scene:null,icon_name:'package',emoji:'⛺',routine:false},
      {content:'买牛奶',time:{kind:'none'},scene:null,icon_name:'shopping-basket',emoji:'🥛',routine:false}
    ]},NOW,[]);
    assert.equal(result.items[0].planned_at,new Date('2026-12-23T07:00:00Z').toISOString());
    assert.equal(result.items[0].planned_date,null);assert.equal(result.items[0].time_text,null);
    assert.equal(result.items[1].planned_at,null);assert.equal(result.items[1].planned_date,'2026-12-23');assert.equal(result.items[1].time_text,null);
    assert.equal(result.items[2].planned_at,null);assert.equal(result.items[2].planned_date,null);assert.equal(result.items[2].time_text,'周末');
    assert.equal(result.items[3].planned_at,null);assert.equal(result.items[3].planned_date,null);assert.equal(result.items[3].time_text,null);
    assert.equal(Object.hasOwn(result.items[0],'time'),false);
  });
  await ok('非法/过去时刻降级不造值；日常只有明确钟点才有时间；场景字段已移除',async()=>{
    const result=policy.normalizeModelOutput({items:[
      {content:'坏时间',time:{kind:'exact',iso:'2020-01-01T09:00:00+08:00'},routine:false},
      {content:'每天吃维生素',time:{kind:'exact',iso:'2026-12-22T21:00:00+08:00'},routine:true},
      {content:'每天晚上散步',time:{kind:'vague',text:'晚上'},scene:null,routine:true}
    ]},NOW,[]);
    assert.equal(result.items[0].planned_at,null);assert.equal(result.items[0].planned_date,null);assert.equal(result.items[0].time_text,null);assert.equal(Object.hasOwn(result.items[0],'scene'),false);
    assert.ok(result.warnings.includes('invalid_time'));
    assert.equal(result.items[1].planned_at,new Date('2026-12-22T13:00:00Z').toISOString());assert.equal(result.items[1].routine,true);
    assert.equal(result.items[2].planned_at,null);assert.equal(result.items[2].planned_date,null);assert.equal(result.items[2].time_text,null);assert.equal(result.items[2].routine,true);
  });
  await ok('模型重复输出同一事项时服务端去除重复，不影响其他不同事项',async()=>{
    const first={content:'出门前检查门窗',time:{kind:'none'},icon_name:'circle-check-big',emoji:'🚪',routine:false};
    const result=policy.normalizeModelOutput({items:[first,{...first}, {content:'扔垃圾',time:{kind:'none'},icon_name:'trash-2',emoji:'🗑️',routine:false}, {content:'带钥匙',time:{kind:'none'},icon_name:'key',emoji:'🔑',routine:false}]},NOW,'now');
    assert.deepEqual(result.items.map(item=>item.content),['出门前检查门窗','扔垃圾','带钥匙']);
    const checklist=policy.normalizeModelOutput({checklist:{name:'出门检查',items:[{content:'检查门窗'},{content:'检查门窗'},{content:'带钥匙'}]}},NOW,'checklistCreate');
    assert.deepEqual(checklist.checklist.items.map(item=>item.content),['检查门窗','带钥匙']);
  });
  await ok('普通提示词明确不补造时间、移除场景并保留图标要求',async()=>{
    const prompt=require('../cloudfunctions/parseUserInput/prompt').buildSystemPrompt();
    assert.ok(prompt.includes('不得把模糊时间补成具体时间'));assert.ok(prompt.includes('"kind":"none|exact|date|vague"'));assert.ok(prompt.includes('icon_name'));assert.ok(prompt.includes('emoji'));assert.equal(prompt.includes('scenes'),false);assert.equal(PROMPT_VERSION,'2026-12-27-checklists-calendar-r2');
  });

  console.log('[check-phone-calendar] taskCrud capability');
  const f=setup();const call=f.task();const realNow=Date.now;Date.now=()=>f.now().getTime(); // fixture now 12:00 UTC+8
  const fNow=new Date(f.now().getTime());const fFuture=new Date(fNow.getTime()+3600000).toISOString();const fPast=new Date(fNow.getTime()-3600000).toISOString();
  let ids={};
  await ok('commitReview 持久化三时间字段与图标、不写场景；只返回符合条件候选',async()=>{
    const saved=await call(f.request('commitReview',{source:'text',items:[
      {clientItemId:'a',content:'交电费',planned_at:fFuture,planned_date:null,time_text:null,routine:false,icon_name:'droplet',emoji:'💡'},
      {clientItemId:'b',content:'明天交水费',planned_at:null,planned_date:'2026-12-23',time_text:null,routine:false},
      {clientItemId:'c',content:'周末露营',planned_at:null,planned_date:null,time_text:'周末',routine:false},
      {clientItemId:'d',content:'吃维生素',planned_at:fFuture,planned_date:null,time_text:null,routine:true},
      {clientItemId:'e',content:'已过去',planned_at:fPast,planned_date:null,time_text:null,routine:false}
    ]}));
    assert.equal(saved.success,true);ids=Object.fromEntries(['once','dateOnly','fuzzy','routine','past'].map((k,i)=>[k,saved.data.taskIds[i]]));
    assert.equal(f.db.getCollection('scenes').length,0);
    assert.deepEqual(saved.data.calendarCandidates.map(x=>x.title),['交电费','吃维生素']);assert.equal(saved.data.calendarCandidates[0].mode,'once');assert.equal(saved.data.calendarCandidates[1].mode,'daily');
    const tasks=f.db.getCollection('tasks');const paid=tasks.find(t=>t.content==='交电费');assert.equal(paid.icon_name,'droplet');assert.equal(paid.emoji,'💡');assert.equal(Object.hasOwn(paid,'scene_id'),false);assert.equal(tasks.find(t=>t.content==='明天交水费').planned_date,'2026-12-23');assert.equal(tasks.find(t=>t.content==='周末露营').time_text,'周末');
  });
  await ok('详情/编辑：仅明确未来有 once；日常有钟点 daily；日期/模糊/过去为空；保存按新值重算',async()=>{
    for(const id of [ids.dateOnly,ids.fuzzy,ids.past]){const item=await call({action:'getItem',taskId:id});assert.equal(item.data.calendar,null);}
    let item=await call({action:'getItem',taskId:ids.once});assert.equal(item.data.calendar.mode,'once');assert.equal(item.data.calendar.startAt,fFuture);assert.equal(item.data.task.icon_name,'droplet');assert.equal(Object.hasOwn(item.data.task,'sceneLabel'),false);
    const fuzzy=await call(f.request('updateItem',{taskId:ids.once,revision:item.data.revision,patch:{planned_at:null,planned_date:null,time_text:'今晚'}}));
    assert.equal(fuzzy.success,true);assert.equal(fuzzy.data.calendar,null);assert.equal(fuzzy.data.task.time_text,'今晚');assert.equal(fuzzy.data.task.planned_at,null);
    const date=await call(f.request('updateItem',{taskId:ids.once,revision:fuzzy.data.revision,patch:{planned_date:'2026-12-24'}}));assert.equal(date.data.calendar,null);assert.equal(date.data.task.planned_date,'2026-12-24');assert.equal(date.data.task.time_text,null);
    const exact=await call(f.request('updateItem',{taskId:ids.once,revision:date.data.revision,patch:{planned_at:fFuture}}));assert.equal(exact.data.calendar.mode,'once');assert.equal(exact.data.task.planned_at,fFuture);assert.equal(exact.data.task.planned_date,null);
    const routine=await call({action:'getItem',taskId:ids.routine});assert.equal(routine.data.calendar.mode,'daily');assert.equal(routine.data.calendar.routineId,routine.data.routine._id);assert.equal(routine.data.calendar.clock,'13:00');
  });
  await ok('日常日历开始时间：今天未过取今天，已过取明天；无钟点/停用无入口',async()=>{
    const r={_id:'r1',uid:UID_A,content:'散步',active:true,planned_time:'09:00'};const t={_id:'daily',uid:UID_A,kind:'routine',status:'pending',content:'散步',routine_id:'r1',occurrence_date:'2026-12-22'};
    const early=describeCalendar({task:t,routine:r,now:new Date('2026-12-22T00:30:00Z')});assert.equal(early.startAt,new Date('2026-12-22T01:00:00Z').toISOString());
    const late=describeCalendar({task:t,routine:r,now:new Date('2026-12-22T02:00:00Z')});assert.equal(late.startAt,new Date('2026-12-23T01:00:00Z').toISOString());
    assert.equal(describeCalendar({task:t,routine:{...r,planned_time:null},now:NOW}),null);assert.equal(describeCalendar({task:t,routine:{...r,active:false},now:NOW}),null);
  });

  console.log('[check-phone-calendar] client adapter & UI wiring');
  function phoneStub(){const store={};const calls=[];const api={canIUse:()=>true,getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},addPhoneCalendar:o=>{calls.push({method:'once',o});o.success({});},addPhoneRepeatCalendar:o=>{calls.push({method:'daily',o});o.success({});}};return {store,calls,api};}
  await ok('适配层：只有点击成功才写本地标记；一次性参数与日常按天重复正确；按钮再次添加',async()=>{
    const {api,calls}=phoneStub();let t=1000;const cal=createPhoneCalendar({wxApi:api,now:()=>t});assert.equal(cal.isSupported(),true);assert.equal(buttonLabel(false),'添加到手机日历');assert.equal(buttonLabel(true),'再次添加到手机日历');
    const once={taskId:'t1',mode:'once',title:'交电费',startAt:new Date(1000000).toISOString(),clock:null};let r=await cal.invoke(once,'u1');assert.equal(r.status,'success');assert.equal(r.message,SUCCESS_TEXT);assert.equal(calls[0].method,'once');assert.equal(calls[0].o.title,'交电费');assert.equal(typeof calls[0].o.startTime,'number');assert.equal(calls[0].o.alarm,true);assert.equal(calls[0].o.alarmOffset,0);assert.equal(Object.hasOwn(calls[0].o,'endTime'),false);assert.equal(cal.isAdded('u1',once),true);assert.equal(cal.isAdded('u2',once),false);
    const routine={taskId:'routine_r1_d',routineId:'r1',mode:'daily',title:'吃维生素',startAt:new Date(1000000).toISOString(),clock:'09:00'};r=await cal.invoke(routine,'u1');assert.equal(r.status,'success');assert.equal(calls[1].method,'daily');assert.equal(calls[1].o.repeatInterval,'day');assert.equal(calls[1].o.alarm,true);assert.equal(cal.isAdded('u1',routine),true);assert.equal(markerKey(routine),'daily:r1');
  });
  await ok('适配层：取消安静、拒绝/失败不写标记、过期/低版本不调用系统 API',async()=>{
    for(const [err,status] of [['addPhoneCalendar:fail cancel','cancelled'],['addPhoneCalendar:fail auth deny','denied'],['addPhoneCalendar:fail system error','failed']]){
      let called=0;const store={};const api={canIUse:()=>true,getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},addPhoneCalendar:o=>{called++;o.fail({errMsg:err});}};const cal=createPhoneCalendar({wxApi:api,now:()=>1});const desc={taskId:'t',mode:'once',title:'x',startAt:new Date(1000000).toISOString()};const r=await cal.invoke(desc,'u');assert.equal(r.status,status);assert.equal(called,1);assert.equal(cal.isAdded('u',desc),false);if(status==='denied')assert.equal(r.message,DENIED_TEXT);
    }
    let called=0;const api={canIUse:()=>true,getStorageSync:()=>({}),setStorageSync:()=>{},addPhoneCalendar:()=>{called++;}};const cal=createPhoneCalendar({wxApi:api,now:()=>2000000});assert.equal((await cal.invoke({taskId:'t',mode:'once',title:'old',startAt:new Date(1000000).toISOString()},'u')).status,'expired');assert.equal(called,0);
    const low=createPhoneCalendar({wxApi:{canIUse:()=>false}});assert.equal(low.isSupported(),false);assert.equal((await low.invoke({taskId:'t',mode:'once',title:'x',startAt:new Date(3000000).toISOString(),clock:null},'u')).status,'unsupported');
  });

  let componentDef;global.Component=v=>{componentDef=v;};require('../miniprogram/components/calendar-result-sheet/index');const resultDef=componentDef;
  await ok('保存后轻层多条：未全部添加不关闭；全部成功后才 1.5 秒自动关闭；手动关闭取消计时',async()=>{
    assert.equal(AUTO_CLOSE_MS,1500);assert.equal(allRowsAdded([]),false);assert.equal(allRowsAdded([{marked:true},{marked:false}]),false);assert.equal(allRowsAdded([{marked:true},{marked:true}]),true);
    const {api}=phoneStub();const originalSetTimeout=global.setTimeout;const originalClearTimeout=global.clearTimeout;let seq=0;const timers=new Map();
    global.setTimeout=(fn,ms)=>{const id=++seq;timers.set(id,{fn,ms});return id;};global.clearTimeout=id=>{timers.delete(id);};
    const previousWx=global.wx;global.wx={...api};
    try{
      const candidates=[{taskId:'t1',mode:'once',title:'交电费',startAt:new Date(Date.now()+3600000).toISOString(),clock:null},{taskId:'t2',mode:'once',title:'开会',startAt:new Date(Date.now()+7200000).toISOString(),clock:null}];
      function makeSheet(){const events=[];const o={data:JSON.parse(JSON.stringify(resultDef.data)),properties:{visible:false,candidates:[],uid:UID_A},events,setData(p){Object.assign(this.data,p);},triggerEvent(n,d){this.events.push({name:n,detail:d});}};Object.assign(o,resultDef.methods);resultDef.lifetimes.attached.call(o);return o;}
      let sheet=makeSheet();sheet.properties.visible=true;sheet.properties.candidates=candidates;resultDef.observers['visible, candidates'].call(sheet,true,candidates);
      await sheet.onAdd({currentTarget:{dataset:{id:'t1'}}});assert.equal(sheet.data.rows[0].marked,true);assert.equal(sheet.data.rows[0].label,'再次添加到手机日历');assert.equal(sheet.data.rows[0].status,SUCCESS_TEXT);assert.equal(sheet.data.rows[1].marked,false);assert.equal(timers.size,0,'仍有未添加条目不得自动关闭');assert.equal(sheet.events.some(e=>e.name==='close'),false);
      await sheet.onAdd({currentTarget:{dataset:{id:'t2'}}});assert.equal(sheet.data.rows[1].marked,true);assert.equal(timers.size,1);const scheduled=[...timers.values()][0];assert.equal(scheduled.ms,1500);
      sheet.onClose();assert.equal(timers.size,0,'手动关闭应取消自动关闭计时');assert.equal(sheet.events.filter(e=>e.name==='close').length,1);
      sheet=makeSheet();sheet.properties.visible=true;sheet.properties.candidates=candidates;resultDef.observers['visible, candidates'].call(sheet,true,candidates);await sheet.onAdd({currentTarget:{dataset:{id:'t1'}}});await sheet.onAdd({currentTarget:{dataset:{id:'t2'}}});assert.equal(timers.size,1);const auto=[...timers.values()][0];auto.fn();assert.equal(sheet.events.filter(e=>e.name==='close').length,1,'全部添加后计时结束自动关闭轻层');
    }finally{global.setTimeout=originalSetTimeout;global.clearTimeout=originalClearTimeout;global.wx=previousWx;}
  });

  await ok('结果层多条互斥：一条系统日历在途时 inFlight 为真，其他行按钮禁用且再次点击无效，返回后恢复',async()=>{
    const previousWx=global.wx;let releaseFirst=null;const calls=[];
    global.wx={canIUse:()=>true,getStorageSync:()=>({}),setStorageSync:()=>{},addPhoneCalendar:o=>{calls.push(o);if(calls.length===1)releaseFirst=()=>o.success({});else o.success({});},addPhoneRepeatCalendar:o=>{calls.push(o);o.success({});}};
    try{
      const candidates=[{taskId:'a',mode:'once',title:'交电费',startAt:new Date(Date.now()+3600000).toISOString(),clock:null},{taskId:'b',mode:'once',title:'开会',startAt:new Date(Date.now()+7200000).toISOString(),clock:null}];
      const events=[];const sheet={data:JSON.parse(JSON.stringify(resultDef.data)),properties:{visible:true,candidates,uid:UID_A},events,setData(p){Object.assign(this.data,p);},triggerEvent(n,d){this.events.push({name:n,detail:d});}};Object.assign(sheet,resultDef.methods);resultDef.lifetimes.attached.call(sheet);resultDef.observers['visible, candidates'].call(sheet,true,candidates);
      assert.equal(sheet.data.inFlight,false);
      const first=sheet.onAdd({currentTarget:{dataset:{id:'a'}}});assert.equal(calls.length,1);assert.equal(sheet.data.inFlight,true);assert.equal(sheet.data.rows[0].busy,true);assert.equal(sheet.data.rows[1].busy,false);
      const second=sheet.onAdd({currentTarget:{dataset:{id:'b'}}});assert.equal(calls.length,1,'第一条在途时第二条点击直接被拦截，不发起第二个系统日历');await second;
      assert.equal(sheet.data.inFlight,true);assert.equal(sheet.data.rows[1].busy,false);
      const wxml=fs.readFileSync(path.join(ROOT,'miniprogram/components/calendar-result-sheet/index.wxml'),'utf8');assert.ok(wxml.includes('disabled="{{item.busy || inFlight}}"'),'在途期间其他行按钮使用全局 inFlight 禁用');
      releaseFirst();await first;assert.equal(calls.length,1);assert.equal(sheet.data.inFlight,false);assert.equal(sheet.data.rows[0].busy,false);assert.equal(sheet.data.rows[0].marked,true);assert.equal(sheet.data.rows[1].busy,false);
      await sheet.onAdd({currentTarget:{dataset:{id:'b'}}});assert.equal(calls.length,2,'第一条返回后其他行恢复可点');assert.equal(sheet.data.rows[1].marked,true);assert.equal(sheet.data.inFlight,false);
      sheet.onClose();
    }finally{global.wx=previousWx;}
  });

  global.Component=v=>{componentDef=v;};require('../miniprogram/components/item-sheet/index');const itemDef=componentDef;
  await ok('事项详情真实组件：加载既有标记、点击成功后再次添加文案，拒绝不改按钮',async()=>{
    global.getApp=()=>({globalData:{currentUser:{uid:UID_A}}});const store={};const calls=[];let mode='success';
    global.wx={cloud:{callFunction:async({data})=>({result:await call(data)})},getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},canIUse:()=>true,addPhoneCalendar:o=>{calls.push({method:'once',o});if(mode==='success')o.success({});else o.fail({errMsg:'addPhoneCalendar:fail '+mode});},addPhoneRepeatCalendar:o=>{calls.push({method:'daily',o});o.success({});}};
    function inst(taskId){const events=[];const o={data:JSON.parse(JSON.stringify(itemDef.data)),properties:{visible:true,taskId,scenes:[]},events,setData(p){Object.assign(this.data,p);},triggerEvent(n,d){this.events.push({name:n,detail:d});}};Object.assign(o,itemDef.methods);itemDef.lifetimes.attached.call(o);return o;}
    let c=inst(ids.once);await c._load(ids.once);assert.equal(c.data.task.content,'交电费');assert.equal(c.data.calendar.mode,'once');assert.equal(c.data.calendarSupported,true);assert.equal(c.data.calendarLabel,'添加到手机日历');
    mode='auth deny';await c.onPhoneCalendar();assert.equal(c.data.calendarLabel,'添加到手机日历');assert.equal(c.data.calendarMarked,false);assert.equal(c.data.calendarError,DENIED_TEXT);
    mode='cancel';await c.onPhoneCalendar();assert.equal(c.data.calendarError,'');assert.equal(c.data.calendarMarked,false);
    mode='success';await c.onPhoneCalendar();assert.equal(c.data.calendarMarked,true);assert.equal(c.data.calendarLabel,'再次添加到手机日历');assert.equal(c.data.calendarStatus,SUCCESS_TEXT);assert.equal(calls.at(-1).method,'once');
    const reopened=inst(ids.once);await reopened._load(ids.once);assert.equal(reopened.data.calendarLabel,'再次添加到手机日历');assert.equal(reopened.data.calendarStatus,'');
    const routine=inst(ids.routine);await routine._load(ids.routine);assert.equal(routine.data.calendar.mode,'daily');await routine.onPhoneCalendar();assert.equal(calls.at(-1).method,'daily');assert.equal(calls.at(-1).o.repeatInterval,'day');
  });

  await ok('首页保存后轻层与详情接线、隐私披露；清单/新首页已接入且场景下线',async()=>{
    const homeJs=fs.readFileSync(path.join(ROOT,'miniprogram/pages/home/index.js'),'utf8');const homeWxml=fs.readFileSync(path.join(ROOT,'miniprogram/pages/home/index.wxml'),'utf8');const homeJson=JSON.parse(fs.readFileSync(path.join(ROOT,'miniprogram/pages/home/index.json'),'utf8'));
    assert.ok(homeJs.includes("detail.calendarCandidates"));assert.ok(homeJs.includes('this._phoneCalendar.isSupported()'));assert.ok(homeWxml.includes('<calendar-result-sheet'));assert.ok(homeJson.usingComponents['calendar-result-sheet']);
    const calJs=fs.readFileSync(path.join(ROOT,'miniprogram/components/calendar-result-sheet/index.js'),'utf8');assert.ok(calJs.includes("row.mode==='daily'"));assert.ok(calJs.includes('this._calendar.invoke'));assert.ok(calJs.includes('buttonLabel(true)'));
    const privacy=fs.readFileSync(path.join(ROOT,'miniprogram/pages/privacy/index.wxml'),'utf8');assert.ok(privacy.includes('添加到手机日历'));assert.ok(privacy.includes('不读取、修改或删除系统日历事件'));
    const app=JSON.parse(fs.readFileSync(path.join(ROOT,'miniprogram/app.json'),'utf8'));assert.equal(app.pages.some(p=>p.includes('checklist')),true);assert.equal(app.pages.includes('pages/scene-manage/index'),false);assert.equal(fs.existsSync(path.join(ROOT,'miniprogram/utils/checklist-draft.js')),true);assert.equal(fs.existsSync(path.join(ROOT,'cloudfunctions/taskCrud/checklists.js')),true);
    assert.ok(fs.readFileSync(path.join(ROOT,'miniprogram/components/item-sheet/index.wxml'),'utf8').includes('onPhoneCalendar'));
    const itemSheetJs=fs.readFileSync(path.join(ROOT,'miniprogram/components/item-sheet/index.js'),'utf8');assert.equal(itemSheetJs.includes('AUTO_CLOSE_MS'),false,'详情层不自动关闭');assert.equal(itemSheetJs.includes('setTimeout'),false);
    assert.equal(fs.readFileSync(path.join(ROOT,'miniprogram/components/item-fields/index.wxml'),'utf8').includes('场景'),false);
    const memoryWxml=fs.readFileSync(path.join(ROOT,'miniprogram/components/memory-item/index.wxml'),'utf8');assert.ok(memoryWxml.includes('item.icon_name'));assert.ok(memoryWxml.includes('item.emoji'));
  });

  Date.now=realNow;
  console.log('[check-phone-calendar] '+passed+' passed');
})().catch(e=>{console.error(e);process.exit(1);});
