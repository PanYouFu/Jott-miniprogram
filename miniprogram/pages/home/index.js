'use strict';
const app=getApp();
const api=require('../../utils/interaction-api');
const {createCompletion,completionData}=require('../../utils/item-completion');
const {dayKey,untilTomorrow,timeLabel}=require('../../utils/scene-layout');
const {createVoiceSession,prefetchRecordPermission,ensureRecordPermission,formatDuration,showVoiceError}=require('../../utils/voice');
const {getTheme,syncPageTheme}=require('../../utils/theme');
const {createPhoneCalendar}=require('../../utils/phone-calendar');
const {claimHomeGestureHintView}=require('../../utils/gesture-hint');
const {GUIDE_TIPS,startGuideTipOnShow,nextGuideTip}=require('../../utils/home-tips');

const SHARE_CARD = {
  title: 'Jott · 记一下',
  imageUrl: '/images/jott_logo.png'
};

const currentUid=()=>app.globalData.currentUser&&app.globalData.currentUser.uid||'';

function guideTipData(result){
  const dots=GUIDE_TIPS.map((tip,index)=>({id:tip.id,active:Boolean(result)&&index===result.index}));
  if(!result){
    return {guideTipVisible:false,guideTip:{id:'',icon:'event',title:'',body:''},guideDots:dots};
  }
  const tip=GUIDE_TIPS[result.index];
  return {guideTipVisible:true,guideTip:{id:tip.id,icon:tip.icon,title:tip.title,body:tip.body},guideDots:dots};
}

function gestureHintGroupFor(groups){
  const keys=new Set((groups||[]).map(group=>group.key));
  for(const key of ['today','upcoming','anytime','past']){if(keys.has(key))return key;}
  return '';
}

function initial(){
  return {theme:getTheme(),tab:'now',nowItems:[],nowGroups:[],nowTotal:0,hasActiveChecklist:false,
    nowLoaded:false,nowLoading:false,nowError:'',
    checklists:[],checkLoaded:false,checkLoading:false,checkError:'',
    guideTipVisible:false,guideTip:{id:'',icon:'event',title:'',body:''},guideDots:[],tips:GUIDE_TIPS.map(tip=>({...tip})),tipsSheetVisible:false,
    gestureHint:false,gestureHintGroup:'',gestureHintText:'轻点查看，右滑完成',swipeId:'',swipeOffset:0,swipeDragging:false,swipeLeaving:false,
    detailVisible:false,detailTaskId:'',detailPreview:null,highlighted:{},
    checklistManageVisible:false,manageChecklistId:'',calendarResultVisible:false,calendarCandidates:[],uid:''
  };
}

function dateKeyOf(item){
  if(item.kind==='routine') return dayKey(Date.now());
  if(item.planned_at){const ms=Date.parse(item.planned_at);if(Number.isFinite(ms)) return dayKey(ms);}
  if(item.planned_date&&/^\d{4}-\d{2}-\d{2}$/.test(String(item.planned_date))) return item.planned_date;
  return '';
}

function timestampOf(value,fallback){
  const ms=Date.parse(value);
  return Number.isFinite(ms)?ms:fallback;
}

function plannedSortTime(item){
  const exact=timestampOf(item&&item.planned_at,NaN);
  if(Number.isFinite(exact)) return exact;
  const date=item&&item.planned_date;
  if(typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)){
    const dayStart=Date.parse(date+'T00:00:00+08:00');
    if(Number.isFinite(dayStart)) return dayStart;
  }
  return Infinity;
}

function sortNowGroup(items){
  return items.slice().sort((a,b)=>{
    const pa=plannedSortTime(a);const pb=plannedSortTime(b);
    if(pa!==pb)return pa-pb;
    const ca=timestampOf(a.created_at,0);const cb=timestampOf(b.created_at,0);
    if(ca!==cb)return ca-cb;
    return String(a._id||'').localeCompare(String(b._id||''));
  });
}

