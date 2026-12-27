'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const {setup} = require('./fixtures/interaction');
const drafts = require('../miniprogram/utils/capture-draft');

let def;
global.Component = value => { def = value; };
require('../miniprogram/components/capture-sheet/index');
const captureDef = def;
require('../miniprogram/components/item-fields/index');

assert.equal(drafts.fromParsed([{content:'喝牛奶',planned_at:null,scene:null,routine:true}],{daily:false})[0].routine,true);
assert.equal(drafts.fromParsed([{content:'买牛奶',planned_at:null,scene:null}],{daily:false})[0].routine,false);

const captureWxml = fs.readFileSync(path.join(__dirname, '../miniprogram/components/capture-sheet/index.wxml'), 'utf8');
assert.ok(captureWxml.includes('fail-header'));
assert.ok(captureWxml.includes('original-card'));
assert.ok(captureWxml.includes('original-input'));
assert.ok(captureWxml.includes('failed-dock'));
assert.ok(captureWxml.includes('按原话记下'));
assert.ok(captureWxml.includes('按住说话'));
assert.ok(captureWxml.includes('<voice-capture'));
assert.ok(captureWxml.includes('edit-results'));
assert.ok(captureWxml.includes('保存修改'));
assert.ok(captureWxml.includes('重试确认'));
assert.ok(captureWxml.includes('重试前不改草稿'));
assert.ok(captureWxml.includes('processingTitle'));
assert.ok(captureWxml.includes('progress-dots'));
assert.strictEqual(captureWxml.includes('你刚才记的内容 · 可编辑'), false);
const fieldsWxml = fs.readFileSync(path.join(__dirname, '../miniprogram/components/item-fields/index.wxml'), 'utf8');
assert.ok(fieldsWxml.includes('time-controls'));
assert.ok(fieldsWxml.includes('aria-label="清除时间"'));
assert.ok(fieldsWxml.includes('mode="date"'));
assert.ok(fieldsWxml.includes('mode="time"'));
assert.strictEqual(fieldsWxml.includes('class="pickers"'), false);

function instance(definition, properties = {}) {
  const events = [];
  const obj = {data: JSON.parse(JSON.stringify(definition.data)), properties, events,
    setData(patch) { Object.assign(this.data,patch); },
    triggerEvent(name, detail) { events.push({name,detail}); }};
  return Object.assign(obj, definition.methods);
}

