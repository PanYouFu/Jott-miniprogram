'use strict';
const assert=require('assert/strict');
const {setup}=require('./fixtures/interaction');
let def;
global.Component=value=>{def=value;};
require('../miniprogram/components/item-sheet/index');
function instance(){
  const events=[];
  const obj={data:JSON.parse(JSON.stringify(def.data)),properties:{visible:true,taskId:'',scenes:[]},events,
    setData(patch){Object.assign(this.data,patch);},
    triggerEvent(name,detail){events.push({name,detail});}};
  return Object.assign(obj,def.methods);
}
(async()=>{
  const f=setup();
  const realNow=Date.now;
  Date.now=()=>f.now().getTime();
  let dropComplete=false;
  const completeRequests=[];
  global.wx={cloud:{callFunction:async({name,data})=>{
    assert.equal(name,'taskCrud');
    if (data.action==='completeItem') completeRequests.push(data.requestId);
    const result=await f.task()(data);
    if (data.action==='completeItem' && dropComplete) {
      dropComplete=false;
      throw Error('响应丢失');
    }
    return {result};
  }}};
  const scene=(await f.task()(f.request('createScene',{name:'居家'}))).data.scene._id;
  const pair=(await f.task()(f.request('commitReview',{source:'text',items:[
    {...f.item,content:'吃维生素',routine:true},{...f.item,clientItemId:'b',content:'交电费'}
  ]}))).data.taskIds;
  const [routineId,normalId]=pair;
  const c=instance();
  c.properties.taskId=normalId;
  await c._load(normalId);
  assert.equal(c.data.task && c.data.task.content,'交电费',JSON.stringify(c.data));
  assert.equal(c.data.dirty,false);
  const before=structuredClone(f.db.getDocument('tasks',normalId));
  c.onClose();
  assert.equal(c.events.at(-1).name,'close');
  assert.deepEqual(f.db.getDocument('tasks',normalId),before);
  c.onChange({detail:{content:'周末交电费',scene:{id:scene},planned_at:'2026-12-26T11:30:00.000Z',routine:true}});
  assert.equal(c.data.dirty,true);
  assert.equal(c.data.draft.scene_id,scene);
  f.db.failWrite='routines';
  await c.onSave();
  assert(c.data.error.includes('没有保存成功'));
  assert.deepEqual(f.db.getDocument('tasks',normalId),before);
  assert.deepEqual(f.db.getDocument('routines',c.data.task._id),null);
  const pendingId=c._pending.requestId;
  f.db.failWrite=null;
  await c.onSave();
  assert.equal(c.events.at(-1).name,'saved');
  assert.equal(f.db.getDocument('tasks',normalId).kind,'routine');
  const generated=f.db.getCollection('routines').find(r=>r.content==='周末交电费');
  assert(generated && generated.active && generated.scene_id===scene);

  await c._load(normalId);
  c.onChange({detail:{content:'我的修改'}});
  const newer=(await f.task()({action:'updateItem',taskId:normalId,revision:c.data.revision,
    requestId:f.request('unused').requestId,patch:{content:'别处的修改'}}));
  assert.equal(newer.success,true);
  await c.onSave();
  assert.equal(c.data.original.content,'别处的修改');
  assert.equal(c.data.draft.content,'我的修改');
  assert(c.data.conflictNotice.includes('别处的修改'));
  assert.equal(f.db.getDocument('tasks',normalId).content,'别处的修改');
  await c.onSave();
  assert.equal(f.db.getDocument('tasks',normalId).content,'我的修改');
  assert(!c.data.conflictNotice);

  await c._load(routineId);
  c.onChange({detail:{routine:false,planned_at:'2026-12-26T02:00:00.000Z'}});
  await c.onSave();
  const stopped=f.db.getDocument('tasks',routineId);
  assert.equal(stopped.kind,'oneoff');
  assert.equal(new Date(stopped.planned_at).toISOString(),'2026-12-26T02:00:00.000Z');
  assert.equal(f.db.getDocument('routines',stopped.routine_id),null);

  await c._load(routineId);
  c.onRequestDelete();
  assert.equal(c.data.confirmingDelete,true);
  c.onCancelDelete();
  assert(f.db.getDocument('tasks',routineId));
  c.onRequestDelete();
  await c.onConfirmDelete();
  assert.equal(c.events.at(-1).name,'deleted');
  assert.equal(f.db.getDocument('tasks',routineId),null);

  const doneId=(await f.task()(f.request('commitReview',{source:'text',items:[{...f.item,clientItemId:'done-one'}]}))).data.taskIds[0];
  await c._load(doneId);
  await c.onComplete();
  const completedEvent=c.events.at(-1);
  assert.equal(completedEvent.name,'completed',JSON.stringify({event:completedEvent,data:c.data}));
  assert.equal(f.db.getDocument('tasks',doneId).status,'done');
  assert(completedEvent.detail.completionId);
  const retryId=(await f.task()(f.request('commitReview',{source:'text',items:[{...f.item,clientItemId:'retry-one',content:'响应丢失后重试'}]}))).data.taskIds[0];
  await c._load(retryId);
  dropComplete=true;
  await c.onComplete();
  assert(c.data.error.includes('没有完成'));
  assert(c._completePending);
  await c.onComplete();
  assert.equal(f.db.getDocument('tasks',retryId).status,'done');
  assert.equal(completeRequests.at(-1),completeRequests.at(-2));
  assert.equal(c.events.at(-1).detail.idempotent,true);
  Date.now=realNow;
  console.log('item-sheet passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
