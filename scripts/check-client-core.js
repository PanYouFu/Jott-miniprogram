'use strict';
const assert=require('assert/strict');
const drafts=require('../miniprogram/utils/capture-draft');
const checklist=require('../miniprogram/utils/checklist-draft');
const history=require('../miniprogram/utils/history');
const {createPhoneCalendar,SUCCESS_TEXT,DENIED_TEXT,buttonLabel,markerKey}=require('../miniprogram/utils/phone-calendar');

let passed=0;
function ok(name,fn){fn();passed+=1;console.log('  ✓ '+name);}
async function okAsync(name,fn){await fn();passed+=1;console.log('  ✓ '+name);}

ok('普通草稿保留三种时间字段，精确/日期/模糊互斥',()=>{
  const row=drafts.newDraft({content:' x ',planned_at:null,planned_date:'2026-12-28',time_text:null});
  assert.equal(row.planned_date,'2026-12-28');
  let list=drafts.patchDrafts([row],row.clientItemId,{time_text:'周末'});
  assert.equal(list[0].planned_date,null);assert.equal(list[0].time_text,'周末');
  list=drafts.patchDrafts(list,row.clientItemId,{planned_at:'2026-12-28T01:00:00.000Z'});
  assert.equal(list[0].planned_at,'2026-12-28T01:00:00.000Z');assert.equal(list[0].time_text,null);
  list=drafts.patchDrafts(list,row.clientItemId,{routine:true});
  assert.equal(list[0].routine,true);assert.equal(list[0].planned_date,null);assert.equal(list[0].time_text,null);
  const checked=drafts.validateDrafts(list);assert.equal(checked.ok,true);
  assert.equal(checked.items[0].planned_date,null);assert.equal(checked.items[0].time_text,null);
  assert.equal(drafts.validateDrafts([]).ok,false);
  assert.equal(drafts.validateDrafts([{...row,content:' '}]).ok,false);
});

ok('原地转清单只读取实时文字编辑，不复制时间/模糊标签/日常',()=>{
  const originals=[drafts.newDraft({content:'带帐篷',planned_at:'2026-12-28T01:00:00Z'}),drafts.newDraft({content:'带充电宝',time_text:'周末'})];
  const edited=[{...originals[0],content:'带大帐篷',time_text:'周末'},{...originals[1],content:'带充电宝',routine:true}];
  const suggestion={name:'露营准备',reason:'packing'};
  assert.equal(checklist.canShowSuggestion(originals,suggestion),true);
  assert.equal(checklist.canShowSuggestion(edited,suggestion),false,'含日常时隐藏建议');
  const converted=checklist.fromOrdinaryDrafts(edited,suggestion);
  assert.equal(converted.name,'露营准备');
  assert.deepEqual(converted.items.map(item=>item.content),['带大帐篷','带充电宝']);
  assert.equal(Object.hasOwn(converted.items[0],'planned_at'),false);
  assert.equal(Object.hasOwn(converted.items[0],'time_text'),false);
  assert.equal(Object.hasOwn(converted.items[0],'routine'),false);
  assert.equal(checklist.canShowSuggestion([{...originals[0],content:' '}],suggestion),false);
});

ok('清单草稿校验名称/条目并去除首尾空白；支持增删改',()=>{
  let d=checklist.fromParsedChecklist({checklist:{name:' 露营 ',items:[{content:'帐篷'},{content:'充电宝'}]}});
  assert.equal(d.name,' 露营 ');
  d={...d,name:'露营'};d=checklist.patchChecklistItem(d,d.items[0].clientItemId,'大帐篷');d=checklist.removeChecklistItem(d,d.items[1].clientItemId);d=checklist.addChecklistItem(d);
  assert.equal(d.items.length,2);assert.equal(d.items[0].content,'大帐篷');
  let checked=checklist.validateChecklistDraft(d);assert.equal(checked.ok,false);assert.equal(checked.field,'items');
  d={...d,items:d.items.slice(0,1)};checked=checklist.validateChecklistDraft(d);
  assert.equal(checked.ok,true);assert.equal(checked.payload.name,'露营');assert.deepEqual(checked.payload.items,[{content:'大帐篷'}]);
  assert.equal(checklist.validateChecklistDraft({name:'',items:d.items}).ok,false);
  assert.equal(checklist.validateChecklistDraft({name:'名'.repeat(21),items:d.items}).ok,false);
});

