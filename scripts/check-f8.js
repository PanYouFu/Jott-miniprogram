'use strict';
const assert=require('assert/strict');
const fs=require('fs');
const path=require('path');
const ROOT=path.resolve(__dirname,'..');
const taskViews=require('../cloudfunctions/taskCrud/task-views');
const clientHistory=require('../miniprogram/utils/history');
let passed=0;async function ok(name,fn){await fn();passed+=1;console.log('  ✓ '+name);}
(async()=>{
  console.log('[check-f8] domain');
  await ok('事项历史倒序、排除日常与撤销目标，无场景依赖',async()=>{
    const at=new Date('2026-12-22T10:00:00Z');const task={_id:'a',uid:'u',kind:'oneoff',completed_at:at,status:'done'};
    const rows=[task,{...task,_id:'b'},{...task,_id:'c',kind:'routine'},{...task,_id:'d',completed_at:new Date(+at-1)},{...task,_id:'e',status:'pending'}];
    const read=options=>taskViews.getHistoryView(rows,at,options);
    assert.deepEqual(read({undoTaskId:'b'}).records.map(t=>t._id),['a','d']);assert.deepEqual(read({}).records.map(t=>t._id),['b','a','d']);
    const first=read({limit:2});assert(first.hasMore);assert.equal(read({skip:first.nextSkip}).records[0]._id,'d');assert.equal(Object.hasOwn(read({}).records[0],'sceneLabel'),false);
  });
  await ok('客户端事项/清单分别归一，按 UTC+8 跨月分组且清单摘要真实',async()=>{
    const items=[{_id:'a',content:'交电费',kind:'oneoff',status:'done',completed_at:'2026-12-31T16:30:00Z'},{_id:'b',content:'取件',kind:'oneoff',status:'done',completed_at:'2026-10-30T12:00:00Z'}].map(clientHistory.normalizeHistoryRecord);
    const g1=clientHistory.groupHistory(items,new Date('2027-01-03T00:00:00Z'));assert.deepEqual(g1.map(g=>g.label),['本月','2026 年 10 月']);assert.equal(items[0].dateLabel,'1月1日');assert.equal(Object.hasOwn(items[0],'sceneLabel'),false);
    const run=clientHistory.normalizeChecklistHistoryRecord({runId:'r1',checklistId:'deleted',checklistName:'露营',checked:2,total:5,completed_at:'2026-11-23T04:00:00Z'});
    assert.equal(run.title,'露营核对');assert.equal(run.summary,'2/5 项已准备');assert.equal(run.dateLabel,'11月23日');
    const merged=clientHistory.mergeHistoryPage([run],[{...run,checked:2}]);assert.equal(merged.length,1);
  });
  console.log('[check-f8] history page');
  let def;global.Page=v=>{def=v;};global.getApp=()=>({globalData:{currentUser:{uid:'u1'}}});global.getCurrentPages=()=>[{}];
  const nav=[];const responses={};
  global.wx={getWindowInfo:()=>({windowWidth:375,statusBarHeight:24}),getMenuButtonBoundingClientRect:()=>({top:26,height:32,left:280}),getStorageSync:()=>null,setStorageSync:()=>{},reLaunch:()=>{},navigateBack:()=>{},
    cloud:{callFunction:async({data})=>{
      if(responses[data.action])return {result:await responses[data.action](data)};
      if(data.action==='getHistory'&&data.category==='items')return {result:{success:true,data:{records:[{_id:'t1',content:'交电费',kind:'oneoff',status:'done',completed_at:'2026-12-18T04:00:00Z'}],hasMore:false,nextSkip:1,revision:1}}};
      if(data.action==='getHistory'&&data.category==='checklists')return {result:{success:true,data:{records:[{runId:'r1',checklistId:'c1',checklistName:'露营',checked:1,total:3,completed_at:'2026-12-12T04:00:00Z'}],hasMore:false,nextSkip:1,revision:1}}};
      if(data.action==='getChecklistRecord')return {result:{success:true,data:{record:{_id:'r1',checklistId:'c1',checklistName:'露营',status:'completed',items:[{runItemId:'i1',content:'帐篷',checked:true},{runItemId:'i2',content:'充电宝',checked:false},{runItemId:'i3',content:'手电',checked:false}],checked:1,total:3,started_at:'2026-12-12T03:00:00Z',completed_at:'2026-12-12T04:00:00Z'},revision:2}}};
      return {result:{success:false,code:'INTERNAL'}};
    }}};
  require('../miniprogram/pages/history/index');
  function page(){const p={...def,data:structuredClone(def.data),setData(patch){Object.assign(this.data,patch);}};return p;}
  await ok('事项记录只展示事项，清单记录单独展示并打开只读快照',async()=>{
    const p=page();p.onLoad({});await p.onShow();assert.equal(p.data.groups[0].items[0].content,'交电费');assert.equal(JSON.stringify(p.data.groups).includes('sceneLabel'),false);assert.equal(Object.hasOwn(p.data.groups[0].items[0],'sceneLabel'),false);
    await p.onCategory({currentTarget:{dataset:{category:'checklists'}}});assert.equal(p.data.category,'checklists');assert.equal(p.data.groups[0].items[0].title,'露营核对');assert.equal(p.data.groups[0].items[0].summary,'1/3 项已准备');
    await p.onOpenRecord({currentTarget:{dataset:{id:'r1'}}});assert.equal(p.data.snapshotVisible,true);assert.equal(p.data.snapshot.checklistName,'露营');assert.equal(p.data.snapshot.checked,1);assert.equal(p.data.snapshot.items[1].checked,false);p.onCloseSnapshot();assert.equal(p.data.snapshotVisible,false);
  });
  await ok('首屏失败与空分开，离页响应失效',async()=>{
    const p=page();p.onLoad({category:'items'});responses.getHistory=async()=>({success:false,code:'INTERNAL'});await p.onShow();assert.equal(p.data.loadError,true);assert.equal(p.data.empty,false);
    let release;responses.getHistory=()=>new Promise(r=>{release=r;});const pending=p.onShow();p.onHide();release({success:true,data:{records:[],hasMore:false,nextSkip:0,revision:1}});await pending;assert.deepEqual(p.data.groups,[]);
  });
  await ok('静态约束：历史标题/双分类/无场景标签/内容不截断',async()=>{
    const wxml=fs.readFileSync(path.join(ROOT,'miniprogram/pages/history/index.wxml'),'utf8');const wxss=fs.readFileSync(path.join(ROOT,'miniprogram/pages/history/index.wxss'),'utf8');
    assert.ok(wxml.includes('历史记录')&&wxml.includes('事项记录')&&wxml.includes('清单记录'));assert.equal(wxml.includes('sceneLabel'),false);assert.ok(wxml.includes('snapshotVisible'));
    assert.equal(/text-overflow:ellipsis/.test(wxss.replace(/\s/g,'')),false);
  });
  console.log('[check-f8] '+passed+' passed');
})().catch(e=>{console.error(e);process.exit(1);});
