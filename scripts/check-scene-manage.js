'use strict';
const assert=require('assert/strict');
const {setup}=require('./fixtures/interaction');
let def;
global.Page=value=>{def=value;};
const app={globalData:{}};
global.getApp=()=>app;
require('../miniprogram/pages/scene-manage/index');

(async()=>{
  const f=setup();
  const realNow=Date.now;
  Date.now=()=>f.now().getTime();
  const changes=[];
  let backed=0;
  let dropAction='';
  const writeRequests=[];
  global.wx={getWindowInfo:()=>({windowWidth:375,windowHeight:812,statusBarHeight:44}),
    getMenuButtonBoundingClientRect:()=>({left:276,top:48,height:32}),
    showToast(){},navigateBack(){backed++;},
    cloud:{callFunction:async({name,data})=>{
      assert.equal(name,'taskCrud');
      if (data.requestId) writeRequests.push(data.requestId);
      const result=await f.task()(data);
      if (data.action===dropAction) {
        dropAction='';
        throw Error('响应丢失');
      }
      return {result};
    }}};
  const p={...def,data:structuredClone(def.data),
    setData(patch,cb){Object.assign(this.data,patch);if(cb)cb();},
    getOpenerEventChannel(){return {emit:(name,data)=>{assert.equal(name,'changed');changes.push(data);}};}};
  p.onLoad();
  await p.loadScenes();
  assert.equal(p.data.scenes.length,0);
  p.openCreate();
  p.onName({detail:{value:'十一二三四五六七八九十甲'}});
  await p.saveForm();
  assert(p.data.formError.includes('1–10'));
  assert.equal(f.db.getCollection('scenes').length,0);
  p.onName({detail:{value:'  旅行  '}});
  p.onIcon({currentTarget:{dataset:{icon:'plane'}}});
  f.db.failWrite='interaction_operations';
  await p.saveForm();
  assert.equal(p.data.formVisible,true);
  assert.equal(f.db.getCollection('scenes').length,0);
  f.db.failWrite=null;
  const failedRequestId=p._pending.requestId;
  dropAction='createScene';
  await p.saveForm();
  assert.equal(p.data.formVisible,true);
  assert.equal(f.db.getCollection('scenes').length,1);
  assert.equal(p._pending.requestId,failedRequestId);
  await p.saveForm();
  assert.equal(writeRequests.at(-1),failedRequestId);
  assert.equal(f.db.getCollection('scenes').length,1);
  assert.equal(p.data.scenes[0].name,'旅行');
  assert.equal(p.data.scenes[0].icon,'plane');
  const travel=p.data.scenes[0]._id;
  for(const name of ['工作','临时']){
    p.openCreate();p.onName({detail:{value:name}});await p.saveForm();
  }
  const work=p.data.scenes.find(s=>s.name==='工作')._id;
  const temp=p.data.scenes.find(s=>s.name==='临时')._id;
  p.openActions({currentTarget:{dataset:{id:travel}}});
  p.editSelected();
  assert.equal(p.data.sheet,'');
  p.onName({detail:{value:'出差'}});
  p.onIcon({currentTarget:{dataset:{icon:''}}});
  await p.saveForm();
  assert.equal(p.data.scenes.find(s=>s._id===travel).name,'出差');
  assert.equal(p.data.scenes.find(s=>s._id===travel).icon,null);
  assert.deepEqual(changes.at(-1),{sourceId:travel,targetId:travel});

  p.openActions({currentTarget:{dataset:{id:temp}}});
  await p.moveSelected({currentTarget:{dataset:{delta:-1}}});
  assert.deepEqual(p.data.scenes.map(s=>s.name),['出差','临时','工作']);
  p.openActions({currentTarget:{dataset:{id:temp}}});
  assert.equal(p.data.selectedIndex,1);
  p.closeSheet();

  const add=(sceneId,content='带充电器',routine=false)=>f.task()(f.request('commitReview',{
    source:'text',items:[{...f.item,content,scene:{id:sceneId},routine}]
  }));
  const pending=(await add(travel)).data.taskIds[0];
  await add(travel,'带电脑');
  p.openActions({currentTarget:{dataset:{id:travel}}});
  p.openMerge();
  assert.deepEqual(p.data.mergeTargets.map(s=>s.name),['临时','工作']);
  await p.chooseMergeTarget({currentTarget:{dataset:{id:work}}});
  assert.deepEqual(p.data.preview.affectedCounts,{current:2,history:0,activeRoutines:0,tasks:2,routines:0});
  assert.equal(p.data.preview.impactLines.length,3);
  assert(p.data.previewCopy.includes('出差'));
  const oldKey=p.data.preview.previewKey;
  await add(travel,'新加的一件');
  await p.confirmMerge();
  assert(p.data.formError.includes('再次确认'));
  assert(f.db.getDocument('scenes',travel));
  assert(f.db.getDocument('scenes',work));
  assert.notEqual(p.data.preview.previewKey,oldKey);
  await p.confirmMerge();
  assert.equal(f.db.getDocument('scenes',travel),null);
  assert.equal(f.db.getCollection('tasks').filter(t=>t.scene_id===work).length,3);
  assert.deepEqual(changes.at(-1),{sourceId:travel,targetId:work});

  const t1=(await add(temp,'要完成的历史')).data.taskIds[0];
  await f.task()(f.request('completeItem',{taskId:t1}));
  f.advance(3000);
  await add(temp,'继续做的事');
  p.openActions({currentTarget:{dataset:{id:temp}}});
  p.openDelete();
  p.chooseDeleteTarget({currentTarget:{dataset:{id:work}}});
  assert(p.data.deleteCopy.includes('工作'));
  await p.confirmDelete();
  assert.equal(f.db.getDocument('scenes',temp),null);
  assert.equal(f.db.getDocument('tasks',t1).scene_id,null);
  assert.equal(f.db.getDocument('tasks',t1).scene_label_snapshot,'临时');
  assert.equal(f.db.getCollection('tasks').find(t=>t.content==='继续做的事').scene_id,work);
  assert.deepEqual(changes.at(-1),{sourceId:temp,targetId:work});
  p.onBack();
  assert.equal(backed,1);
  Date.now=realNow;
  console.log('scene-manage passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
