'use strict';
const assert=require('assert/strict');
const fs=require('fs');
const path=require('path');
const {setup}=require('./fixtures/interaction');
const drafts=require('../miniprogram/utils/capture-draft');
let def;global.Component=value=>{def=value;};
const ROOT=path.resolve(__dirname,'..');
require('../miniprogram/components/capture-sheet/index');
const captureDef=def;
require('../miniprogram/components/item-fields/index');
const fieldsDef=def;
let passed=0;async function ok(name,fn){await fn();passed+=1;console.log('  ✓ '+name);}
function instance(definition,properties={}){const events=[];const obj={data:JSON.parse(JSON.stringify(definition.data)),properties,events,setData(patch){Object.assign(this.data,patch);},triggerEvent(name,detail){events.push({name,detail});}};return Object.assign(obj,definition.methods);}

(async()=>{
  const wxml=fs.readFileSync(path.join(ROOT,'miniprogram/components/capture-sheet/index.wxml'),'utf8');
  const wxss=fs.readFileSync(path.join(ROOT,'miniprogram/components/capture-sheet/index.wxss'),'utf8');
  const fieldsWxml=fs.readFileSync(path.join(ROOT,'miniprogram/components/item-fields/index.wxml'),'utf8');
  assert.ok(wxml.includes('suggestionVisible')&&wxml.includes('存为清单'));
  assert.ok(wxml.includes("phase==='checklistSaved'")&&wxml.includes('清单已存好'),'保存成功反馈留在当前记录层内');
  assert.ok(wxml.includes('重新整理')&&wxml.includes('返回修改'));
  assert.ok(wxml.includes('complaint')===false);
  assert.equal(wxml.includes('class="save-hint"'),false,'校验错误只渲染一处，不在草稿区和底部重复显示');
  assert.equal(wxml.includes('sceneOptions'),false);
  assert.equal(fieldsWxml.includes('场景'),false);
  assert.equal(fieldsWxml.includes('onEnableExact'),false,'不再一点就静默写入默认日期和09:00');
  assert.equal(fieldsWxml.includes('指定时刻'),false,'指定时刻改为真正的原生选择器');
  assert.equal(fieldsWxml.includes('未设置'),false,'无时间入口改为明确的选择日期或选择时刻');
  assert.ok(fieldsWxml.includes('wx:elif="{{hasDateOnly}}"'));
  assert.match(fieldsWxml,/<picker mode="time" value="\{\{timeValue\}\}"[^>]* bindchange="onTime"><view class="time-chip">选择时刻<\/view><\/picker>/);
  assert.ok(fieldsWxml.includes('wx:elif="{{timeText}}"')&&fieldsWxml.includes('bindchange="onDateOnly"><view class="time-chip">选择日期</view></picker>'));
  assert.match(fieldsWxml,/wx:if="\{\{value\.routine\}\}" mode="time" value="\{\{timeValue\}\}"[^>]* bindchange="onTime"><view class="time-chip">选择时刻<\/view><\/picker>/);
  assert.ok(wxml.includes('confirmKind===\'supplement\''));
  assert.match(wxss,/\.draft-card,\.candidate-card \{[^}]*box-sizing:border-box/,'候选卡片宽度包含内边距，不能横向溢出弹层');
  assert.match(wxss,/\.checkbox \{[^}]*border:1\.5px solid var\(--color-primary\)/);
  assert.ok(wxml.includes("class=\"check-text {{item.selected===false?'off':''}} {{!item.content?'placeholder':''}}\""));
  assert.ok(wxml.includes('name="check" size="28" color="primary"'));
  console.log('[check-capture-sheet] fields & copy');

  await ok('事项字段：仅日期先选时刻，模糊先选日期再选时刻；取消不清空，只有确认后才写入',async()=>{
    const fields=instance(fieldsDef);fields.properties={value:{content:'交电费',planned_at:null,planned_date:'2026-12-28',time_text:null,routine:false}};
    fieldsDef.observers.value.call(fields,fields.properties.value);
    assert.equal(fields.data.hasDateOnly,true);assert.equal(fields.data.hasTime,false);assert.equal(fields.data.timeValue,'09:00','时刻选择器保持09:00作为初始值');assert.equal(fields.events.length,0,'仅渲染不自动写入时间');
    assert.equal(typeof fields.onEnableExact,'undefined','旧的静默补09:00方法已移除');
    fields.onTime({detail:{value:'08:30'}});let p=fields.events.at(-1).detail;assert.equal(p.planned_at,new Date('2026-12-28T08:30:00+08:00').toISOString());assert.equal(p.planned_date,null);assert.equal(p.time_text,null);
    fields.onClearTime();p=fields.events.at(-1).detail;assert.equal(p.planned_at,null);assert.equal(p.planned_date,null);assert.equal(p.time_text,null);
    fields.properties.value={content:'周末露营',planned_at:null,planned_date:null,time_text:'周末',routine:false};fieldsDef.observers.value.call(fields,fields.properties.value);assert.equal(fields.data.timeText,'周末');
    const before=fields.events.length;fields.onDateOnly({detail:{value:'2026-12-26'}});p=fields.events.at(-1).detail;assert.equal(fields.events.length,before+1);assert.equal(p.planned_at,null);assert.equal(p.planned_date,'2026-12-26');assert.equal(p.time_text,null,'选定日期后才替换原模糊时间');
    fields.properties.value={content:'周末露营',planned_at:null,planned_date:'2026-12-26',time_text:null,routine:false};fieldsDef.observers.value.call(fields,fields.properties.value);assert.equal(fields.data.hasDateOnly,true);
    fields.onTime({detail:{value:'09:00'}});p=fields.events.at(-1).detail;assert.equal(p.planned_at,new Date('2026-12-26T09:00:00+08:00').toISOString(),'确认时刻后才生成明确planned_at');assert.equal(p.planned_date,null);assert.equal(p.time_text,null);
    fields.properties.value={content:'每天吃药',planned_at:null,planned_date:null,time_text:null,routine:true};fieldsDef.observers.value.call(fields,fields.properties.value);assert.equal(fields.data.hasTime,false);fields.onTime({detail:{value:'07:30'}});p=fields.events.at(-1).detail;assert.equal(p.planned_at,new Date(fields.data.dateValue+'T07:30:00+08:00').toISOString(),'日常只选时刻，日期取当天承载');assert.equal(p.planned_date,null);assert.equal(p.time_text,null);
  });

  const f=setup();const realNow=Date.now;Date.now=()=>f.now().getTime();
  let parseImpl=()=>({success:false,code:'AI_RESPONSE_INVALID',error:'暂时没整理出来',retryable:true});
  let parseCalls=[];
  global.wx={cloud:{callFunction:async({name,data})=>{
    if(name==='parseUserInput'){parseCalls.push(data);return {result:parseImpl(data)};}
    return {result:await f.task()(data)};
  }},showToast(){},hideKeyboard(){},getWindowInfo:()=>({windowWidth:375})};

  function suggestion(name='露营准备'){return {name,reason:'packing'};}
  function nowResult(){return {success:true,data:{items:[
    {content:'带帐篷',planned_at:'2026-12-23T01:00:00.000Z',planned_date:null,time_text:null,icon_name:'package',emoji:'⛺',routine:false},
    {content:'周末带充电宝',planned_at:null,planned_date:null,time_text:'周末',routine:false},
    {content:'明天交电费',planned_at:null,planned_date:'2026-12-23',time_text:null,routine:false}
  ],checklistSuggestion:suggestion(),truncated:false,warnings:['item_truncated']}};}

  try{
    await ok('首页语音直接打开整理态，整个交接不聚焦输入框',async()=>{
      parseImpl=()=>nowResult();
      const c=instance(captureDef);
      const renders=[];
      const setData=c.setData;
      c.setData=function(patch){
        setData.call(this,patch);
        renders.push({phase:this.data.phase,focus:this.data.focus,visible:this.data.visible});
      };
      await c.start({context:'now',voiceText:'明天下午交电费'});
      assert.deepEqual(renders.find(render=>render.visible),{phase:'processing',focus:false,visible:true});
      assert.ok(renders.every(render=>!render.focus));
      assert.equal(c.data.phase,'confirm');
      assert.deepEqual(parseCalls.at(-1),{action:'parse',text:'明天下午交电费',source:'voice',mode:'now'});
    });

    await ok('记录弹层隐藏时取消待启动录音，重新打开后只整理新录音',async()=>{
      const manager={starts:0,stops:0,start(){this.starts++;},stop(){this.stops++;}};
      global.requirePlugin=()=>({getRecordRecognitionManager:()=>manager});
      wx.getSetting=({success})=>success({authSetting:{'scope.record':true}});
      const c=instance(captureDef);
      const touch={touches:[{clientY:500}]};
      const startCount=parseCalls.length;
      parseImpl=()=>nowResult();
      try{
        c.start({context:'now'});
        await c.onVoiceStart(touch);
        assert.equal(c.data.voiceState,'requesting');
        captureDef.pageLifetimes.hide.call(c);
        assert.equal(c.data.voiceVisible,false);
        manager.onStart();
        assert.equal(manager.stops,1);
        manager.onStop({duration:1200,result:'已取消的录音'});
        assert.equal(parseCalls.length,startCount);

        await c.onVoiceStart(touch);
        assert.equal(manager.starts,2);
        manager.onStart();
        assert.equal(c.data.voiceState,'listening');
        c.onVoiceEnd();
        manager.onStop({duration:1200,result:'明天交电费'});
        assert.equal(c.data.voiceVisible,false);
        assert.equal(parseCalls.length,startCount+1);
        assert.deepEqual(parseCalls.at(-1),{action:'parse',text:'明天交电费',source:'voice',mode:'now'});
        await Promise.resolve();
        await Promise.resolve();
      }finally{
        captureDef.lifetimes.detached.call(c);
        delete global.requirePlugin;
        delete wx.getSetting;
      }
    });

    console.log('[check-capture-sheet] now / suggestion / conversion');
    await ok('普通解析展示一条次要建议；实时编辑后原地转清单保留文字、不复制时间/日常、可返回',async()=>{
      parseImpl=()=>nowResult();const c=instance(captureDef);c.start({context:'now'});
      assert.equal(c.data.context,'now');c.onInput({detail:{value:'周末露营带帐篷充电宝，明天交电费'}});await c.runParse();
      assert.deepEqual(parseCalls.at(-1),{action:'parse',text:'周末露营带帐篷充电宝，明天交电费',source:'text',mode:'now'});
      assert.equal(c.data.phase,'confirm');assert.equal(c.data.suggestionVisible,true);assert.equal(c.data.drafts[0].timeLabel.includes('09:00'),true);assert.equal(c.data.drafts[1].timeLabel,'周末');assert.equal(c.data.drafts[2].timeLabel,'明天');
      const id=c.data.drafts[1].clientItemId;c.onSelect({currentTarget:{dataset:{id}}});c.onChange({detail:{content:'带两个充电宝'}});c.finishEditing();
      c.onSelect({currentTarget:{dataset:{id:c.data.drafts[2].clientItemId}}});c.onRemove({currentTarget:{dataset:{id:c.data.drafts[2].clientItemId}}});
      assert.equal(c.data.drafts.length,2);assert.equal(c.data.suggestionVisible,true);
      c.onConvertToList();
      assert.equal(c.data.confirmKind,'checklist');assert.equal(c.data.convertedFromNow,true);assert.equal(c.data.checklistDraft.name,'露营准备');
      assert.deepEqual(c.data.checklistDraft.items.map(i=>i.content),['带帐篷','带两个充电宝']);
      assert.equal(JSON.stringify(c.data.checklistDraft).includes('planned_at'),false);assert.equal(JSON.stringify(c.data.checklistDraft).includes('周末'),false);
      c.onBackToItems();assert.equal(c.data.confirmKind,'items');assert.deepEqual(c.data.drafts.map(i=>i.content),['带帐篷','带两个充电宝']);
      c.onConvertToList();assert.equal(c.data.confirmKind,'checklist');
    });

    await ok('转清单后保存创建模板并记录采用；不保存时间',async()=>{
      const c=instance(captureDef);parseImpl=()=>nowResult();c.start({context:'now'});c.onInput({detail:{value:'周末露营带帐篷充电宝'}});await c.runParse();
      c.onConvertToList();c.onChecklistName({detail:{value:'周末露营'}});c.onAddChecklistItem();const added=c.data.checklistDraft.items.at(-1).clientItemId;c.onChecklistItemInput({currentTarget:{dataset:{id:added}},detail:{value:'手电筒'}});c.onDoneChecklistEdit();await c.onSave();
      assert.equal(c.data.phase,'checklistSaved');assert.equal(c.data.visible,true);assert.equal(c.data.savedChecklist.name,'周末露营');assert.equal(c.data.savedChecklist.itemCount,4);assert.equal(c.events.some(e=>e.name==='saved'),false);
      c._finishChecklistSaved();
      const saved=c.events.find(e=>e.name==='saved').detail;assert.equal(saved.target,'checklist');assert(saved.checklist._id);
      const stored=f.db.getCollection('checklists')[0];assert.equal(stored.name,'周末露营');assert.deepEqual(stored.items.map(i=>i.content),['带帐篷','周末带充电宝','明天交电费','手电筒']);assert.equal(Object.hasOwn(stored.items[0],'planned_at'),false);
      await new Promise(r=>setTimeout(r,0));const review=f.db.getCollection('behavior_logs').filter(x=>x.action==='ai_review').at(-1);assert.equal(review.checklist_suggestion,'shown_accepted');assert.equal(review.target,'checklist');
    });

    await ok('忽略建议正常都记下：三时间字段入普通事项；返回服务端日历候选；记录忽略',async()=>{
      const c=instance(captureDef);parseImpl=()=>nowResult();c.start({context:'now'});c.onInput({detail:{value:'周末露营带帐篷充电宝，明天交电费'}});await c.runParse();await c.onSave();
      const saved=c.events.find(e=>e.name==='saved').detail;assert.equal(saved.target,'items');assert.equal(saved.taskIds.length,3);
      assert.deepEqual(saved.calendarCandidates.map(x=>x.title),['带帐篷']);
      const stored=f.db.getCollection('tasks').slice(-3);const fuzzy=stored.find(x=>x.content==='周末带充电宝');assert.equal(fuzzy.planned_at,null);assert.equal(fuzzy.time_text,'周末');const dateOnly=stored.find(x=>x.content==='明天交电费');assert.equal(dateOnly.planned_at,null);assert.equal(dateOnly.planned_date,'2026-12-23');
      await new Promise(r=>setTimeout(r,0));const review=f.db.getCollection('behavior_logs').filter(x=>x.action==='ai_review').at(-1);assert.equal(review.checklist_suggestion,'shown_ignored');
    });

    await ok('删到一条或改成日常时建议即时隐藏；建议坏了也不影响普通解析',async()=>{
      const c=instance(captureDef);parseImpl=()=>nowResult();c.start({context:'now'});c.onInput({detail:{value:'x'}});await c.runParse();
      c.onRemove({currentTarget:{dataset:{id:c.data.drafts[2].clientItemId}}});assert.equal(c.data.suggestionVisible,true);
      c.onRemove({currentTarget:{dataset:{id:c.data.drafts[1].clientItemId}}});assert.equal(c.data.suggestionVisible,false);
      parseImpl=()=>({success:true,data:{items:[{content:'A',planned_at:null,planned_date:null,time_text:null,routine:false},{content:'B',planned_at:null,planned_date:null,time_text:null,routine:false}],checklistSuggestion:null,truncated:false,warnings:[]}});
      c.start({context:'now'});c.onInput({detail:{value:'A和B'}});await c.runParse();assert.equal(c.data.phase,'confirm');assert.equal(c.data.suggestionVisible,false);
    });

    console.log('[check-capture-sheet] checklist create / supplement / failure');
    await ok('清单上下文直接生成草稿：名称/条目可改删增并保存为清单，原话带时间也不进入时间字段',async()=>{
      parseImpl=(data)=>({success:true,data:{checklist:{name:'体检材料',items:[{content:'身份证'},{content:'预约短信'},{content:'周五早上去体检'}]},truncated:false,warnings:[]}});
      const c=instance(captureDef);c.start({context:'checklistCreate'});assert.equal(c.data.copy.submit,'生成清单');c.onInput({detail:{value:'周五体检带身份证预约短信'}});await c.runParse();assert.equal(parseCalls.at(-1).mode,'checklistCreate');assert.equal(c.data.confirmKind,'checklist');
      c.onChecklistName({detail:{value:'体检'}});
      const second=c.data.checklistDraft.items[1].clientItemId;
      c.onSelectChecklistItem({currentTarget:{dataset:{id:c.data.checklistDraft.items[0].clientItemId}}});
      c.onChecklistItemInput({currentTarget:{dataset:{id:c.data.checklistDraft.items[0].clientItemId}},detail:{value:'身份证原件'}});
      c.onDoneChecklistEdit();
      c.onRemoveChecklistItem({currentTarget:{dataset:{id:second}}});
      const baseCount=c.data.checklistDraft.items.length;
      c.onAddChecklistItem();const id=c.data.checklistDraft.items.at(-1).clientItemId;
      assert.equal(c.data.checklistDraft.items.length,baseCount+1);
      c.onDoneChecklistEdit();
      assert.equal(c.data.error,'');assert.equal(c.data.editingChecklistId,'');assert.equal(c.data.checklistDraft.items.length,baseCount,'空内容点确认直接回到原页面且不留下新增行');
      c.onAddChecklistItem();const spaceId=c.data.checklistDraft.items.at(-1).clientItemId;
      c.onChecklistItemInput({currentTarget:{dataset:{id:spaceId}},detail:{value:'   '}});
      c.onDoneChecklistEdit();
      assert.equal(c.data.error,'');assert.equal(c.data.editingChecklistId,'');assert.equal(c.data.checklistDraft.items.length,baseCount,'只有空格也视为未新增');
      c.onAddChecklistItem();const validId=c.data.checklistDraft.items.at(-1).clientItemId;
      c.onChecklistItemInput({currentTarget:{dataset:{id:validId}},detail:{value:'医保卡'}});
      c.onDoneChecklistEdit();assert.equal(c.data.editingChecklistId,'');assert.equal(c.data.checklistDraft.items.length,baseCount+1);
      await c.onSave();
      assert.equal(c.data.phase,'checklistSaved');assert.equal(c.data.savedChecklist.name,'体检');assert.equal(c.data.savedChecklist.itemCount,3);c._finishChecklistSaved();
      const saved=c.events.find(e=>e.name==='saved').detail;assert.equal(saved.target,'checklist');const stored=f.db.getCollection('checklists').find(x=>x._id===saved.checklist._id);assert.equal(stored.name,'体检');assert.deepEqual(stored.items.map(i=>i.content),['身份证原件','周五早上去体检','医保卡']);
    });

    await ok('清单保存成功留在原弹窗反馈约1.5秒，到时只关闭当前弹窗并触发一次保存事件',async()=>{
      parseImpl=()=>({success:true,data:{checklist:{name:'日用品',items:[{content:'牛奶'},{content:'鸡蛋'}]},truncated:false,warnings:[]}});
      const c=instance(captureDef);c.start({context:'checklistCreate'});c.onInput({detail:{value:'买牛奶鸡蛋'}});await c.runParse();
      const realSetTimeout=global.setTimeout,realClearTimeout=global.clearTimeout;const timers=[];
      global.setTimeout=(fn,ms)=>{const timer={fn,ms,cleared:false};timers.push(timer);return timer;};
      global.clearTimeout=timer=>{if(timer&&typeof timer==='object')timer.cleared=true;else realClearTimeout(timer);};
      try{
        await c.onSave();
        assert.equal(c.data.visible,true);assert.equal(c.data.phase,'checklistSaved');assert.equal(c.data.savedChecklist.name,'日用品');assert.equal(c.data.savedChecklist.summary,'牛奶、鸡蛋');assert.equal(c.data.savedChecklist.itemCount,2);
        assert.equal(timers.length,1);assert.equal(timers[0].ms,1500);assert.equal(c.events.some(e=>e.name==='saved'),false);
        c.close();assert.equal(c.data.visible,true,'保存反馈未结束时不会先关掉弹窗');
        timers[0].fn();assert.equal(c.data.visible,false);assert.equal(c.data.phase,'input');assert.equal(c.data.savedChecklist,null);
        const savedEvents=c.events.filter(e=>e.name==='saved');assert.equal(savedEvents.length,1);assert.equal(savedEvents[0].detail.target,'checklist');
        timers[0].fn();assert.equal(c.events.filter(e=>e.name==='saved').length,1);
      }finally{global.setTimeout=realSetTimeout;global.clearTimeout=realClearTimeout;}
    });

    await ok('保存时仍未填写的临时新增行视为未新增，其余有效条目正常保存',async()=>{
      parseImpl=()=>({success:true,data:{checklist:{name:'买菜',items:[{content:'牛奶'},{content:'鸡蛋'}]},truncated:false,warnings:[]}});
      const c=instance(captureDef);c.start({context:'checklistCreate'});c.onInput({detail:{value:'牛奶鸡蛋'}});await c.runParse();
      c.onAddChecklistItem();assert.equal(c.data.checklistDraft.items.length,3);await c.onSave();
      assert.equal(c.data.phase,'checklistSaved');c._finishChecklistSaved();
      const saved=c.events.find(e=>e.name==='saved').detail;const stored=f.db.getCollection('checklists').find(x=>x._id===saved.checklist._id);
      assert.deepEqual(stored.items.map(i=>i.content),['牛奶','鸡蛋']);assert.equal(c.data.error,'');
    });

    await ok('核对中补充：候选可取消/改字，确认整批加入本轮与模板；不写时间',async()=>{
      let r=await f.task()(f.request('createChecklist',{name:'露营',items:[{content:'帐篷'}],source:'ai'}));const listId=r.data.checklist._id;
      r=await f.task()(f.request('startChecklistRun',{checklistId:listId,revision:r.data.revision}));const runId=r.data.run._id;
      parseImpl=()=>({success:true,data:{items:[{content:'折叠椅'},{content:'手电筒'},{content:'垃圾袋'}],truncated:false,warnings:[]}});
      const c=instance(captureDef);c.start({context:'checklistSupplement',checklistId:listId,runId,revision:r.data.revision});c.onInput({detail:{value:'再带折叠椅手电筒垃圾袋'}});await c.runParse();assert.equal(parseCalls.at(-1).mode,'checklistSupplement');assert.equal(c.data.confirmKind,'supplement');
      c.onToggleCandidate({currentTarget:{dataset:{id:c.data.checklistDraft.items[1].clientItemId}}});c.onSelectChecklistItem({currentTarget:{dataset:{id:c.data.checklistDraft.items[0].clientItemId}}});c.onChecklistItemInput({currentTarget:{dataset:{id:c.data.checklistDraft.items[0].clientItemId}},detail:{value:'折叠椅两把'}});c.onDoneChecklistEdit();await c.onSave();
      const savedEvent=c.events.find(e=>e.name==='saved');assert(savedEvent,JSON.stringify({error:c.data.error,unresolved:c.data.unresolved,pending:c._pending,draft:c._checklistDraft}));const saved=savedEvent.detail;assert.equal(saved.target,'checklistSupplement');assert.equal(saved.added,2);
      const detail=await f.task()({action:'getChecklistRun',checklistId:listId});assert.deepEqual(detail.data.run.items.map(i=>i.content),['帐篷','折叠椅两把','垃圾袋']);assert.equal(detail.data.checklist.items.length,3);assert.equal(JSON.stringify(f.db.getCollection('checklists')).includes('planned_at'),false);
    });

    await ok('清单/补充失败保留可编辑原话，只重试或返回，绝不按原话直接落库；普通失败仍可按原话记下',async()=>{
      let c=instance(captureDef);parseImpl=()=>({success:false,code:'AI_UPSTREAM_TIMEOUT',error:'整理超时，请重试',retryable:true});const listCount=f.db.getCollection('checklists').length;
      c.start({context:'checklistCreate'});c.onInput({detail:{value:'体检带身份证'}});await c.runParse();assert.equal(c.data.phase,'failed');assert.equal(c.data.copy.panel,'checklistCreate');
      await c.onOriginal();assert.equal(f.db.getCollection('checklists').length,listCount);assert.equal(c.data.phase,'failed');
      parseImpl=()=>({success:true,data:{checklist:{name:'体检',items:[{content:'身份证'}]},truncated:false,warnings:[]}});await c.onRetryParse();assert.equal(c.data.phase,'confirm');assert.equal(c.data.confirmKind,'checklist');
      const taskCount=f.db.getCollection('tasks').length;parseImpl=()=>({success:false,code:'AI_UPSTREAM_ERROR',error:'整理失败，请重试',retryable:true});c=instance(captureDef);c.start({context:'now'});c.onInput({detail:{value:'给妈妈回电话'}});await c.runParse();assert.equal(c.data.phase,'failed');assert.equal(c.data.copy.panel,'now');await c.onOriginal();assert.equal(f.db.getCollection('tasks').length,taskCount+1);assert.equal(c.events.find(e=>e.name==='saved').detail.calendarCandidates.length,0);
    });

    await ok('保存结果不明锁定草稿并复用同一 requestId，重试不重复创建清单',async()=>{
      parseImpl=()=>({success:true,data:{checklist:{name:'采购',items:[{content:'牛奶'}]},truncated:false,warnings:[]}});
      const c=instance(captureDef);c.start({context:'checklistCreate'});c.onInput({detail:{value:'买牛奶'}});await c.runParse();const before=f.task();let lost=true;const originalCloud=global.wx.cloud.callFunction;
      global.wx.cloud.callFunction=async({name,data})=>{if(name==='taskCrud'&&data.action==='createChecklist'&&lost){lost=false;const res=await before(data);assert(res.success);throw Error('response lost');}return originalCloud({name,data});};
      await c.onSave();assert.equal(c._unresolved,true);const firstRequest=c._pending.requestId;assert.ok(c.data.error.includes('保存结果暂未确认'));c.onAddChecklistItem();assert.equal(c.data.checklistDraft.items.length,1);
      await c.onSave();assert.equal(c._pending,null);assert.equal(f.db.getCollection('checklists').filter(x=>x.name==='采购').length,1);global.wx.cloud.callFunction=originalCloud;
      assert.equal(c.data.phase,'checklistSaved');c._finishChecklistSaved();
    });

    console.log('[check-capture-sheet] '+passed+' passed');
  }finally{Date.now=realNow;}
})().catch(e=>{console.error(e);process.exit(1);});