ok('清单历史上行只来自已完成核对，分组与只读摘要正确',()=>{
  const raw={runId:'run1',checklistName:'露营',total:4,checked:1,completed_at:'2026-11-23T04:00:00Z'};
  const row=history.normalizeChecklistHistoryRecord(raw);
  assert.equal(row._id,'run1');assert.equal(row.title,'露营核对');assert.equal(row.summary,'1/4 项已准备');
  const groups=history.groupHistory([row],new Date('2026-12-22T00:00:00Z'));
  assert.equal(groups[0].items[0].dateLabel,'11月23日');
  assert.equal(history.normalizeChecklistHistoryRecord({...raw,runId:''}),null);
});

function phoneStub(){const store={};const calls=[];const api={canIUse:()=>true,getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},addPhoneCalendar:o=>{calls.push({method:'once',o});o.success({});},addPhoneRepeatCalendar:o=>{calls.push({method:'daily',o});o.success({});}};return {store,calls,api};}

okAsync('手机日历适配：一次性/日常参数、成功才写本地标记、再次添加文案',async()=>{
  const {api,calls}=phoneStub();let t=1000;const cal=createPhoneCalendar({wxApi:api,now:()=>t});
  assert.equal(cal.isSupported(),true);assert.equal(cal.buttonLabel(false),'添加到手机日历');assert.equal(cal.buttonLabel(true),'再次添加到手机日历');
  const once={taskId:'t1',mode:'once',title:'交电费',startAt:new Date(1000000).toISOString(),clock:null};
  let r=await cal.invoke(once,'u1');assert.equal(r.status,'success');assert.equal(r.message,SUCCESS_TEXT);assert.equal(calls[0].method,'once');assert.equal(calls[0].o.alarm,true);assert.equal(calls[0].o.alarmOffset,0);assert.equal(typeof calls[0].o.startTime,'number');assert.equal(Object.hasOwn(calls[0].o,'endTime'),false);
  assert.equal(cal.isAdded('u1',once),true);assert.equal(cal.isAdded('u2',once),false);
  const routine={taskId:'routine_r1_d',routineId:'r1',mode:'daily',title:'吃维生素',startAt:new Date(1000000).toISOString(),clock:'09:00'};
  r=await cal.invoke(routine,'u1');assert.equal(r.status,'success');assert.equal(calls[1].method,'daily');assert.equal(calls[1].o.repeatInterval,'day');assert.equal(cal.isAdded('u1',routine),true);assert.equal(markerKey(routine),'daily:r1');
});
okAsync('手机日历适配：取消安静、拒绝/失败不写标记、过期与低版本不调用',async()=>{
  for(const [err,status] of [['addPhoneCalendar:fail cancel', 'cancelled'],['addPhoneCalendar:fail auth deny', 'denied'],['addPhoneCalendar:fail system error','failed']]){
    let called=0;const store={};const api={canIUse:()=>true,getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},addPhoneCalendar:o=>{called++;o.fail({errMsg:err});}};
    const cal=createPhoneCalendar({wxApi:api,now:()=>1});const desc={taskId:'t',mode:'once',title:'x',startAt:new Date(1000000).toISOString()};
    const r=await cal.invoke(desc,'u');assert.equal(r.status,status);assert.equal(called,1);assert.equal(cal.isAdded('u',desc),false);
    if(status==='denied')assert.equal(r.message,DENIED_TEXT);
  }
  let called=0;const api={canIUse:()=>true,getStorageSync:()=>({}),setStorageSync:()=>{},addPhoneCalendar:()=>{called++;}};const cal=createPhoneCalendar({wxApi:api,now:()=>2000000});
  assert.equal((await cal.invoke({taskId:'t',mode:'once',title:'old',startAt:new Date(1000000).toISOString()},'u')).status,'expired');assert.equal(called,0);
  const low=createPhoneCalendar({wxApi:{canIUse:()=>false}});assert.equal(low.isSupported(),false);assert.equal((await low.invoke({taskId:'t',mode:'once',title:'x',startAt:new Date(3000000).toISOString(),clock:null},'u')).status,'unsupported');
});

(async()=>{await new Promise(r=>setTimeout(r,0));console.log('[check-client-core] '+passed+' passed');})().catch(e=>{console.error(e);process.exit(1);});
