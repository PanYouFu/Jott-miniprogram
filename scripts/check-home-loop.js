'use strict';
const assert=require('assert/strict');
const {setup,UID_A}=require('./fixtures/interaction');
const {SUCCESS_TEXT}=require('../miniprogram/utils/phone-calendar');
let passed=0;async function ok(name,fn){await fn();passed+=1;console.log('  ✓ '+name);}
(async()=>{
  const f=setup();const {task,request}=f;const realNow=Date.now;Date.now=()=>f.now().getTime();
  const storage=new Map();const calendarCalls=[];
  const app = { globalData: { currentUser: { uid: UID_A } } };
  global.getApp=()=>app;
  const shareMenus = [];
  let pageDef,componentDef;
  global.Page=v=>{pageDef=v;};global.Component=v=>{componentDef=v;};
  const invoke=async({name,data})=>({result:await task()({...data,platformTrace:'x'})});
  global.wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),cloud:{callFunction:invoke},
    getWindowInfo:()=>({windowWidth:375,windowHeight:812,statusBarHeight:44}),getMenuButtonBoundingClientRect:()=>({left:276,top:48,height:32}),
    showShareMenu:options=>shareMenus.push(options.menus),
    canIUse:()=>true,addPhoneCalendar:o=>{calendarCalls.push({method:'once',o});o.success({});},addPhoneRepeatCalendar:o=>{calendarCalls.push({method:'daily',o});o.success({});},showToast(){}};
  require('../miniprogram/pages/home/index');require('../miniprogram/components/calendar-result-sheet/index');
  const homeDef=pageDef,calDef=componentDef;
  function makePage(){const p={...homeDef,data:structuredClone(homeDef.data),setData(patch,cb){Object.assign(this.data,patch);if(cb)cb();}};p._initVoice=()=>{};return p;}
  const page=makePage();page.onLoad();
  try{
    await ok('首页两种分享均提供固定品牌卡，不携带用户数据', () => {
      const card = { title: 'Jott · 记一下', imageUrl: '/images/jott_logo.png' };
      assert.deepEqual(shareMenus, [['shareAppMessage', 'shareTimeline']]);
      const privateData = { content: '私人事项', uid: UID_A };
      Object.assign(page.data, { nowItems: [privateData], uid: UID_A });
      try {
        assert.deepEqual(page.onShareAppMessage(), { ...card, path: '/pages/home/index' });
        assert.deepEqual(page.onShareTimeline(), { ...card, query: 'from=timeline' });
      } finally {
        Object.assign(page.data, { nowItems: [], uid: '' });
      }
    });

    await ok('朋友圈预览跳过账号和语音，通过微信进入完整首页会恢复初始化', async () => {
      let appDef;
      global.App = definition => { appDef = definition; };
      require('../miniprogram/app');
      delete global.App;

      const preview = makePage();
      const failIfCalled = () => assert.fail('单页模式应跳过普通首页初始化');
      preview._initVoice = failIfCalled;
      preview._metrics = failIfCalled;
      preview.refreshNow = failIfCalled;
      preview.refreshChecklists = failIfCalled;
      try {
        appDef.onLaunch.call(app, { scene: 1154 });
        appDef.onShow.call(app);
        preview.onLoad();
        preview.onShow();
        preview.onResize();
        preview.onHide();
        preview.onUnload();

        assert.deepEqual(preview.data.timelinePreview, { title: 'Jott · 记一下', imageUrl: '/images/jott_logo.png' });
        assert.deepEqual(shareMenus, [['shareAppMessage', 'shareTimeline']]);
        assert.equal(app.userReady, undefined);
        assert.equal(app._hasShown, undefined);
        assert.equal(preview._completion, undefined);
        assert.equal(storage.has('jott.homeTips.v2'), false);
      } finally {
        delete app.isTimelinePreview;
      }

      const normalApp = {};
      const cloud = wx.cloud;
      let initialized = false;
      wx.cloud = {
        init() { initialized = true; },
        async callFunction() { return { result: { success: true, user: { uid: UID_A } } }; }
      };
      try {
        appDef.onLaunch.call(normalApp, { scene: 1155 });
        assert.equal(normalApp.isTimelinePreview, false);
        assert.equal(initialized, true);
        await normalApp.userReady;
        assert.equal(normalApp.globalData.currentUser.uid, UID_A);
      } finally {
        wx.cloud = cloud;
      }
    });

    await ok('空账号固定显示记一下/清单双入口与稿子同款提示条；无事项不出现手势提示',async()=>{
      await page.onShow();assert.equal(page.data.tab,'now');assert.equal(page.data.nowLoaded,true);assert.equal(page.data.checkLoaded,true);assert.equal(page.data.nowItems.length,0);assert.equal(page.data.checklists.length,0);assert.equal(page.data.hasActiveChecklist,false);
      assert.equal(page.data.gestureHint,false,'空账号不显示没有指向对象的右滑提示');assert.equal(storage.get('jott.homeGestureHint.v1'),undefined,'没有事项时不消耗手势提示展示次数');
      assert.equal(Object.hasOwn(page.data,'sceneId'),false);assert.equal(Object.hasOwn(page.data,'showScenes'),false);
      const wxml=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxml','utf8');const homeCss=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxss','utf8');
      assert.ok(wxml.includes('<text>记一下</text>')&&wxml.includes('清单')&&wxml.includes('说一句，生成清单')&&wxml.includes('记一下日常'));assert.equal(wxml.includes('现在'),false,'一级入口统一叫「记一下」，不再出现「现在」');assert.equal(wxml.includes('场景'),false);assert.equal(wxml.includes('getSceneView'),false);
      assert.ok(wxml.includes('class="now-guide"')&&wxml.includes('点下方「记一下」写一句，或按住麦克风直接说。'),'空账号给出明确的新手操作指引');
      assert.ok(wxml.includes('<button class="help-link" aria-label="使用小贴士" bindtap="onOpenTips">')&&wxml.includes('<jott-icon name="lightbulb" size="42" color="secondary"/>'),'顶部灯泡入口打开使用小贴士');
      assert.ok(require('../miniprogram/components/jott-icon/icons-data').TEMPLATES.lightbulb,'提供独立的小贴士灯泡图标');
      assert.ok(wxml.includes('wx:if="{{guideTipVisible}}" class="guide-strip"')&&wxml.includes('bindtap="onNextGuideTip"'),'单行提示条按稿子可轻点切下一条');
      assert.ok(wxml.includes('wx:for="{{guideDots}}" wx:key="id" class="guide-dot {{item.active?\'active\':\'\'}}"')&&wxml.includes('<text class="guide-next-hint">轻点看下一条</text>')&&wxml.includes('bindtap="onCloseGuideTip" aria-label="关闭提示"'),'四点进度、轻点看下一条与关闭按钮齐备');
      assert.ok(homeCss.includes('.guide-strip {')&&homeCss.includes('.guide-dot.active { width:12px; background:var(--color-primary); }')&&homeCss.includes('.guide-strip-close {')&&homeCss.includes('.help-link {'));
      assert.equal(page.data.guideTipVisible,true,'第1次打开首页展示日历技巧');assert.equal(page.data.guideTip.title,'日历');assert.equal(page.data.guideTip.icon,'event');assert.equal(page.data.guideTip.body,'说清哪天和几点，自动识别，保存后能加进手机日历。');
      assert.deepEqual(page.data.guideDots.map(dot=>dot.active),[true,false,false,false]);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:1,current:'calendar'});
      assert.equal(page.data.tips.length,4);assert.deepEqual(page.data.tips.map(tip=>tip.title),['日历','语音','清单','日常']);assert.deepEqual(page.data.tips.map(tip=>tip.question),['想加进手机日历？','懒得打字？','出门怕漏带？','每天都要做的？']);assert.deepEqual(page.data.tips.map(tip=>tip.body),['说清哪天和几点，自动识别，保存后能加进手机日历。','按住麦克风说一句就行。','常带的东西说一句就能存成清单，出门前照着核对。','用「记一下日常」，今天完成，明天还会出现。']);
      page.onOpenTips();assert.equal(page.data.tipsSheetVisible,true);page.onCloseTips();assert.equal(page.data.tipsSheetVisible,false);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:1,current:'calendar'},'查看小贴士不消耗引导次数');
      assert.ok(wxml.includes('wx:if="{{tipsSheetVisible}}" class="tips-mask"')&&wxml.includes('class="tips-sheet" role="dialog" aria-modal="true" aria-label="使用小贴士"')&&wxml.includes('<text class="tips-title">使用小贴士</text>')&&wxml.includes('<view class="tips-item-title">{{item.question}}</view><view class="tips-item-body">{{item.body}}</view>')&&wxml.includes('bindtap="onCloseTips">知道了</button>'),'使用小贴士浮层按新稿改为问题标题加说明的无卡片列表');
      assert.equal(wxml.includes('tips-item-icon'),false,'新稿浮层列表不再使用图标与浅底卡片');
      assert.ok(homeCss.includes('.tips-mask {')&&homeCss.includes('.tips-sheet {')&&homeCss.includes('.tips-list { display:flex; flex-direction:column; gap:16px; }')&&homeCss.includes('.tips-item { display:flex; flex-direction:column; gap:2px; }')&&homeCss.includes('.tips-item-body { font-size:13px; line-height:21px;')&&homeCss.includes('.tips-ok {'));
    });

    await ok('整条提示按进入首页累计3次；轻点切下一条不消耗次数，3次后不再展示',async()=>{
      await page.refreshNow();assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:1,current:'calendar'},'同一次打开内刷新不重复计数');
      const expectTip=(title,icon,active)=>{assert.equal(page.data.guideTipVisible,true);assert.equal(page.data.guideTip.title,title);assert.equal(page.data.guideTip.icon,icon);assert.deepEqual(page.data.guideDots.map(dot=>dot.active),active);};
      page.onNextGuideTip();expectTip('语音','mic',[false,true,false,false]);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:1,current:'voice'},'轻点下一条只切内容，不增加展示次数');
      page.onNextGuideTip();expectTip('清单','format_list_bulleted',[false,false,true,false]);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:1,current:'list'});
      page.onNextGuideTip();expectTip('日常','autorenew',[false,false,false,true]);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:1,current:'daily'});
      page.onNextGuideTip();expectTip('日历','event',[true,false,false,false]);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:1,current:'calendar'},'一圈切回日历仍只有1次进入计数');
      page.onOpenTips();page.onCloseTips();assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:1,current:'calendar'},'查看使用小贴士不消耗次数');
      page.onCloseGuideTip();assert.equal(page.data.guideTipVisible,false,'点关闭只隐藏当次');assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:1,current:'calendar'});
      await page.onShow();expectTip('日历','event',[true,false,false,false]);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:2,current:'calendar'},'第2次进入首页仍展示并累计');
      page.onNextGuideTip();expectTip('语音','mic',[false,true,false,false]);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:2,current:'voice'});
      await page.onShow();expectTip('语音','mic',[false,true,false,false]);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:3,current:'voice'},'第3次进入首页仍展示并累计到3');
      page.onNextGuideTip();expectTip('清单','format_list_bulleted',[false,false,true,false]);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:3,current:'list'},'第3次展示当次仍可切换，不增加次数');
      page.onNextGuideTip();expectTip('日常','autorenew',[false,false,false,true]);
      page.onNextGuideTip();expectTip('日历','event',[true,false,false,false]);
      page.onCloseGuideTip();assert.equal(page.data.guideTipVisible,false);
      await page.onShow();assert.equal(page.data.guideTipVisible,false,'累计进入3次后，第4次进入不再展示提示条');assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:3,current:'calendar'},'展示次数封顶为3');
      await page.refreshNow();assert.equal(page.data.guideTipVisible,false);assert.deepEqual(storage.get('jott.homeTips.v2'),{opened:3,current:'calendar'});
    });

    await ok('顶部问候语后是线框“我的”，右侧帮助与历史记录入口可用',async()=>{
      const wxml=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxml','utf8');
      assert.ok(wxml.includes('<view class="topbar-left"><text class="greeting">{{greeting}}</text><button aria-label="我的" class="profile" bindtap="onTapSettings"><jott-icon name="person-outline"'));
      assert.ok(wxml.includes('<view class="topbar-right"><button class="help-link" aria-label="使用小贴士" bindtap="onOpenTips">')&&wxml.includes('<button class="history-link" bindtap="onTapHistory">历史记录</button>'));
      assert.ok(wxml.indexOf('{{greeting}}')<wxml.indexOf('aria-label="我的"'));
      const icons=require('../miniprogram/components/jott-icon/icons-data').TEMPLATES;
      assert.ok(icons['person-outline']&&icons['person-outline'].includes('fill="none"')&&icons['person-outline'].includes('stroke="{color}"'));
      const nav=[];wx.navigateTo=o=>nav.push(o);page.onTapSettings();page.onTapHistory();
      assert.deepEqual(nav.map(o=>o.url),['/pages/settings/index','/pages/history/index']);
    });

    await ok('记一下按今天/接下来/还没定时间分组；明确时刻、仅日期、模糊时间保留不同标签',async()=>{
      const base=Date.parse('2026-12-22T04:00:00Z');
      await task()(request('commitReview',{source:'text',items:[
        {clientItemId:'a',content:'交电费',planned_at:new Date(base+3600000).toISOString(),planned_date:null,time_text:null,routine:false},
        {clientItemId:'b',content:'明天开会',planned_at:null,planned_date:'2026-12-23',time_text:null,routine:false},
        {clientItemId:'c',content:'周末露营',planned_at:null,planned_date:null,time_text:'周末',routine:false}
      ]}));await page.refreshNow();
      assert.deepEqual(page.data.nowGroups.map(g=>g.label),['今天','接下来','还没定时间']);
      assert.equal(page.data.nowGroups[0].items[0].timeText,'13:00');assert.equal(page.data.nowGroups[1].items[0].timeText,'明天');assert.equal(page.data.nowGroups[2].items[0].timeText,'周末');
      assert.equal(JSON.stringify(page.data.nowItems).includes('sceneLabel'),false);assert.equal(page.data.nowTotal,3);
      assert.equal(page.data.gestureHint,true,'首次出现事项时显示操作提示');assert.equal(page.data.gestureHintText,'轻点查看，右滑完成');assert.equal(page.data.gestureHintGroup,'today','有今天分组时手势提示挂在今天标题右侧，不单独占行');assert.equal(storage.get('jott.homeGestureHint.v1'),1,'出现事项后展示手势提示计1次');
      const first=page.data.nowItems[0]._id;const snap=page._removeForCompletion(first);assert.equal(page.data.nowItems.length,2);page._restoreCompletedItem(snap);assert.equal(page.data.nowItems.length,3);
    });

    await ok('接下来按计划日期/时刻升序而非添加顺序；仅日期按UTC+8零点；首页与全部一致',async()=>{
      const base=f.now().getTime();
      const save=async(clientItemId,content,fields)=>task()(request('commitReview',{source:'text',items:[{clientItemId,content,planned_at:null,planned_date:null,time_text:null,routine:false,...fields}]}));
      f.advance(1000);await save('late-first','晚些但先添加',{planned_at:new Date(base+46*3600000).toISOString()});
      f.advance(1000);await save('afternoon-second','明天下午三点',{planned_at:new Date(base+27*3600000).toISOString()});
      f.advance(1000);await save('date-third','后天仅日期',{planned_date:'2026-12-24'});
      await page.refreshNow();
      const upcoming=page.data.nowGroups.find(group=>group.key==='upcoming');assert.ok(upcoming);
      assert.deepEqual(upcoming.items.map(row=>row.content),['明天开会','明天下午三点','后天仅日期','晚些但先添加']);
      const all=await task()({action:'getAllView',limit:30});
      const allUpcoming=['tomorrow','later'].flatMap(key=>all.data.groups.find(group=>group.key===key).items.map(row=>row._id));
      assert.deepEqual(upcoming.items.map(row=>row._id),allUpcoming,'首页接下来与全部对应组拼接后的计划时间顺序一致');
    });

    await ok('手势提示只在有事项时出现并累计展示3次；收起、点开详情只影响当次',async()=>{
      const wxml=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxml','utf8');const css=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxss','utf8');
      assert.ok(wxml.includes('<view class="section-head"><view class="section-label {{item.key===\'anytime\'?\'muted\':\'\'}}">{{item.label}}</view><view wx:if="{{gestureHint && gestureHintGroup===item.key}}" class="gesture-hint-inline"')&&wxml.includes('{{gestureHintText}}')&&wxml.includes('bindtap="dismissGestureHint" aria-label="收起手势提示"'));
      assert.equal(wxml.includes('class="gesture-hint"')||wxml.includes('dismissGestureHint">知道了'),false,'手势提示不再作为独立一行渲染');
      assert.ok(css.includes('.section-head {')&&css.includes('.gesture-hint-inline {')&&css.includes('.gesture-hint-dismiss {'));
      assert.equal(page.data.gestureHint,true);assert.equal(page.data.gestureHintGroup,'today');assert.equal(page.data.gestureHintText,'轻点查看，右滑完成');assert.equal(storage.get('jott.homeGestureHint.v1'),1);
      page.dismissGestureHint();assert.equal(page.data.gestureHint,false);assert.equal(storage.get('jott.homeGestureHint.v1'),1,'收起当次不增加次数，也不取消后续两次');
      await page.refreshNow();assert.equal(page.data.gestureHint,false,'同一次打开内刷新不重复弹出');assert.equal(storage.get('jott.homeGestureHint.v1'),1);
      await page.onShow();assert.equal(page.data.gestureHint,true,'第2次打开且有事项继续展示');assert.equal(storage.get('jott.homeGestureHint.v1'),2);
      const target=page.data.nowItems[0];page.onHomeTaskTap({currentTarget:{dataset:{id:target._id}}});
      assert.equal(page.data.detailVisible,true);assert.equal(page.data.detailTaskId,target._id);assert.equal(page.data.gestureHint,false);assert.equal(page.data.gestureHintGroup,'');assert.equal(storage.get('jott.homeGestureHint.v1'),2);
      assert.equal(page.data.detailPreview.content,target.content);
      page.onDetailClose();assert.equal(page.data.detailPreview,null);
      await page.refreshNow();assert.equal(page.data.gestureHint,false,'同一次打开点开详情后不重新弹出');
      await page.onShow();assert.equal(page.data.gestureHint,true,'第3次打开且有事项仍展示');assert.equal(page.data.gestureHintGroup,'today');assert.equal(storage.get('jott.homeGestureHint.v1'),3);
      page.dismissGestureHint();assert.equal(page.data.gestureHint,false);
      await page.onShow();assert.equal(page.data.gestureHint,false,'3次展示完成后，再打开不再出现');assert.equal(storage.get('jott.homeGestureHint.v1'),3,'展示次数封顶为3');
      await page.refreshNow();assert.equal(page.data.gestureHint,false);
    });

    await ok('详情保存回传 keepOpen 控制是否关闭：时间改动激活日历保持打开，普通保存仍关闭',async()=>{
      const target=page.data.nowItems[0];page.onHomeTaskTap({currentTarget:{dataset:{id:target._id}}});assert.equal(page.data.detailVisible,true);
      await page.onDetailSaved({detail:{taskId:target._id,keepOpen:true,calendar:{mode:'once',title:target.content,startAt:new Date(Date.now()+3600000).toISOString(),clock:null}}});assert.equal(page.data.detailVisible,true,'可加日历的时间改动后详情保持打开');assert.equal(page.data.detailTaskId,target._id);
      await page.onDetailSaved({detail:{taskId:target._id,keepOpen:false}});assert.equal(page.data.detailVisible,false,'普通保存仍关闭详情');assert.equal(page.data.detailTaskId,'');
    });

    await ok('首页日常事项保留时间并显示 autorenew 循环图标和每天',async()=>{
      const base=Date.parse('2026-12-22T04:00:00Z');
      await task()(request('commitReview',{source:'text',items:[{clientItemId:'r1',content:'吃维生素',planned_at:new Date(base+3600000).toISOString(),planned_date:null,time_text:null,routine:true}]}));
      await page.refreshNow();
      const routine=page.data.nowItems.find(row=>row.content==='吃维生素');
      assert.ok(routine);assert.equal(routine.kind,'routine');assert.equal(routine.timeText,'13:00');
      const wxml=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxml','utf8');const css=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxss','utf8');
      assert.ok(wxml.includes("task.kind==='routine'")&&wxml.includes('class="task-daily"')&&wxml.includes('name="autorenew"')&&wxml.includes('<text>每天</text>'));
      assert.ok(css.includes('.task-meta')&&css.includes('.task-daily'));
    });

    await ok('首页今天与全部今天的待办内容和顺序一致；超过5条不截断；过期单列以往',async()=>{
      const base=Date.parse('2026-12-22T04:00:00Z');
      await task()(request('commitReview',{source:'text',items:[
        {clientItemId:'h1',content:'今日上午',planned_at:new Date(base-3600000).toISOString(),planned_date:null,time_text:null,routine:false},
        {clientItemId:'h2',content:'今日下午',planned_at:new Date(base+3600000).toISOString(),planned_date:null,time_text:null,routine:false},
        {clientItemId:'h3',content:'今日日期',planned_at:null,planned_date:'2026-12-22',time_text:null,routine:false},
        {clientItemId:'h4',content:'昨日遗留',planned_at:null,planned_date:'2026-12-21',time_text:null,routine:false},
        {clientItemId:'h5',content:'明日计划',planned_at:null,planned_date:'2026-12-23',time_text:null,routine:false},
        {clientItemId:'h6',content:'以后再说',planned_at:null,planned_date:'2026-12-25',time_text:null,routine:false},
        {clientItemId:'h7',content:'随手记',planned_at:null,planned_date:null,time_text:null,routine:false}
      ]}));
      await page.refreshNow();
      const all=await task()({action:'getAllView',limit:30});
      const allToday=all.data.groups.find(group=>group.key==='today').items.map(row=>row._id);
      const homeToday=page.data.nowGroups.find(group=>group.key==='today').items.map(row=>row._id);
      assert.deepEqual(homeToday,allToday,'首页今天必须与全部今天同内容同顺序');
      const past=page.data.nowGroups.find(group=>group.key==='past');const today=page.data.nowGroups.find(group=>group.key==='today');
      assert.ok(past&&past.items.some(row=>row.content==='昨日遗留'));assert.equal(today.items.some(row=>row.content==='昨日遗留'),false);
      assert.ok(page.data.nowItems.length>5,'首页不再只截前5条');
    });

    await ok('清单 Tab 显示名称/条目数/继续核对进度与状态点；进入核对或管理',async()=>{
      let r=await task()(request('createChecklist',{name:'露营',items:[{content:'帐篷'},{content:'充电宝'}],source:'ai'}));const id=r.data.checklist._id;
      r=await task()(request('startChecklistRun',{checklistId:id,revision:r.data.revision}));const run=r.data.run;
      await task()(request('setChecklistRunItemChecked',{checklistId:id,runId:run._id,runItemId:run.items[0].runItemId,checked:true,revision:r.data.revision}));
      const fakeEvent={currentTarget:{dataset:{tab:'checklists'}}};await page.onTab(fakeEvent);await page.refreshNow();
      assert.equal(page.data.tab,'checklists');assert.equal(page.data.checklists[0].name,'露营');assert.equal(page.data.checklists[0].itemCount,2);assert.equal(page.data.checklists[0].statusText,'继续核对 1/2');assert.equal(page.data.hasActiveChecklist,true);
      const nav=[];wx.navigateTo=o=>nav.push(o);page.onOpenChecklist({currentTarget:{dataset:{id}}});assert.equal(nav.at(-1).url,'/pages/checklist-run/index?checklistId='+id);
      page.onOpenManage({currentTarget:{dataset:{id}}});assert.equal(page.data.checklistManageVisible,true);page.onManageClose();assert.equal(page.data.checklistManageVisible,false);
    });

    await ok('清单列表已完成项排最下，带已完成标志和重新开始；未开始项保持普通样式',async()=>{
      let r=await task()(request('createChecklist',{name:'已完成清单',items:[{content:'身份证'},{content:'医保卡'}],source:'ai'}));const doneId=r.data.checklist._id;
      r=await task()(request('startChecklistRun',{checklistId:doneId,revision:r.data.revision}));const doneRun=r.data.run;
      await task()(request('completeChecklistRun',{checklistId:doneId,runId:doneRun._id,revision:r.data.revision}));
      await task()(request('createChecklist',{name:'未开始清单',items:[{content:'雨伞'}],source:'ai'}));
      await page.refreshChecklists();
      assert.deepEqual(page.data.checklists.map(row=>row.name),['露营','未开始清单','已完成清单']);
      const active=page.data.checklists.find(row=>row.name==='露营');const fresh=page.data.checklists.find(row=>row.name==='未开始清单');const done=page.data.checklists.find(row=>row.name==='已完成清单');
      assert.equal(active.completed,false);assert.equal(fresh.completed,false);assert.equal(fresh.statusText,'开始核对');
      assert.equal(done.completed,true);assert.equal(done.statusText,'已完成，重新开始');assert.equal(done.activeRun,null);assert.equal(done.lastCompletedRun.runId,doneRun._id);assert.equal(done.lastCompletedRun.total,2);
      const wxml=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxml','utf8');const css=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxss','utf8');
      assert.ok(wxml.includes("class=\"list-row {{item.completed?'completed':''}}\"")&&wxml.includes('completed-badge')&&wxml.includes('重新开始'));
      assert.ok(css.includes('.list-row.completed')&&css.includes('.completed-badge')&&css.includes('.restart-status'));
    });

    await ok('主操作随入口切换上下文，长按语音回填当前上下文',async()=>{
      let started;page.selectComponent=id=>id==='#capture'?{start:s=>{started=s;}}:null;
      await page.onTapJot();assert.deepEqual(started,{context:'checklistCreate'});
      page._handleVoiceFinal({text:'露营带帐篷'});assert.deepEqual(started,{context:'checklistCreate',voiceText:'露营带帐篷'});
      await page.onTab({currentTarget:{dataset:{tab:'now'}}});await page.onTapJot();assert.deepEqual(started,{context:'now'});await page.onDaily();assert.deepEqual(started,{context:'now',daily:true});
    });

    await ok('上一轮的麦克风权限检查返回时，松手后新按下的手指不会误触发录音',async()=>{
      let permission, starts=0;
      wx.getSetting=options=>{permission=options.success;};
      page._voiceSession={getState:()=> 'idle',touchStart(){},touchEnd(){},start(){starts++;}};
      const touch={touches:[{clientY:500}]};
      try{
        page.onVoiceTouchStart(touch);
        const pending=page.onLongPressJot();
        page.onVoiceTouchEnd();
        page.onVoiceTouchStart(touch);
        permission({authSetting:{'scope.record':true}});
        await pending;
        assert.equal(starts,0);
        await page.onLongPressJot();
        assert.equal(starts,1);
      }finally{
        page.onVoiceTouchEnd();
        page._voiceSession=null;
        page._voiceTapSuppressUntil=0;
        delete wx.getSetting;
      }
    });

    await ok('首页记一下卡片跟手右滑完成、3秒可撤销；纵滑/左滑/未过阈值不误完成',async()=>{
      const wxml=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxml','utf8');const css=require('fs').readFileSync(__dirname+'/../miniprogram/pages/home/index.wxss','utf8');
      assert.ok(wxml.includes('class="task-shell ')&&wxml.includes('class="task-behind"')&&wxml.includes('name="check"')&&wxml.includes('<text>完成</text>'));
      assert.ok(wxml.includes('bindtouchstart="onTaskTouchStart"')&&wxml.includes('bindtouchmove="onTaskTouchMove"')&&wxml.includes('bindtouchend="onTaskTouchEnd"')&&wxml.includes('bindtouchcancel="onTaskTouchCancel"'));
      assert.ok(css.includes('.task-shell')&&css.includes('.task-behind')&&css.includes('.task-shell.dragging .task-card')&&css.includes('.task-shell.leaving .task-card'));
      await task()(request('commitReview',{source:'text',items:[{clientItemId:'swipe-test',content:'右滑测试事项',planned_at:null,planned_date:null,time_text:null,routine:false}]}));
      await page.refreshNow();const target=page.data.nowItems.find(row=>row.content==='右滑测试事项');assert.ok(target);const id=target._id;const before=page.data.nowItems.length;
      const touch=(x,y)=>({currentTarget:{dataset:{id}},touches:[{clientX:x,clientY:y}]});
      page.onTaskTouchStart(touch(100,100));assert.equal(page.data.swipeId,id);assert.equal(page.data.swipeDragging,true);assert.equal(page.data.swipeOffset,0);
      page.onTaskTouchMove({touches:[{clientX:106,clientY:170}]});assert.equal(page._taskGesture.axis,'y');page.onTaskTouchEnd();
      assert.equal(page._didTaskSwipe,false,'纵滑不冒充横向手势');assert.equal(page.data.swipeDragging,false);assert.ok(page.data.nowItems.some(row=>row._id===id));assert.equal(page.data.undoVisible,false);
      page.onTaskTouchStart(touch(220,100));page.onTaskTouchMove({touches:[{clientX:100,clientY:102}]});assert.equal(page.data.swipeOffset,0);page.onTaskTouchEnd();
      assert.equal(page._didTaskSwipe,true);assert.ok(page.data.nowItems.some(row=>row._id===id));assert.equal(page.data.undoVisible,false);
      page.onHomeTaskTap({currentTarget:{dataset:{id}}});assert.equal(page.data.detailVisible,false,'横向手势后的合成点击不打开详情');assert.equal(page._didTaskSwipe,false);
      page.onTaskTouchStart(touch(100,100));page.onTaskTouchMove({touches:[{clientX:138,clientY:102}]});assert.equal(page.data.swipeOffset,38);page.onTaskTouchEnd();
      assert.equal(page.data.swipeOffset,0);assert.equal(page.data.swipeLeaving,false);assert.ok(page.data.nowItems.some(row=>row._id===id),'未过阈值回弹且不完成');assert.equal(page.data.undoVisible,false);
      page.onHomeTaskTap({currentTarget:{dataset:{id}}});assert.equal(page.data.detailVisible,false);assert.equal(page._didTaskSwipe,false);
      page.onTaskTouchStart(touch(100,100));page.onTaskTouchMove({touches:[{clientX:160,clientY:102}]});assert.equal(page.data.swipeOffset,60);page.onTaskTouchCancel();
      assert.equal(page.data.swipeOffset,0);assert.equal(page.data.swipeDragging,false);assert.ok(page.data.nowItems.some(row=>row._id===id));
      page.onTaskTouchStart(touch(100,100));page.onTaskTouchMove({touches:[{clientX:225,clientY:104}]});assert.equal(page._taskGesture.axis,'x');assert.equal(page.data.swipeOffset,125);
      const pending=page.onTaskTouchEnd();assert.equal(page.data.swipeLeaving,true);assert.equal(page.data.swipeOffset,124);assert.equal(storage.get('jott.homeGestureHint.v1'),3);assert.equal(storage.get('jott.gestureHint.v1'),undefined);assert.equal(page.data.gestureHint,false);
      await pending;assert.equal(page.data.nowItems.some(row=>row._id===id),false);assert.equal(page.data.nowTotal,before-1);assert.equal(page.data.undoVisible,true);assert.equal(page.data.undoTaskId,id);assert.ok(page.data.undoText.includes('右滑测试'));
      page._resetTaskSwipe();await page.onUndo();assert.equal(page.data.undoVisible,false);assert.ok(page.data.nowItems.some(row=>row._id===id),'撤销恢复原事项');
    });

    await ok('普通保存有候选才弹轻结果层；无候选/低版本不打扰；清单保存后留在首页刷新，不跳独立页',async()=>{
      page.onCaptureSaved({detail:{target:'items',taskIds:['x'],calendarCandidates:[{taskId:'x',mode:'once',title:'交电费',startAt:new Date(Date.parse('2026-12-22T04:00:00Z')+3600000).toISOString(),clock:null}]}});await new Promise(r=>setImmediate(r));
      assert.equal(page.data.calendarResultVisible,true);assert.equal(page.data.calendarCandidates.length,1);page.onCalendarResultClose();assert.equal(page.data.calendarResultVisible,false);
      page.onCaptureSaved({detail:{target:'items',taskIds:['y'],calendarCandidates:[]}});await new Promise(r=>setImmediate(r));assert.equal(page.data.calendarResultVisible,false);
      const nav=[];wx.navigateTo=o=>nav.push(o);await page.onCaptureSaved({detail:{target:'checklist',checklist:{_id:'cl1',name:'新清单'}}});assert.equal(nav.length,0,'清单保存后不再跳到独立的已保存页');assert.ok(page.data.checklists.some(row=>row.name==='露营'));
      wx.canIUse=()=>false;page._phoneCalendar=createPhoneCalendarForTest();page.onCaptureSaved({detail:{target:'items',taskIds:[],calendarCandidates:[{taskId:'z',mode:'once',title:'x',startAt:new Date(Date.now()+3600000).toISOString()}]}});assert.equal(page.data.calendarResultVisible,false);wx.canIUse=()=>true;
    });

    await ok('保存后日历轻层逐条显示，只有点击才写系统，成功反馈/再次添加文案正确，关闭不改事项',async()=>{
      const c={data:structuredClone(calDef.data),properties:{visible:true,candidates:[{taskId:'t1',mode:'once',title:'交电费',startAt:new Date(Date.now()+3600000).toISOString(),clock:null},{taskId:'r1',routineId:'r1',mode:'daily',title:'吃维生素',startAt:new Date(Date.now()+7200000).toISOString(),clock:'09:00'}],uid:UID_A},events:[],setData(p){Object.assign(this.data,p);},triggerEvent(name,detail){this.events.push({name,detail});}};Object.assign(c,calDef.methods);calDef.lifetimes.attached.call(c);calDef.observers['visible, candidates'].call(c,true,c.properties.candidates);
      assert.equal(calendarCalls.length,0,'只展示不自动调系统日历');assert.equal(c.data.rows.length,2);assert.equal(c.data.rows[0].label,'添加到手机日历');assert.ok(c.data.rows[0].timeText.includes('13:00'));assert.equal(c.data.rows[1].timeText,'每天 09:00');
      await c.onAdd({currentTarget:{dataset:{id:'t1'}}});assert.equal(calendarCalls.length,1);assert.equal(calendarCalls[0].method,'once');assert.equal(c.data.rows[0].label,'再次添加到手机日历');assert.equal(c.data.rows[0].status,SUCCESS_TEXT);assert.equal(c.data.rows[1].label,'添加到手机日历');
      await c.onAdd({currentTarget:{dataset:{id:'r1'}}});assert.equal(calendarCalls[1].method,'daily');assert.equal(c.data.rows[1].label,'再次添加到手机日历');
      c.onClose();
    });

    console.log('[check-home-loop] '+passed+' passed');
  }finally{Date.now=realNow;page.onUnload();}
})().catch(e=>{console.error(e);process.exit(1);});
function createPhoneCalendarForTest(){return require('../miniprogram/utils/phone-calendar').createPhoneCalendar();}