(async()=>{
  global.wx = {cloud:{callFunction:async()=>{throw Error('not wired');}},showToast(){},hideKeyboard(){}};
  const fields = instance(def);
  fields.setData = function(patch){Object.assign(this.data,patch);this.properties.value={...(this.properties.value||{}),...(patch.value||{})};};
  fields.properties = {value:{content:'原内容',planned_at:null,scene:null,routine:false},sceneOptions:[
    {key:'',label:'未归类',scene:null},{key:'id:s1',label:'旅行',scene:{id:'s1'}}],scenes:[]};
  def.observers['value, sceneOptions'].call(fields,fields.properties.value,fields.properties.sceneOptions);
  fields.onContent({detail:{value:'新内容'}});
  assert.deepEqual(fields.events.at(-1).detail,{content:'新内容'});
  fields.onScene({detail:{value:1}});
  assert.deepEqual(fields.events.at(-1).detail,{scene:{id:'s1'}});
  fields.onEnableExact();
  assert(fields.events.at(-1).detail.planned_at.endsWith('Z'));
  fields.onClearTime();
  assert.deepEqual(fields.events.at(-1).detail,{planned_at:null,planned_date:null,time_text:null});
  fields.onRoutine({detail:{value:true}});

  const f = setup();
  const realNow = Date.now;
  Date.now = () => f.now().getTime();
  let parseMode = 'ok';
  const parseCalls = [];
  const commitCalls = [];
  let dropped = false;
  global.wx.cloud.callFunction = async ({name,data})=>{
    if (name==='parseUserInput') {
      parseCalls.push(data);
      if (parseMode==='pending') return new Promise(resolve=>{dropParse=()=>{parseMode='ok';resolve({result:{success:true,data:fakeParse}})}});
      if (parseMode==='fail') return {result:{success:false,code:'AI_RESPONSE_INVALID',error:'暂时没整理出来',retryable:true}};
      return {result:{success:true,data:fakeParse}};
    }
    commitCalls.push(data);
    const result=await f.task()(data);
    if (data.action==='commitReview' && !dropped && parseMode==='drop') {
      assert.equal(result.success,true,JSON.stringify({result,data}));
      dropped=true;
      throw Error('network response lost');
    }
    return {result};
  };
  let dropParse;
  let fakeParse={items:[
    {content:'带身份证',planned_at:'2026-12-23T00:30:00.000Z',icon_name:'package',emoji:'🪪',scene:{proposalId:'trip',name:'出门',icon:null}},
    {content:'带电脑',planned_at:null,icon_name:null,emoji:null,scene:{proposalId:'trip',name:'出门',icon:null}}
  ],warnings:['invalid_fields'],truncated:false};
  const c=instance(captureDef);
  c.start({daily:false,sceneId:'',scenes:[]});
  assert(c.data.visible && c.data.phase==='input');
  c.onInput({detail:{value:'明天出差带身份证和电脑'}});
  const tap={type:'tap',detail:{x:12,y:26},touches:[{identifier:0}]};
  await c.runParse(tap);
  assert.equal(c.data.phase,'confirm');
  assert.deepEqual(parseCalls[0],{action:'parse',text:'明天出差带身份证和电脑',source:'text'});
  assert.equal(c.data.drafts.length,2);
  assert.equal(c.data.warnings.length,1);
  const [first,second]=c.data.drafts;
  c.onSelect({currentTarget:{dataset:{id:first.clientItemId}}});
  c.onChange({detail:{proposalName:'旅行'}});
  assert.deepEqual(c.data.drafts.map(x=>x.scene.name),['旅行','旅行']);
  c.onChange({detail:{scene:null}});
  assert.equal(c.data.drafts[0].scene,null);
  c.onSelect({currentTarget:{dataset:{id:second.clientItemId}}});
  c.onChange({detail:{proposalName:'出远门'}});
  assert.equal(c.data.drafts[1].scene.name,'出远门');
  c.onAdd();
  assert.equal(c.data.drafts.length,3);
  await c.onSave();
  assert.equal(commitCalls.length,0);
  assert(c.data.error.includes('写点内容'));
  c.onChange({detail:{content:'带充电器'}});
  c.finishEditing();
  parseMode='drop';
  await c.onSave();
  assert.equal(c._pending.source,'text');
  const firstId=c._pending.requestId;
  assert(c._unresolved && c.data.visible && c.data.error.includes('暂未确认'), JSON.stringify({u:c._unresolved,v:c.data.visible,e:c.data.error,dropped,n:commitCalls.length}));
  assert.equal(f.db.getCollection('tasks').length,3);
  // 结果不明后仍允许重复确认原请求，但草稿编辑入口必须关闭，不能换 payload 生成新回执。
  const lockedDraft=JSON.stringify(c.data.drafts);
  const lockedId=c.data.drafts[0].clientItemId;
  c.onSelect({currentTarget:{dataset:{id:lockedId}}});
  c.onAdd();
  c.onChange({detail:{content:'断网后才想到的新内容'}});
  c.onRemove({currentTarget:{dataset:{id:lockedId}}});
  assert.equal(c.data.editingId,'');
  assert.equal(JSON.stringify(c.data.drafts),lockedDraft);
  assert(c.data.error.includes('暂时不要修改'));
  await c.onSave();
  assert.equal(commitCalls.filter(call=>call.action==='commitReview').at(-1).requestId,firstId);
  assert.equal(f.db.getCollection('tasks').length,3);
  assert.equal(f.db.getCollection('scenes').length,1);
  const saved=c.events.find(e=>e.name==='saved');
  assert.equal(saved.detail.taskIds.length,3);
  assert.equal(saved.detail.createdSceneIds.length,1);
  assert(!c.data.visible && !c._unresolved);
  assert.equal(c.data.unresolved,false);
  assert(commitCalls.some(call=>call.action==='recordAiReview'));

  const before=commitCalls.filter(call=>call.action==='commitReview').length;
  const staleScene=(await f.task()(f.request('createScene',{name:'即将删除'}))).data;
  fakeParse={items:[{content:'交给旧场景',planned_at:null,icon_name:null,emoji:null,scene:{id:staleScene.scene._id}}],warnings:[],truncated:false};
  c.start({daily:false,sceneId:'',scenes:[]});
  c.onInput({detail:{value:'交给旧场景'}});
  await c.runParse();
  await f.task()(f.request('deleteScene',{sceneId:staleScene.scene._id,sceneRevision:staleScene.sceneRevision}));
  await c.onSave();
  assert.equal(c.data.drafts[0].scene,null);
  assert(c.data.error.includes('场景有变化'));
  assert.equal(commitCalls.filter(call=>call.action==='commitReview').length,before+1);

  // 回退按钮：编辑某一条时先收起编辑回到结果列表，再点一次才退出弹窗。
  const c2 = instance(captureDef);
  c2.start({daily:false,sceneId:'',scenes:[]});
  c2.onInput({detail:{value:'每天喝牛奶'}});
  fakeParse={items:[{content:'喝牛奶',planned_at:null,icon_name:null,emoji:null,scene:null,routine:true}],warnings:[],truncated:false};
  await c2.runParse(tap);
  assert.equal(c2.data.phase,'confirm');
  c2.onSelect({currentTarget:{dataset:{id:c2.data.drafts[0].clientItemId}}});
  assert(c2.data.editingId);
  assert(c2.data.editingDraft && c2.data.editingDraft.clientItemId===c2.data.editingId);
  c2.close();
  assert(c2.data.visible && c2.data.phase==='confirm' && !c2.data.editingId);
  assert.equal(c2.data.editingDraft,null);
  assert.equal(c2.data.showOriginal,false);
  c2.toggleOriginal();
  assert.equal(c2.data.showOriginal,true);
  assert.equal(c2.data.input,'每天喝牛奶');
  c2.close();
  assert(!c2.data.visible);

  fakeParse={items:[
    {content:'带身份证',planned_at:'2026-12-23T00:30:00.000Z',icon_name:'package',emoji:'🪪',scene:{proposalId:'trip',name:'出门',icon:null}},
    {content:'带电脑',planned_at:null,icon_name:null,emoji:null,scene:{proposalId:'trip',name:'出门',icon:null}}
  ],warnings:['invalid_fields'],truncated:false};

  parseMode='pending';
  c.start({daily:true,sceneId:'',scenes:[]});
  c.onInput({detail:{value:'明天取快递'}});
  const pending=c.runParse();
  assert.equal(c.data.phase,'processing');
  assert.equal(c.data.processingTitle,'内容已发送');
  c.close();
  dropParse();
  await pending;
  assert.equal(c.data.phase,'input');
  assert.equal(c.data.drafts.length,0);

  parseMode='fail';
  c.start({daily:true,sceneId:'',scenes:[]});
  c.onInput({detail:{value:'吃维生素'}});
  await c.runParse();
  assert.equal(c.data.phase,'failed');
  assert.equal(c.data.input,'吃维生素');
  await c.onOriginal();
  const manual= f.db.getCollection('tasks').find(t=>t.content==='吃维生素');
  assert(manual && manual.kind==='routine');

  c.start({daily:false,sceneId:'',scenes:[]});
  c.onInput({detail:{value:'字'.repeat(501)}});
  await c.runParse();
  assert.equal(c.data.phase,'failed');
  await c.onOriginal();
  assert.equal(c.data.phase,'confirm');
  assert(c.data.editingId && c.data.error.includes('500'));
  assert.equal(f.db.getCollection('tasks').filter(t=>t.content.length===501).length,0);
  c.onChange({detail:{content:'精简后的事情'}});
  await c.onSave();
  assert(f.db.getCollection('tasks').some(t=>t.content==='精简后的事情'));
  c.start({sceneId:'trip'});
  await c.receiveVoice('带电脑');
  assert.equal(c.data.phase,'failed');
  parseMode='ok';
  await c.onRetryParse(tap);
  for (const request of parseCalls.slice(-2)) {
    assert.deepEqual(request,{action:'parse',text:'带电脑',source:'voice',sceneId:'trip'});
  }
  c.onRewrite();
  c.onInput({detail:{value:'改为手动输入'}});
  await c.runParse(tap);
  assert.equal(parseCalls.at(-1).source,'text');
  console.log('capture-sheet passed');
  Date.now = realNow;
})().catch(error=>{console.error(error);process.exitCode=1;});
