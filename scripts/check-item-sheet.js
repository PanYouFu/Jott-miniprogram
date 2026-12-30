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
  const header=wxml.slice(0,wxml.indexOf('<scroll-view'));
  assert.match(header,/<jott-loading[^>]*label="同步中"/,'同步动效留在弹层顶栏');
  assert.match(header,/bindtap="retryLoad"/,'读取失败从顶栏重试');
  assert.equal(wxml.slice(header.length).includes('<jott-loading'),false,'滚动内容不为加载动效预留空间');
  const bodyEnd=wxml.indexOf('</scroll-view>');
  const calendarButton=wxml.indexOf('bindtap="onPhoneCalendar"');
  assert.ok(bodyEnd<calendarButton && calendarButton<wxml.indexOf('bindtap="onComplete"'),'日历按钮固定在滚动区外的完成按钮上方');
  assert.match(wxml,/<button[^>]*disabled="\{\{!task \|\| saving \|\| calendarBusy\}\}" bindtap="onComplete"/,'系统日历在途时禁用完成按钮');
  const fields=fs.readFileSync(path.join(__dirname,'../miniprogram/components/item-fields/index.wxml'),'utf8');
  assert.match(fields,/<textarea class="content"[^>]*disabled="\{\{disabled\}\}"/,'同一个正文输入框在同步完成后原地启用');
  const styles=fs.readFileSync(path.join(__dirname,'../miniprogram/components/item-sheet/index.wxss'),'utf8');
  assert.match(styles,/\.sheet\s*\{[^}]*\bheight:\s*\d+px/,'弹层高度独立于加载状态和日历内容');
  global.getApp=()=>({globalData:{currentUser:{uid:UID_A}}});
  const f=setup();const realNow=Date.now;Date.now=()=>f.now().getTime();
  const store={};const calCalls=[];const toasts=[];let calMode='success';
  global.wx={cloud:{callFunction:async({data})=>({result:await f.task()(data)})},getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},canIUse:()=>true,
    showToast:options=>toasts.push(options.title),
    addPhoneCalendar:o=>{calCalls.push({method:'once',o});if(calMode==='success')o.success({});else o.fail({errMsg:'addPhoneCalendar:fail '+calMode});},
    addPhoneRepeatCalendar:o=>{calCalls.push({method:'daily',o});o.success({});}};
  const future=new Date(Date.parse('2026-12-22T04:00:00Z')+3600000).toISOString();
  const ids={};
  try{
    await ok('弱网下立刻展示列表内容，详情校验完成前锁定操作，关闭后的响应不覆盖下一条',async()=>{
      const template={status:'pending',kind:'routine',planned_at:future};
      const first={...template,_id:'first',content:'第一件事'};
      const second={...template,_id:'second',content:'第二件事'};
      const originalCall=wx.cloud.callFunction;
      const reads=[];
      wx.cloud.callFunction=({data})=>{
        assert.equal(data.action,'getItem','预览阶段不应发起任何写入');
        return new Promise(resolve=>reads.push({id:data.taskId,resolve}));
      };
      const c=instance({visible:false,taskId:'',preview:null});
      const update=(props)=>{
        Object.assign(c.properties,props);
        const {visible,taskId,preview}=c.properties;
        return itemDef.observers['visible, taskId, preview'].call(c,visible,taskId,preview);
      };
      try{
        const requestA=update({visible:true,taskId:first._id,preview:first});
        assert.equal(c.data.draft.content,'第一件事');
        assert.equal(c.data.draft.planned_at,future);
        assert.equal(c.data.draft.routine,true);
        c.onChange({detail:{content:'未核实的修改'}});
        await c.onSave();await c.onComplete();await c.onPhoneCalendar();
        c.onRequestDelete();await c.onConfirmDelete();
        assert.equal(c.data.draft.content,'第一件事');
        assert.equal(c.data.confirmingDelete,false);
        c.onClose();update({visible:false,taskId:'',preview:null});
        const requestB=update({visible:true,taskId:second._id,preview:second});
        reads[0].resolve({result:{success:true,data:{task:first,revision:1}}});
        await requestA;
        assert.equal(c.data.draft.content,'第二件事');
        assert.equal(c.data.task,null);
        reads[1].resolve({result:{success:true,data:{task:{...second,content:'最新第二件事'},revision:2}}});
        await requestB;
        assert.equal(c.data.draft.content,'最新第二件事');
        assert.equal(c.data.revision,2);
        c.onChange({detail:{content:'已核实的修改'}});
        assert.equal(c.data.dirty,true);
        assert.deepEqual(reads.map(read=>read.id),['first','second']);
      }finally{wx.cloud.callFunction=originalCall;}
    });

    await ok('读取失败保留预览，编辑冲突后的读取失败可重试并保留草稿',async()=>{
      const task={_id:'conflict',status:'pending',kind:'oneoff',content:'原事项'};
      const originalCall=wx.cloud.callFunction;
      let offline=true;
      let revision=1;
      wx.cloud.callFunction=async({data})=>{
        if(data.action==='updateItem'){
          offline=true;
          revision=2;
          return {result:{success:false,code:'CONFLICT'}};
        }
        assert.equal(data.action,'getItem');
        if(offline) throw new Error('offline');
        return {result:{success:true,data:{task:{...task,content:revision===1?'原事项':'服务端已修改'},revision}}};
      };
      try{
        const c=instance({visible:true,taskId:task._id,preview:task});
        await c._load(task._id);
        assert.equal(c.data.loading,false);
        assert.ok(c.data.readError);
        assert.equal(c.data.draft.content,'原事项');
        offline=false;
        await c.retryLoad();
        c.onChange({detail:{content:'我的草稿'}});
        await c.onSave();
        assert.equal(c.data.loading,false);
        assert.ok(c.data.readError);
        assert.equal(c.data.task,null);
        assert.equal(c.data.draft.content,'我的草稿');
        offline=false;
        await c.retryLoad();
        assert.equal(c.data.readError,'');
        assert.equal(c.data.original.content,'服务端已修改');
        assert.equal(c.data.draft.content,'我的草稿');
        assert.equal(c.data.dirty,true);
        assert.ok(c.data.conflictNotice);
      }finally{wx.cloud.callFunction=originalCall;}
    });

    await ok('明确未来的一次性事项：详情显示添加；成功后只写本地标记并改再次添加，重进不重播提示',async()=>{
      let r=await f.task()(f.request('commitReview',{source:'text',items:[{clientItemId:'a',content:'交电费',planned_at:future,planned_date:null,time_text:null,routine:false}]}));const taskId=r.data.taskIds[0];ids.once=taskId;
      const c=instance({visible:true,taskId});await c._load(taskId);
      assert.equal(c.data.task.content,'交电费');assert.equal(c.data.calendar.mode,'once');assert.equal(c.data.calendarSupported,true);assert.equal(c.data.calendarLabel,'添加到手机日历');assert.equal(c.data.calendarMarked,false);
      await c.onPhoneCalendar();assert.equal(calCalls.length,1);assert.equal(calCalls[0].method,'once');assert.equal(calCalls[0].o.alarm,true);assert.equal(c.data.calendarMarked,true);assert.equal(c.data.calendarLabel,'再次添加到手机日历');assert.equal(c.data.calendarStatus,SUCCESS_TEXT);assert.equal(c.data.calendarError,'');
      assert.equal(c.events.some(e=>e.name==='close'),false,'从已有事项直接添加时保留原有反馈');
      const reopened=instance({visible:true,taskId});await reopened._load(taskId);assert.equal(reopened.data.calendarLabel,'再次添加到手机日历');assert.equal(reopened.data.calendarStatus,'');
    });

    await ok('改时间保存后，取消和失败均可再试，添加成功只关闭弹层且保留待办',async()=>{
      const r=await f.task()(f.request('commitReview',{source:'text',items:[{clientItemId:'new-time',content:'去取快递',planned_at:null,planned_date:null,time_text:null,routine:false}]}));
      const taskId=r.data.taskIds[0];
      const c=instance({visible:true,taskId});
      await c._load(taskId);
      c.onChange({detail:{planned_at:future}});
      await c.onSave();
      assert.equal(c.events.find(e=>e.name==='saved').detail.keepOpen,true);
      const originalAdd=wx.addPhoneCalendar;
      try{
        for(const mode of ['cancel','system error']){
          calMode=mode;
          await c.onPhoneCalendar();
          assert.equal(c.data.calendarSupported,true);
          assert.equal(c.data.savedNotice,true);
          assert.equal(c.events.some(e=>e.name==='close'),false);
        }
        let nativeResult;
        wx.addPhoneCalendar=options=>{nativeResult=options;};
        const addition=c.onPhoneCalendar();
        assert.equal(c.data.calendarBusy,true);
        await c.onComplete();
        assert.equal(c.events.some(e=>e.name==='completed'),false);
        nativeResult.success({});
        await addition;
        assert.equal(c.events.filter(e=>e.name==='close').length,1);
        assert.equal(toasts.at(-1),'已添加到手机日历');
        const updated=await f.task()({action:'getItem',taskId});
        assert.equal(updated.data.task.status,'pending');
      }finally{
        wx.addPhoneCalendar=originalAdd;
        calMode='success';
      }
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