function groupNow(items){
  const today=dayKey(Date.now());
  const buckets={past:[],today:[],upcoming:[],anytime:[]};
  for(const raw of items||[]){
    const decorated=decorateNowItem(raw);
    const key=dateKeyOf(raw);
    if(!key) buckets.anytime.push(decorated);
    else if(key<today) buckets.past.push(decorated);
    else if(key>today) buckets.upcoming.push(decorated);
    else buckets.today.push(decorated);
  }
  const labels=[['past','以往'],['today','今天'],['upcoming','接下来'],['anytime','还没定时间']];
  return labels.filter(([key])=>buckets[key].length).map(([key,label])=>({key,label,items:sortNowGroup(buckets[key])}));
}

function decorateNowItem(item){
  let timeText=timeLabel(item,Date.now());
  if(timeText.startsWith('今天 ')) timeText=timeText.slice(3);
  return {...item,timeText};
}

Page({
  data:{...initial(),greeting:'你好',navTop:44,navRight:100,voiceVisible:false,voiceState:'idle',voiceDurationText:'00:00',timelinePreview:null,...completionData()},
  onLoad(){
    if (app.isTimelinePreview) {
      this.setData({ timelinePreview: SHARE_CARD });
      return;
    }

    if (typeof wx.showShareMenu === 'function') {
      wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    }
    syncPageTheme(this);
    this._nowSeq=0; this._checkSeq=0; this._uid=currentUid();
    this._phoneCalendar=createPhoneCalendar();
    this._metrics(); this._voiceTapSuppressUntil=0; this._voiceFinalToken=0;
    this._completion=createCompletion(this,currentUid);
    this._initVoice();
    if(app.userReady) Promise.resolve(app.userReady).then(()=>{
      if(!this._unloaded&&!this._uid){this._uid=currentUid();this.setData({uid:this._uid});}
    }).catch(()=>{});
  },
  onShareAppMessage() {
    return { ...SHARE_CARD, path: '/pages/home/index' };
  },
  onShareTimeline() {
    return { ...SHARE_CARD, query: 'from=timeline' };
  },
  _metrics(){
    const info=wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync();
    const menu=wx.getMenuButtonBoundingClientRect&&wx.getMenuButtonBoundingClientRect();
    this._cardWidth=Math.max(240,info.windowWidth-40);
    this.setData({navTop:menu&&menu.height?Math.max(0,menu.top+(menu.height-44)/2):info.statusBarHeight,
      navRight:menu&&menu.left?info.windowWidth-menu.left+4:20});
  },
  onResize(){if(!this.data.timelinePreview)this._metrics();},
  onShow(){
    if (this.data.timelinePreview) return;
    syncPageTheme(this); this._visible=true;
    prefetchRecordPermission();
    if(this._uid!==currentUid()) this._uid=currentUid();
    this._gestureHintShownThisOpen=false;
    this.setData({uid:this._uid,gestureHint:false,gestureHintGroup:'',...guideTipData(startGuideTipOnShow())});
    this.scheduleRefresh();
    return Promise.all([this.refreshNow(),this.refreshChecklists()]);
  },
  scheduleRefresh(){
    clearTimeout(this._midnight);
    const hour=new Date().getHours();
    this.setData({greeting:hour<12?'上午好':hour<18?'下午好':'晚上好'});
    this._midnight=setTimeout(()=>{if(!this._visible)return;this.scheduleRefresh();this.refreshNow();},untilTomorrow(Date.now())+100);
  },
  onHide(){
    if (this.data.timelinePreview) return;
    this._visible=false; this._nowSeq++; this._checkSeq++;
    clearTimeout(this._midnight); this._completion.leave(); this._voicePress=null;
    this._taskGesture=null; clearTimeout(this._taskResetTimer); this._taskResetTimer=null;
    this._resetTaskSwipe();
    if(this._voiceSession&&this._voiceSession.isGestureActive()) this._voiceSession.cancel('hide');
  },
  onUnload(){
    if (this.data.timelinePreview) return;
    this.onHide();this._unloaded=true;this._voiceFinalToken++;clearTimeout(this._highlightTimer);if(this._voiceSession)this._voiceSession.destroy();
  },
  async refreshNow(){
    const seq=++this._nowSeq;
    if(!this.data.nowLoaded) this.setData({nowLoading:true,nowError:''}); else this.setData({nowError:''});
    try{
      const view=await api.task('getHomeView');
      if(seq!==this._nowSeq||!this._visible) return;
      if(this._uid!==currentUid()){this._uid=currentUid();this.setData({uid:this._uid});}
      const items=(view.items||[]).map(row=>decorateNowItem(row));
      const nowGroups=groupNow(items);
      this.setData({nowLoaded:true,nowLoading:false,nowError:'',nowItems:items,nowGroups,
        nowTotal:view.total||items.length,hasActiveChecklist:Boolean(view.hasActiveChecklist),
        gestureHint:items.length?this.data.gestureHint:false,gestureHintGroup:items.length?this.data.gestureHintGroup:''});
      this._maybeShowGestureHint();
    }catch(err){
      if(seq!==this._nowSeq||!this._visible) return;
      this.setData({nowLoading:false,nowError:'暂时没能读取，点此重试'});
    }
  },
  async refreshChecklists(){
    const seq=++this._checkSeq;
    if(!this.data.checkLoaded) this.setData({checkLoading:true,checkError:''}); else this.setData({checkError:''});
    try{
      const view=await api.task('getChecklists');
      if(seq!==this._checkSeq||!this._visible) return;
      const lists=(view.checklists||[]).map(row=>{
        const completed=!row.activeRun&&Boolean(row.lastCompletedRun);
        const statusText=row.activeRun?'继续核对 '+row.activeRun.checked+'/'+row.activeRun.total:(completed?'已完成，重新开始':'开始核对');
        return {...row,completed,statusText};
      });
      this.setData({checkLoaded:true,checkLoading:false,checkError:'',checklists:lists,hasActiveChecklist:lists.some(row=>Boolean(row.activeRun))});
    }catch(err){
      if(seq!==this._checkSeq||!this._visible) return;
      this.setData({checkLoading:false,checkError:'暂时没能读取，点此重试'});
    }
  },
  refresh(){return Promise.all([this.refreshNow(),this.refreshChecklists()]);},
  onTab(e){const tab=e.currentTarget.dataset.tab;if(!['now','checklists'].includes(tab)||tab===this.data.tab)return;this.setData({tab});return tab==='now'?this.refreshNow():this.refreshChecklists();},
  onTapAll(){wx.navigateTo({url:'/pages/all-tasks/index'});},
  onTapHistory(){wx.navigateTo({url:'/pages/history/index'});},
  onTapSettings(){wx.navigateTo({url:'/pages/settings/index'});},
  onOpenChecklist(e){const id=e.currentTarget.dataset.id;if(!id)return;wx.navigateTo({url:'/pages/checklist-run/index?checklistId='+encodeURIComponent(id)});},
  onOpenManage(e){const id=e.currentTarget.dataset.id;if(!id)return;this.setData({manageChecklistId:id,checklistManageVisible:true});},
  onManageClose(){this.setData({checklistManageVisible:false,manageChecklistId:''});},
  onManageChanged(){return this.refresh();},
  onManageDeleted(){this.setData({checklistManageVisible:false,manageChecklistId:''});return this.refresh();},

  startCapture(settings={}){
    const capture=this.selectComponent&&this.selectComponent('#capture');
    if(capture&&capture.start)return capture.start(settings);
  },
  _highlight(ids){
    clearTimeout(this._highlightTimer);const map={};(ids||[]).forEach(id=>{map[id]=true;});this.setData({highlighted:map});
    this._highlightTimer=setTimeout(()=>{if(!this._unloaded)this.setData({highlighted:{}});},1600);
  },
  onCaptureSaved(e){
    const detail=e.detail||{};
    if(detail.target==='checklist'&&detail.checklist){
      return this.refreshChecklists();
    }
    this._highlight(detail.taskIds||[]);
    const candidates=Array.isArray(detail.calendarCandidates)?detail.calendarCandidates:[];
    if(candidates.length&&this._phoneCalendar.isSupported()){
      this.setData({calendarCandidates:candidates,calendarResultVisible:true});
    }
    return this.refreshNow();
  },
  onCalendarResultClose(){this.setData({calendarResultVisible:false,calendarCandidates:[]});},
  _hideGestureHint(){if(this.data.gestureHint||this.data.gestureHintGroup)this.setData({gestureHint:false,gestureHintGroup:''});},
  dismissGestureHint(){this._hideGestureHint();},
  _maybeShowGestureHint(){
    if(this.data.gestureHint){
      const key=gestureHintGroupFor(this.data.nowGroups);
      if(key){if(key!==this.data.gestureHintGroup)this.setData({gestureHintGroup:key});return false;}
      this._hideGestureHint();return false;
    }
    if(this._gestureHintShownThisOpen)return false;
    if(!(this.data.nowItems||[]).length)return false;
    const group=gestureHintGroupFor(this.data.nowGroups);
    if(!group)return false;
    this._gestureHintShownThisOpen=true;
    if(!claimHomeGestureHintView())return false;
    this.setData({gestureHint:true,gestureHintGroup:group});return true;
  },
  onNextGuideTip(){this.setData(guideTipData(nextGuideTip()));},
  onCloseGuideTip(){this.setData({guideTipVisible:false});},
  onOpenTips(){this.setData({tipsSheetVisible:true});},
  onCloseTips(){this.setData({tipsSheetVisible:false});},
  noop(){},
  _resetTaskSwipe(){
    clearTimeout(this._taskResetTimer);this._taskResetTimer=null;
    if(this.data.swipeId||this.data.swipeOffset||this.data.swipeDragging||this.data.swipeLeaving){
      this.setData({swipeId:'',swipeOffset:0,swipeDragging:false,swipeLeaving:false});
    }
  },
  onTaskTouchStart(e){
    const id=e.currentTarget.dataset.id;const touch=e.touches&&e.touches[0];
    if(!id||!touch||(this.data.completing&&this.data.completing[id]))return;
    clearTimeout(this._taskResetTimer);this._taskResetTimer=null;this._didTaskSwipe=false;
    this._taskGesture={id,x:touch.clientX,y:touch.clientY,axis:'',dx:0,rawDx:0,rawDy:0};
    this.setData({swipeId:id,swipeOffset:0,swipeDragging:true,swipeLeaving:false});
  },
  onTaskTouchMove(e){
    const gesture=this._taskGesture;const touch=e.touches&&e.touches[0];
    if(!gesture||!touch||(this.data.completing&&this.data.completing[gesture.id]))return;
    const dx=touch.clientX-gesture.x;const dy=touch.clientY-gesture.y;
    if(!gesture.axis){if(Math.max(Math.abs(dx),Math.abs(dy))<7)return;gesture.axis=Math.abs(dy)>=Math.abs(dx)?'y':'x';}
    if(gesture.axis!=='x')return;
    gesture.rawDx=dx;gesture.rawDy=dy;gesture.dx=Math.max(0,dx);
    this.setData({swipeId:gesture.id,swipeOffset:gesture.dx>0?Math.min(gesture.dx,Math.max(this._cardWidth||320,88)):0,swipeDragging:true});
  },
  onTaskTouchEnd(){
    const gesture=this._taskGesture;this._taskGesture=null;
    if(gesture&&gesture.axis==='x')this._didTaskSwipe=true;
    if(!gesture||gesture.axis!=='x'||gesture.dx<=0||(this.data.completing&&this.data.completing[gesture.id])){
      this._resetTaskSwipe();return;
    }
    const width=this._cardWidth||320;const threshold=Math.min(88,Math.max(44,width*0.3));
    if(gesture.dx<threshold){this._resetTaskSwipe();return;}
    this.setData({swipeId:gesture.id,swipeOffset:Math.min(width,threshold+36),swipeDragging:false,swipeLeaving:true});
    clearTimeout(this._taskResetTimer);
    this._taskResetTimer=setTimeout(()=>{this._taskResetTimer=null;if(!this._unloaded)this._resetTaskSwipe();},220);
    return this.onComplete({detail:{taskId:gesture.id}});
  },
  onTaskTouchCancel(){this._taskGesture=null;this._resetTaskSwipe();},
  onHomeTaskTap(e){
    if(this._didTaskSwipe){this._didTaskSwipe=false;return;}
    const id=e.currentTarget.dataset.id;if(!id)return;
    this._hideGestureHint();
    this._resetTaskSwipe();this._openDetail(id);
  },
  _openDetail(taskId){
    const detailPreview=this.data.nowItems.find(item=>item._id===taskId)||null;
    this.setData({detailTaskId:taskId,detailPreview,detailVisible:true});
  },
  onDetail(e){this._openDetail(e.detail.taskId);},
  onDetailClose(){this.setData({detailVisible:false,detailTaskId:'',detailPreview:null});},
  onDetailMissing(){this.onDetailClose();return this.refreshNow();},
  onDetailSaved(e){const detail=e.detail||{};this._highlight([detail.taskId]);if(!detail.keepOpen)this.onDetailClose();return this.refreshNow();},
  onDetailDeleted(){this.onDetailClose();return this.refreshNow();},
  onDetailCompleted(e){this.onDetailClose();this._completion.accept(e.detail);return this.refreshNow();},
  _removeForCompletion(taskId){
    const items=this.data.nowItems||[];const index=items.findIndex(item=>item._id===taskId);if(index<0)return null;
    const snapshot={taskId,item:items[index],index,total:this.data.nowTotal};const next=items.slice();next.splice(index,1);
    this.setData({nowItems:next,nowGroups:groupNow(next),nowTotal:Math.max(0,(this.data.nowTotal||1)-1)});return snapshot;
  },
  _restoreCompletedItem(snapshot){
    if(!snapshot)return;const items=(this.data.nowItems||[]).slice();if(items.some(item=>item._id===snapshot.taskId))return;
    items.splice(Math.min(snapshot.index,items.length),0,snapshot.item);
    this.setData({nowItems:items,nowGroups:groupNow(items),nowTotal:Math.max(this.data.nowTotal||0,snapshot.total||0)});
  },
  onComplete(e){this._hideGestureHint();return this._completion.complete(e.detail.taskId);},
  onUndo(){return this._completion.undo();},

  _initVoice(){
    this._voiceSession=createVoiceSession({onState:state=>this._handleVoiceState(state),onFinal:result=>this._handleVoiceFinal(result),onError:error=>this._handleVoiceError(error)});
  },
  _handleVoiceState(state){this.setData({voiceVisible:['waiting','requesting','listening','cancelArmed','processing'].includes(state.state),voiceState:state.state,voiceDurationText:formatDuration(state.durationMs)});},
  _handleVoiceFinal(result){
    const token=++this._voiceFinalToken;if(token!==this._voiceFinalToken||this._unloaded||!this._visible)return;
    const context=this.data.tab==='checklists'?'checklistCreate':'now';
    return this.startCapture({context,voiceText:result.text});
  },
  _handleVoiceError(error){this._voiceSession.reset();if(this._visible)showVoiceError(error);},
  onPrimary(){
    if(Date.now()<this._voiceTapSuppressUntil)return;
    if(this._voiceSession&&this._voiceSession.isGestureActive())return;
    return this.startCapture(this.data.tab==='checklists'?{context:'checklistCreate'}:{context:'now'});
  },
  onDaily(){
    if(Date.now()<this._voiceTapSuppressUntil)return;
    if(this._voiceSession&&this._voiceSession.isGestureActive())return;
    return this.startCapture({context:'now',daily:true});
  },
  onTapJot(){return this.onPrimary();},
  onLongPressJot(){return this.onLongPressPrimary();},
  onLongPressPrimary(){
    if(this._voicePress)return this._requestVoiceStart(this._voicePress);
  },
  async _requestVoiceStart(press){
    if(this._voiceStarting||!this._voiceSession)return;if(this._voiceSession.getState()!=='idle')return;
    this._voiceStarting=true;this._voiceTapSuppressUntil=Date.now()+1200;
    try{
      const allowed=await ensureRecordPermission();
      if(allowed&&this._visible&&press===this._voicePress)this._voiceSession.start();
    }
    finally{this._voiceStarting=false;}
  },
  onVoiceTouchStart(e){this._voicePress={};if(this._voiceSession)this._voiceSession.touchStart(e,{cancelPx:96*(wx.getWindowInfo?wx.getWindowInfo().windowWidth:375)/750});},
  onVoiceTouchMove(e){if(this._voiceSession)this._voiceSession.touchMove(e);},
  onVoiceTouchEnd(){this._voicePress=null;if(this._voiceSession)this._voiceSession.touchEnd();},
  onVoiceTouchCancel(){this._voicePress=null;if(this._voiceSession)this._voiceSession.touchCancel();}
});
