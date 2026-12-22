'use strict';
const assert = require('assert/strict');
const { setup, UID_A, UID_B, OPENID_A, OPENID_B, cloudFor } = require('./fixtures/interaction');
(async () => {
  const { db, task, item, request, advance, options, now } = setup();
  const call = task();
  const other = task(OPENID_B);
  assert.deepEqual((await call({action:'getScenes'})).data.scenes,[]);
  const create = name=>request('createScene',{name});
  const a = (await call(create('旅行'))).data.scene._id;
  const b = (await call(create('工作'))).data.scene._id;
  const foreign = (await other(create('旅行'))).data.scene._id;
  const items = Array.from({length:103},(_,i)=>({...item,clientItemId:String(i),routine:i===1,scene:{id:a}}));
  const [taskId] = (await call(request('commitReview',{source:'text',items}))).data.taskIds;
  assert.equal((await call({action:'getSceneView',sceneId:a})).data.total,103);
  await call(request('completeItem',{taskId}));
  // 跨页历史和当前任务一起迁移，检查同一完成时间的稳定翻页。
  for (let i=0;i<101;i++) {
    db.setDocument('tasks','history-'+String(i).padStart(3,'0'),{
      uid:UID_A,kind:'oneoff',status:'done',completed_at:new Date(+now()-10000),
      scene_id:a,scene_label_snapshot:'旅行',content:'历史'
    });
  }
  const rename = request('updateScene',{sceneId:a,name:'出差',icon:'bag'});
  db.failWrite='routines';
  assert.equal((await call(rename)).success,false);
  assert(db.getCollection('tasks').every(t=>t.scene_label_snapshot==='旅行'));
  db.failWrite=null;
  assert.equal((await call(rename)).data.affectedCounts.tasks,204);
  const preview = {action:'getSceneMergePreview',sourceId:a,targetId:b};
  const readPreview = async ()=>(await call(preview)).data;
  const merge = ({sceneRevision,previewKey})=>request('mergeScene',{sourceId:a,targetId:b,sceneRevision,previewKey});
  const prior = db.getCollection('interaction_operations');
  const first = await readPreview();
  assert.deepEqual(first.affectedCounts,{current:102,history:101,activeRoutines:1,tasks:204,routines:1});
  assert.deepEqual(db.getCollection('interaction_operations'),prior);
  assert(!JSON.stringify(first).includes(item.content));
  assert.equal((await other(preview)).code,'NOT_FOUND');
  assert.equal((await call({...preview,targetId:foreign})).code,'NOT_FOUND');
  assert.equal((await call({...preview,targetId:a})).code,'INVALID_MERGE_TARGET');
  assert.equal((await call({...preview,sourceId:{}})).code,'INVALID_ARGUMENT');
  assert.equal((await call({...merge(first),targetId:foreign})).code,'NOT_FOUND');
  assert.equal((await call(merge({sceneRevision:3}))).code,'INVALID_ARGUMENT');
  advance(3000);
  assert.equal((await call(merge(first))).code,'CONFLICT');
  const expired = await readPreview();
  assert.equal(expired.affectedCounts.history,102);
  assert.equal((await call(request('reorderScenes',{orderedIds:[a],sceneRevision:3}))).code,'INVALID_REORDER');
  assert((await call(request('reorderScenes',{orderedIds:[b,a],sceneRevision:3}))).success);
  assert.equal((await call(merge(expired))).code,'CONFLICT');
  const beforeInsert = await readPreview();
  db.afterPage = async (name,skip)=>{
    if (name!=='tasks' || skip) return;
    db.afterPage = null;
    const added=await call(request('commitReview',{source:'text',items:[{...item,scene:{id:a}}]}));
    assert(added.success);
  };
  assert.equal((await call(merge(beforeInsert))).code,'CONFLICT');
  assert(db.getCollection('tasks').every(t=>t.scene_id===a));
  const latest = await readPreview();
  assert.equal(latest.affectedCounts.tasks,205);
  const confirm = merge(latest);
  assert.deepEqual((await call(confirm)).data.affectedCounts,latest.affectedCounts);
  assert((await call(confirm)).data.idempotent);
  assert(db.getCollection('tasks').every(t=>t.scene_id===b));
  assert((await call(request('deleteScene',{sceneId:b,sceneRevision:5}))).success);
  advance(3000);
  assert.equal((await call({action:'getHistory'})).data.records[0].sceneLabel,'工作');
  const records=[];
  let skip=0;
  for (;;) {
    const page=(await call({action:'getHistory',skip,limit:50})).data;
    records.push(...page.records);
    if (!page.hasMore) break;
    skip=page.nextSkip;
  }
  assert.equal(new Set(records.map(r=>r._id)).size,102);
  assert.equal(records[1]._id,'history-100');
  assert(records.every(r=>r.sceneLabel==='工作' && r.scene_id===null));
  assert.equal(db.getCollection('routines')[0].scene_id,null);
  assert.equal((await other({action:'getScenes'})).data.scenes[0].name,'旅行');
  const sourceId = (await call(create('读书'))).data.scene._id;
  const targetId = (await call(create('居家'))).data.scene._id;
  const another = (await call(create('学习'))).data.scene._id;
  await call(request('commitReview',{source:'text',items:[{...item,routine:true,scene:{id:sourceId}}]}));
  const pair = {sourceId,targetId};
  const inspect = async ()=>(await call({action:'getSceneMergePreview',...pair})).data;
  const today = await inspect();
  assert.equal(today.affectedCounts.current,1);
  const submit = target=>request('mergeScene',{sourceId,targetId:target,
    sceneRevision:today.sceneRevision,previewKey:today.previewKey});
  assert.equal((await call(submit(another))).code,'CONFLICT');
  advance(12*3600000);
  assert.equal((await call(submit(targetId))).code,'CONFLICT');
  const tomorrow = await inspect();
  assert.equal(tomorrow.revision,today.revision);
  assert.equal(tomorrow.affectedCounts.current,0);
  assert.equal(tomorrow.affectedCounts.activeRoutines,1);
  console.log('scene-actions passed');
})();
