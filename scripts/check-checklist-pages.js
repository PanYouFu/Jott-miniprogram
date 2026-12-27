'use strict';
const assert=require('assert/strict');
const fs=require('fs');
const path=require('path');
const {setup}=require('./fixtures/interaction');
let passed=0;async function ok(name,fn){await fn();passed+=1;console.log('  ✓ '+name);}
(async()=>{
  const f=setup();const realNow=Date.now;Date.now=()=>f.now().getTime();
  const navBack=[],relaunch=[];
  global.wx={cloud:{callFunction:async({data})=>({result:await f.task()(data)})},getWindowInfo:()=>({windowWidth:375,statusBarHeight:24}),getStorageSync:()=>null,setStorageSync:()=>{},showToast(){},hideKeyboard(){},getMenuButtonBoundingClientRect:()=>({top:24,height:32,left:280}),reLaunch:o=>relaunch.push(o),navigateBack:o=>navBack.push(o)};
  let pageStack=[{route:'pages/home/index'},{route:'pages/checklist-run/index'}];
  global.getCurrentPages=()=>pageStack;
  global.getApp=()=>({globalData:{currentUser:{uid:'u'}}});
  let pageDef;global.Page=v=>{pageDef=v;};require('../miniprogram/pages/checklist-run/index');
  let compDef;global.Component=v=>{compDef=v;};require('../miniprogram/components/checklist-manage-sheet/index');
  const runDef=pageDef,manageDef=compDef;
  function makePage(){const p={...runDef,data:structuredClone(runDef.data),setData(patch){Object.assign(this.data,patch);}};return p;}
  try{
    let r=await f.task()(f.request('createChecklist',{name:'露营',items:[{content:'帐篷'},{content:'充电宝'}],source:'ai'}));const id=r.data.checklist._id;
    const page=makePage();page.onLoad({checklistId:id});await page.onShow();
    await ok('清单点开即自动开始核对；重复进入恢复同一轮',async()=>{
      assert.equal(page.data.mode,'active');assert.equal(page.data.checklist.name,'露营');assert.equal(page.data.checklist.items.length,2);assert.equal(page.data.run.checked,0);assert.equal(page.data.run.total,2);
      const runId=page.data.run._id;
      await page.onToggle({currentTarget:{dataset:{id:page.data.run.items[0].runItemId}}});assert.equal(page.data.run.checked,1);
      await page._flushChecklistSync();
      const again=makePage();again.onLoad({checklistId:id});await again.onShow();assert.equal(again.data.mode,'active');assert.equal(again.data.run._id,runId);assert.equal(again.data.run.checked,1);
    });
    await ok('核对中补充打开清单补充上下文并带回更新后的本轮',async()=>{
      let started;page.selectComponent=()=>({start:s=>{started=s;},close(){}});await page.onOpenSupplement();assert.equal(started.context,'checklistSupplement');assert.equal(started.checklistId,id);assert.equal(started.runId,page.data.run._id);assert.equal(started.revision,page.data.revision);
      await f.task()(f.request('supplementChecklistRun',{checklistId:id,runId:page.data.run._id,items:[{content:'折叠椅'}],revision:page.data.revision}));await page.onSupplementSaved();assert.equal(page.data.run.total,3);assert.equal(page.data.checklist.items.length,3);assert.equal(page.data.supplementVisible,false);
    });
    await ok('允许部分完成；完成页显示真实数量，记录只读进清单历史，模板保留',async()=>{
      await page.onFinish();assert.equal(page.data.mode,'completed');assert.equal(page.data.completion.checked,1);assert.equal(page.data.completion.total,3);assert.equal(page.data.completion.checklistName,'露营');assert.equal(page.data.completion.summary,'帐篷、充电宝、折叠椅');assert.equal(page.data.run,null);
      await page.onShow();assert.equal(page.data.mode,'completed');assert.equal(page.data.run,null);
      const hist=await f.task()({action:'getHistory',category:'checklists'});assert.equal(hist.data.records.length,1);assert.equal(hist.data.records[0].checked,1);assert.equal(hist.data.records[0].total,3);
      const template=await f.task()({action:'getChecklists'});assert.equal(template.data.checklists.length,1);assert.equal(template.data.checklists[0].activeRun,null);assert.equal(template.data.checklists[0].itemCount,3);
    });
    await ok('模板管理：改名、追加、删除单条同步模板；删除清单保留已完成记录',async()=>{
      const c={data:structuredClone(manageDef.data),properties:{visible:true,checklistId:id},events:[],setData(p){Object.assign(this.data,p);},triggerEvent(n,d){this.events.push({name:n,detail:d});}};Object.assign(c,manageDef.methods);await c._load(id);
      assert.equal(c.data.name,'露营');assert.equal(c.data.checklist.items.length,3);assert.equal(c.data.hasActiveRun,false);
      c.onName({detail:{value:'周末露营'}});assert.equal(c.data.nameDirty,true);await c.onRename();assert.equal(c.data.checklist.name,'周末露营');assert.equal((await f.task()({action:'getChecklists'})).data.checklists[0].name,'周末露营');
      c.onNewItem({detail:{value:'手电筒'}});assert.equal(c.data.canAdd,true);await c.onAddItem();assert.equal(c.data.checklist.items.length,4);const added=c.data.checklist.items.at(-1);
      await c.onDeleteItem({currentTarget:{dataset:{id:added.itemId}}});assert.equal(c.data.checklist.items.length,3);
      c.onAskDelete();assert.equal(c.data.confirmDelete,true);await c.onConfirmDelete();assert.equal(c.data.confirmDelete,false);assert.ok(c.events.some(e=>e.name==='deleted'));
      assert.equal((await f.task()({action:'getChecklists'})).data.checklists.length,0);assert.equal((await f.task()({action:'getHistory',category:'checklists'})).data.records.length,1);const rec=await f.task()({action:'getChecklistRecord',runId:page.data.completion._id});assert.equal(rec.data.record.items.length,3);
    });
    await ok('自动开始暂未确认时显示错误和重试；重试复用同一 requestId 后进入核对',async()=>{
      let r=await f.task()(f.request('createChecklist',{name:'出差',items:[{content:'身份证'},{content:'充电器'}],source:'ai'}));const retryId=r.data.checklist._id;
      const baseCall=global.wx.cloud.callFunction;const startRequests=[];let failOnce=true;
      global.wx.cloud.callFunction=async input=>{
        if(input.data.action==='startChecklistRun'){
          startRequests.push(input.data.requestId);
          if(failOnce){failOnce=false;return {result:{success:false,code:'INTERNAL',error:'服务暂不可用',retryable:true}};}
        }
        return baseCall(input);
      };
      try{
        const retryPage=makePage();retryPage.onLoad({checklistId:retryId});await retryPage.onShow();
        assert.equal(retryPage.data.loading,false);assert.equal(retryPage.data.mode,'start-error');assert.equal(retryPage.data.error,'暂时没能进入核对，请重试');assert.equal(retryPage.data.run,null);
        assert.equal((await f.task()({action:'getChecklists'})).data.checklists.find(row=>row._id===retryId).activeRun,null);
        await retryPage.retryLoad();
        assert.equal(retryPage.data.mode,'active');assert.equal(retryPage.data.run.total,2);assert.equal(startRequests.length,2);assert.equal(startRequests[0],startRequests[1]);
      }finally{global.wx.cloud.callFunction=baseCall;}
    });
    await ok('页内核对被另一台设备结束时只读展示已完成快照，不自动新开一轮',async()=>{
      let r=await f.task()(f.request('createChecklist',{name:'体检',items:[{content:'身份证'},{content:'医保卡'}],source:'ai'}));const externalId=r.data.checklist._id;
      const external=makePage();external.onLoad({checklistId:externalId});await external.onShow();const runId=external.data.run._id;
      await f.task()(f.request('completeChecklistRun',{checklistId:externalId,runId,revision:external.data.revision}));
      await external.onShow();
      assert.equal(external.data.mode,'completed');assert.equal(external.data.completion._id,runId);assert.equal(external.data.run,null);
      assert.equal((await f.task()({action:'getChecklists'})).data.checklists.find(row=>row._id===externalId).activeRun,null,'外部结束后不应自动创建下一轮');
    });
    await ok('连续勾选即时反馈并合并批量写回；同步期间继续点按不丢状态',async()=>{
      let r=await f.task()(f.request('createChecklist',{name:'采购',items:[{content:'牛奶'},{content:'鸡蛋'},{content:'面包'}],source:'ai'}));const batchId=r.data.checklist._id;
      const batch=makePage();batch.onLoad({checklistId:batchId});await batch.onShow();
      const baseCall=global.wx.cloud.callFunction;const calls=[];let release;
      global.wx.cloud.callFunction=async input=>{
        if(input.data.action==='setChecklistRunItemsChecked'){
          calls.push(structuredClone(input.data));
          if(calls.length===1)await new Promise(resolve=>{release=resolve;});
        }
        return baseCall(input);
      };
      try{
        const [first,second,third]=batch.data.run.items;
        batch.onToggle({currentTarget:{dataset:{id:first.runItemId}}});
        batch.onToggle({currentTarget:{dataset:{id:second.runItemId}}});
        assert.equal(batch.data.run.checked,2,'点按后不等待网络立即更新');assert.equal(batch.data.run.items[0].checked,true);assert.equal(batch.data.run.items[1].checked,true);assert.equal(calls.length,0);
        const flushing=batch._flushChecklistSync();
        assert.equal(calls.length,1);assert.equal(calls[0].updates.length,2);assert.deepEqual(calls[0].updates.map(row=>row.checked),[true,true]);
        batch.onToggle({currentTarget:{dataset:{id:first.runItemId}}});
        assert.equal(batch.data.run.checked,1);assert.equal(batch.data.run.items[0].checked,false);
        release();assert.equal(await flushing,true);
        assert.equal(calls.length,2);assert.deepEqual(calls[1].updates,[{runItemId:first.runItemId,checked:false}]);
        const persisted=await f.task()({action:'getChecklistRun',checklistId:batchId});
        assert.equal(persisted.data.run.items.find(row=>row.runItemId===first.runItemId).checked,false);
        assert.equal(persisted.data.run.items.find(row=>row.runItemId===second.runItemId).checked,true);
        assert.equal(persisted.data.run.items.find(row=>row.runItemId===third.runItemId).checked,false);
        batch.onToggle({currentTarget:{dataset:{id:third.runItemId}}});
        assert.equal(batch.data.run.checked,2);
        await batch.onFinish();
        assert.equal(batch.data.mode,'completed');assert.equal(batch.data.completion.checked,2);
        assert.equal(calls.length,3);assert.deepEqual(calls[2].updates,[{runItemId:third.runItemId,checked:true}]);
      }finally{global.wx.cloud.callFunction=baseCall;}
    });
    await ok('核对页卸载后仍会写完在途批次和后续勾选，只停止更新页面',async()=>{
      let r=await f.task()(f.request('createChecklist',{name:'系统返回',items:[{content:'门锁'},{content:'燃气'},{content:'窗户'}],source:'ai'}));const unloadId=r.data.checklist._id;
      const leaving=makePage();leaving.onLoad({checklistId:unloadId});await leaving.onShow();
      const baseCall=global.wx.cloud.callFunction;const calls=[];let release;
      global.wx.cloud.callFunction=async input=>{
        if(input.data.action==='setChecklistRunItemsChecked'){
          calls.push(structuredClone(input.data));
          if(calls.length===1)await new Promise(resolve=>{release=resolve;});
        }
        return baseCall(input);
      };
      try{
        const [first,second]=leaving.data.run.items;
        leaving.onToggle({currentTarget:{dataset:{id:first.runItemId}}});
        const flushing=leaving._flushChecklistSync();
        assert.equal(calls.length,1);assert.equal(calls[0].updates.length,1);
        leaving.onToggle({currentTarget:{dataset:{id:second.runItemId}}});
        leaving.onUnload();
        release();assert.equal(await flushing,true);
        assert.equal(calls.length,2);assert.deepEqual(calls[1].updates,[{runItemId:second.runItemId,checked:true}]);
        const persisted=await f.task()({action:'getChecklistRun',checklistId:unloadId});
        assert.equal(persisted.data.run.items.find(row=>row.runItemId===first.runItemId).checked,true);
        assert.equal(persisted.data.run.items.find(row=>row.runItemId===second.runItemId).checked,true);
      }finally{global.wx.cloud.callFunction=baseCall;}
    });
    await ok('已完成清单再次点开自动开始全新未勾选下一轮',async()=>{
      let r=await f.task()(f.request('createChecklist',{name:'复购',items:[{content:'牛奶'},{content:'面包'}],source:'ai'}));const repeatId=r.data.checklist._id;
      r=await f.task()(f.request('startChecklistRun',{checklistId:repeatId,revision:r.data.revision}));const firstRun=r.data.run;
      r=await f.task()(f.request('setChecklistRunItemChecked',{checklistId:repeatId,runId:firstRun._id,runItemId:firstRun.items[0].runItemId,checked:true,revision:r.data.revision}));
      await f.task()(f.request('completeChecklistRun',{checklistId:repeatId,runId:firstRun._id,revision:r.data.revision}));
      const before=await f.task()({action:'getChecklists'});const completedRow=before.data.checklists.find(row=>row._id===repeatId);assert.equal(completedRow.activeRun,null);assert.equal(completedRow.lastCompletedRun.runId,firstRun._id);assert.equal(completedRow.lastCompletedRun.checked,1);
      const next=makePage();next.onLoad({checklistId:repeatId});await next.onShow();
      assert.equal(next.data.mode,'active');assert.notEqual(next.data.run._id,firstRun._id);assert.equal(next.data.run.checked,0);assert.equal(next.data.run.total,2);
      const after=await f.task()({action:'getChecklists'});const restarted=after.data.checklists.find(row=>row._id===repeatId);assert.equal(restarted.activeRun.runId,next.data.run._id);assert.equal(restarted.activeRun.checked,0);assert.equal(restarted.lastCompletedRun.runId,firstRun._id);
    });
    await ok('清单首版静态边界：核对/管理无时间与日历入口，场景已退场',async()=>{
      const root=path.resolve(__dirname,'..');
      for(const rel of ['miniprogram/pages/checklist-run/index.wxml','miniprogram/components/checklist-manage-sheet/index.wxml']){
        const s=fs.readFileSync(path.join(root,rel),'utf8');assert.equal(/手机日历|添加到日历|planned_at|time_text|时间/.test(s),false,rel);assert.equal(s.includes('场景'),false);
      }
      const app=JSON.parse(fs.readFileSync(path.join(root,'miniprogram/app.json'),'utf8'));assert.ok(app.pages.includes('pages/checklist-run/index'));assert.equal(app.pages.includes('pages/scene-manage/index'),false);assert.equal(fs.existsSync(path.join(root,'miniprogram/pages/scene-manage/index.js')),false);
      const run=fs.readFileSync(path.join(root,'miniprogram/pages/checklist-run/index.wxml'),'utf8');assert.ok(run.includes('已记入清单记录')&&run.includes('下次核对时也会出现'));
      assert.equal(run.includes('bindtap="onStart"'),false);assert.equal(run.includes('开始核对</button>'),false);assert.equal(run.includes('preview-card'),false);
      assert.ok(run.includes('class="run-check {{item.checked?\'checked\':\'\'}}"'));assert.equal(run.includes("item.checked?'circle-check-big':'circle-dot'"),false);assert.equal(run.includes('savedBanner'),false);assert.equal(run.includes('saved-feedback'),false);
      assert.ok(run.includes('wx:if="{{mode!==\'completed\'}}" class="navbar"'));assert.ok(run.includes('class="content completion-scroll"')&&run.includes('class="completion-summary"')&&run.includes('class="done-copy-block"'));assert.ok(run.includes('name="task-alt"')&&run.includes('{{completion.summary}}'));
      const runCss=fs.readFileSync(path.join(root,'miniprogram/pages/checklist-run/index.wxss'),'utf8');assert.ok(runCss.includes('.completion-scroll')&&runCss.includes('.completion { min-height:100%')&&runCss.includes('.completion-summary')&&runCss.includes('.done-copy-block'));
      assert.ok(runCss.includes('.run-check { width:18px; height:18px;')&&runCss.includes('border:1.5px solid var(--color-text-muted)')&&runCss.includes('.run-check.checked::after'));assert.equal(runCss.includes('.run-check { width:44rpx'),false);assert.equal(runCss.includes('border:3rpx'),false);
      const icons=require('../miniprogram/components/jott-icon/icons-data').TEMPLATES;assert.ok(icons['task-alt']&&icons['task-alt'].includes('10.59 16.6'));
    });
    console.log('[check-checklist-pages] '+passed+' passed');
  }finally{Date.now=realNow;}
})().catch(e=>{console.error(e);process.exit(1);});
