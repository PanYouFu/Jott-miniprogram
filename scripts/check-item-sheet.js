'use strict';
const assert=require('assert/strict');
const fs=require('fs');
const path=require('path');
const {setup,UID_A}=require('./fixtures/interaction');
const {SUCCESS_TEXT,DENIED_TEXT}=require('../miniprogram/utils/phone-calendar');
let def;global.Component=value=>{def=value;};require('../miniprogram/components/item-sheet/index');const itemDef=def;
let passed=0;async function ok(name,fn){await fn();passed+=1;console.log('  ✓ '+name);}
function instance(props){const events=[];const obj={data:JSON.parse(JSON.stringify(itemDef.data)),properties:props,events,setData(patch){Object.assign(this.data,patch);},triggerEvent(name,detail){events.push({name,detail});}};Object.assign(obj,itemDef.methods);itemDef.lifetimes.attached.call(obj);return obj;}
(async()=>{
  const wxml=fs.readFileSync(path.join(__dirname,'../miniprogram/components/item-sheet/index.wxml'),'utf8');
  assert.ok(wxml.includes('onPhoneCalendar')&&wxml.includes('calendarSupported')&&wxml.includes('!dirty'));
  assert.equal(wxml.includes('sceneOptions'),false);
  global.getApp=()=>({globalData:{currentUser:{uid:UID_A}}});
  const f=setup();const realNow=Date.now;Date.now=()=>f.now().getTime();
  const store={};const calCalls=[];let calMode='success';
  global.wx={cloud:{callFunction:async({data})=>({result:await f.task()(data)})},getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},canIUse:()=>true,
    addPhoneCalendar:o=>{calCalls.push({method:'once',o});if(calMode==='success')o.success({});else o.fail({errMsg:'addPhoneCalendar:fail '+calMode});},
    addPhoneRepeatCalendar:o=>{calCalls.push({method:'daily',o});o.success({});}};
  const future=new Date(Date.parse('2026-12-22T04:00:00Z')+3600000).toISOString();
  const ids={};
  try{
    await ok('明确未来的一次性事项：详情显示添加；成功后只写本地标记并改再次添加，重进不重播提示',async()=>{
      let r=await f.task()(f.request('commitReview',{source:'text',items:[{clientItemId:'a',content:'交电费',planned_at:future,planned_date:null,time_text:null,routine:false}]}));const taskId=r.data.taskIds[0];ids.once=taskId;
      const c=instance({visible:true,taskId});await c._load(taskId);
      assert.equal(c.data.task.content,'交电费');assert.equal(c.data.calendar.mode,'once');assert.equal(c.data.calendarSupported,true);assert.equal(c.data.calendarLabel,'添加到手机日历');assert.equal(c.data.calendarMarked,false);
      await c.onPhoneCalendar();assert.equal(calCalls.length,1);assert.equal(calCalls[0].method,'once');assert.equal(calCalls[0].o.alarm,true);assert.equal(c.data.calendarMarked,true);assert.equal(c.data.calendarLabel,'再次添加到手机日历');assert.equal(c.data.calendarStatus,SUCCESS_TEXT);assert.equal(c.data.calendarError,'');
      const reopened=instance({visible:true,taskId});await reopened._load(taskId);assert.equal(reopened.data.calendarLabel,'再次添加到手机日历');assert.equal(reopened.data.calendarStatus,'');
    });

    await ok('明确钟点的日常：详情返回 daily，按天重复系统事件',async()=>{
      let r=await f.task()(f.request('commitReview',{source:'text',items:[{clientItemId:'r',content:'吃维生素',planned_at:future,planned_date:null,time_text:null,routine:true}]}));const taskId=r.data.taskIds[0];ids.routine=taskId;
      const c=instance({visible:true,taskId});await c._load(taskId);assert.equal(c.data.calendar.mode,'daily');assert.equal(c.data.calendar.clock,'13:00');assert.equal(c.data.calendar.routineId,c.data.routine._id);
      await c.onPhoneCalendar();assert.equal(calCalls.at(-1).method,'daily');assert.equal(calCalls.at(-1).o.repeatInterval,'day');assert.equal(c.data.calendarMarked,true);
    });

    await ok('仅日期/模糊/无时间/过去不显示日历；改时间保存后首次可加日历则留在详情并露出按钮',async()=>{
      const items=[
        {clientItemId:'d',content:'明天交电费',planned_at:null,planned_date:'2026-12-23',time_text:null,routine:false},
        {clientItemId:'v',content:'周末露营',planned_at:null,planned_date:null,time_text:'周末',routine:false},
        {clientItemId:'p',content:'已过去',planned_at:new Date(Date.parse('2026-12-22T04:00:00Z')-3600000).toISOString(),planned_date:null,time_text:null,routine:false}
      ];let r=await f.task()(f.request('commitReview',{source:'text',items}));
      for(const taskId of r.data.taskIds){const c=instance({visible:true,taskId});await c._load(taskId);assert.equal(c.data.calendar,null,c.data.task.content);}
      const fuzzyId=r.data.taskIds[1];const c=instance({visible:true,taskId:fuzzyId});await c._load(fuzzyId);assert.equal(c.data.draft.time_text,'周末');
      c.onChange({detail:{planned_at:future,planned_date:null,time_text:null}});assert.equal(c.data.dirty,true);await c.onSave();const saved=c.events.find(e=>e.name==='saved').detail;assert.equal(saved.calendar.mode,'once');assert.equal(saved.keepOpen,true,'时间改动且结果可加日历，详情保持打开');assert.equal(saved.task.planned_at,future);assert.equal(saved.task.time_text,null);assert.deepEqual(Object.keys(saved.calendar).sort(),['clock','mode','startAt','title']);
      assert.equal(c.data.dirty,false);assert.equal(c.data.savedNotice,true,'原地显示轻量已保存');assert.equal(c.data.calendar.mode,'once');assert.equal(c.data.calendarSupported,true);assert.equal(c.data.calendarLabel,'添加到手机日历');assert.equal(c.data.task.planned_at,future);assert.equal(c.data.draft.time_text,null);assert.equal(c.data.revision,saved.revision);
    });

    await ok('只改正文仍按原行为关闭；改完不能加日历也不停留；切换每天重复按新结果决定',async()=>{
      const contentEdit=instance({visible:true,taskId:ids.once});await contentEdit._load(ids.once);assert.equal(contentEdit.data.calendar.mode,'once');
      contentEdit.onChange({detail:{content:'交电费（改）'}});await contentEdit.onSave();let done=contentEdit.events.find(e=>e.name==='saved').detail;assert.equal(done.keepOpen,false,'只改正文不改变关闭习惯');assert.equal(contentEdit.data.savedNotice,false);

      const toVague=instance({visible:true,taskId:ids.once});await toVague._load(ids.once);toVague.onChange({detail:{planned_at:null,planned_date:null,time_text:'今晚'}});await toVague.onSave();done=toVague.events.find(e=>e.name==='saved').detail;assert.equal(done.calendar,null);assert.equal(done.keepOpen,false,'改完不能加日历则保存后关闭');assert.equal(toVague.data.savedNotice,false);assert.equal(toVague.data.calendar,null);

      const routineOff=instance({visible:true,taskId:ids.routine});await routineOff._load(ids.routine);assert.equal(routineOff.data.calendar.mode,'daily');routineOff.onChange({detail:{routine:false}});await routineOff.onSave();done=routineOff.events.find(e=>e.name==='saved').detail;assert.equal(done.calendar.mode,'once');assert.equal(done.keepOpen,true,'切换每天重复后仍可加日历，详情保持打开');assert.equal(routineOff.data.calendar.mode,'once');assert.equal(routineOff.data.calendarLabel,'添加到手机日历');assert.equal(routineOff.data.savedNotice,true);
    });

    await ok('拒绝授权不改按钮/不写标记并给出说明；取消安静；完成删除不发日历提示',async()=>{
      const r=await f.task()(f.request('commitReview',{source:'text',items:[{clientItemId:'x',content:'打电话',planned_at:future,planned_date:null,time_text:null,routine:false}]}));const taskId=r.data.taskIds[0];
      const c=instance({visible:true,taskId});await c._load(taskId);assert.equal(c.data.calendarMarked,false);
      calMode='auth deny';await c.onPhoneCalendar();assert.equal(c.data.calendarLabel,'添加到手机日历');assert.equal(c.data.calendarMarked,false);assert.equal(c.data.calendarError,DENIED_TEXT);
      calMode='cancel';await c.onPhoneCalendar();assert.equal(c.data.calendarError,'');assert.equal(c.data.calendarMarked,false);
      calMode='success';await c.onPhoneCalendar();assert.equal(c.data.calendarMarked,true);
      // 完成/删除后详情不再暴露日历操作，页面不生成额外提醒文案
      await c.onComplete();assert(c.events.some(e=>e.name==='completed'));
      const sheetJs=fs.readFileSync(path.join(__dirname,'../miniprogram/components/item-sheet/index.js'),'utf8');
      assert.equal(/旧提醒|重新添加会|请手动取消|不会更新/.test(sheetJs),false);
    });
    console.log('[check-item-sheet] '+passed+' passed');
  }finally{Date.now=realNow;}
})().catch(e=>{console.error(e);process.exit(1);});
