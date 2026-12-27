'use strict';
const app = getApp();
const api = require('../../utils/interaction-api');
const {createCompletion,completionData} = require('../../utils/item-completion');
const {bubbleLayout, displayMode, timeLabel, untilTomorrow} = require('../../utils/scene-layout');
const {createVoiceSession, ensureRecordPermission, formatDuration, showVoiceError} = require('../../utils/voice');
const {getTheme,syncPageTheme}=require('../../utils/theme');
const {hasSeenGestureHint,markGestureHintSeen}=require('../../utils/gesture-hint');
const {resolveSwipe}=require('../../utils/swipe-navigation');
const {createPhoneCalendar}=require('../../utils/phone-calendar');

function currentUid() {
  return app.globalData.currentUser && app.globalData.currentUser.uid || '';
}

function initialView(uid='') {
  return {
    theme:getTheme(), scenes:[], sceneTabs:[], items:[], slots:[], sceneId:'', total:0, mode:'list', showScenes:false,
    empty:false, loaded:false, loading:false, error:'', nextCursor:null, gestureHint:false,
    gestureHintText:'左右滑换场景 · 向右滑完成',
    loadingMore:false, moreError:false, canvasHeight:0, scrollTop:0,
    uid, calendarResultVisible:false, calendarCandidates:[]
  };
}

function sceneTabs(scenes, counts) {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return scenes;
  return scenes.filter(scene => Number(counts[scene._id]) > 0);
}

function preference(uid, sceneId) {
  return 'jott.scene.mode.'+uid+'.'+sceneId;
}

Page({
  data:{
    ...initialView(),
    greeting:'你好', navTop:44, navRight:100,
    voiceVisible:false, voiceState:'idle', voiceDurationText:'00:00',
    captureVisible:false, detailVisible:false, detailTaskId:'', highlighted:{}, ...completionData()
  },

  onLoad() {
    syncPageTheme(this);
    this._sequence = 0;
    this._uid = currentUid();
    this._phoneCalendar = createPhoneCalendar();
    this.setData({uid:this._uid});
    this._metrics();
    this._voiceTapSuppressUntil = 0;
    this._voiceFinalToken = 0;
    this._completion=createCompletion(this,currentUid);
    this._initVoice();
    if (app.userReady) Promise.resolve(app.userReady).then(()=>{
      if (!this._unloaded && !this._uid) { this._uid=currentUid(); this.setData({uid:this._uid}); }
    }).catch(()=>{});
  },

  _metrics() {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const menu = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
    this._voiceCancelPx = 96*info.windowWidth/750;
    this._width = info.windowWidth-40;
    this._height = info.windowHeight-320;
    this.setData({
      navTop:menu && menu.height ? Math.max(0, menu.top+(menu.height-44)/2) : info.statusBarHeight,
      navRight:menu && menu.left ? info.windowWidth-menu.left+4 : 20
    });
  },

  onResize() {
    this._metrics();
    this.measure();
  },

  onShow() {
    syncPageTheme(this);
    this._visible = true;
    if (this._voiceUsed && this._voiceSession) this._voiceSession.release();
    this.scheduleRefresh();
    let target=this.data.sceneId;
    const change=this._sceneChange;
    this._sceneChange=null;
    if (change && target===change.sourceId) target=change.targetId || '';
    return this.refresh(target);
  },

  scheduleRefresh() {
    clearTimeout(this._midnight);
    const hour = new Date().getHours();
    this.setData({greeting:hour<12?'上午好':hour<18?'下午好':'晚上好'});
    this._midnight = setTimeout(()=>{
      if (!this._visible) return;
      this.scheduleRefresh();
      this.refresh();
    },untilTomorrow(Date.now())+100);
  },

  onHide() {
    this._visible = false;
    this._sequence++;
    clearTimeout(this._midnight);
    this._completion.leave();
    this._voiceTouchHeld = false;
    if (this._voiceSession && this._voiceSession.isGestureActive()) this._voiceSession.cancel('hide');
  },

  onUnload() {
    this.onHide();
    this._unloaded = true;
    this._voiceFinalToken++;
    clearTimeout(this._highlightTimer);
    if (this._voiceSession) this._voiceSession.destroy();
  },

  _mode(sceneId,total) {
    if (!sceneId) return 'list';
    let saved;
    try { if (this._uid) saved = wx.getStorageSync(preference(this._uid,sceneId)); } catch {}
    return displayMode(total,saved);
  },

  _resetOwner(uid) {
    this._completion.reset();
    this._uid = uid;
    this.setData(initialView(uid));
  },

  _accept(sequence) {
    if (sequence !== this._sequence || !this._visible) return false;
    if (!this._uid && currentUid()) { this._uid=currentUid(); this.setData({uid:this._uid}); return true; }
    if (currentUid() !== this._uid) {
      this._resetOwner(currentUid());
      this.refresh();
      return false;
    }
    return true;
  },

  async refresh(target = this.data.sceneId) {
    const sequence = ++this._sequence;
    if (this._uid !== currentUid()) {
      this._resetOwner(currentUid());
      target = '';
    }
    const switching = target !== this.data.sceneId;
    this.setData({loading:true,error:'',moreError:false,loadingMore:false,
      ...(switching ? {items:[],sceneId:target,nextCursor:null,total:0,scrollTop:0} : {})});
    try {
      // 不等待账号预热；业务云函数独立鉴权，视图先返回就先显示。
      // 视图响应同时携带场景目录，一次云函数调用即可完成刷新。
      for (let attempt=0;attempt<2;attempt++) {
        let view;
        try {
          view=await (target ? api.task('getSceneView',{sceneId:target}) : api.task('getHomeView'));
        } catch (err) {
          if (!this._accept(sequence)) return;
          if (attempt===0 && err.code==='CONFLICT') continue;
          if (target && err.code==='NOT_FOUND') return this.refresh('');
          throw err;
        }
        if (!this._uid) this._uid = currentUid();
        if (!this._accept(sequence)) return;
        if (target && view.sceneCounts && !(Number(view.sceneCounts[target]) > 0)) {
          return this.refresh('');
        }
        const mode=this._mode(target,view.total);
        const rows=this._decorate(view.items);
        let rect=null;
        if (mode==='bubble' && rows.length) {
          rect=await this._viewportRect();
          if (!this._accept(sequence)) return;
          if (rect) { this._width=rect.width; this._height=rect.height; }
        }
        const layout=mode==='bubble' && rows.length
          ? bubbleLayout(rows.length,this._width,this._height)
          : {slots:[],height:0};
        this.setData({
          loaded:true,loading:false,scenes:view.scenes || [],
          sceneTabs:sceneTabs(view.scenes || [],view.sceneCounts),sceneId:target,
          showScenes:Boolean(target || view.total),empty:!target && !view.total,
          mode,total:view.total,slots:layout.slots,canvasHeight:layout.height,
          nextCursor:view.nextCursor || null,items:rows,
          gestureHint:rows.length>0 && !hasSeenGestureHint()
        },()=>{ if (!rect) this.measure(); });
        return;
      }
      throw new Error('场景已变化');
    } catch (err) {
      if (!this._accept(sequence)) return;
      if (/^AUTH_/.test(err.code)) this._resetOwner('');
      this.setData({loading:false,error:'暂时没能读取，点此重试'});
    }
  },

  retry() { return this.refresh(); },

  async loadMore() {
    const {sceneId,nextCursor,loadingMore,loading,items} = this.data;
    if (!sceneId || !nextCursor || loading || loadingMore) return;
    const sequence = this._sequence;
    this.setData({loadingMore:true,moreError:false});
    try {
      const page = await api.task('getSceneView',{sceneId,cursor:nextCursor});
      if (!this._accept(sequence)) return;
      const next=items.concat(this._decorate(page.items));
      const layout=this.data.mode==='bubble'
        ? bubbleLayout(next.length,this._width,this._height)
        : {slots:[],height:0};
      this.setData({items:next,nextCursor:page.nextCursor,loadingMore:false,
        slots:layout.slots,canvasHeight:layout.height},()=>this.measure());
    } catch (err) {
      if (!this._accept(sequence)) return;
      if (/^AUTH_/.test(err.code)) {
        this._resetOwner('');
        this.setData({error:'请重新加载'});
        return;
      }
      if (err.code==='CONFLICT' || err.code==='NOT_FOUND') return this.refresh(sceneId);
      this.setData({loadingMore:false,moreError:true});
    }
  },

  _decorate(rows) {
    return rows.map(t=>({...t,timeText:timeLabel(t)}));
  },

  _viewportRect() {
    return new Promise(resolve=>{
      if (!this.createSelectorQuery) { resolve(null); return; }
      this.createSelectorQuery().select('.viewport').boundingClientRect(rect=>{
        resolve(rect && rect.width>0 && rect.height>0
          ? {width:rect.width,height:rect.height} : null);
      }).exec();
    });
  },

  measure() {
    if (!this._visible || this.data.mode!=='bubble' || !this.data.items.length) return;
    const sequence = this._sequence;
    const layout = rect=>{
      if (!this._accept(sequence) || this.data.mode!=='bubble') return;
      if (rect && rect.width>0 && rect.height>0) {
        this._width=rect.width;
        this._height=rect.height;
      }
      const {slots,height} = bubbleLayout(this.data.items.length,this._width,this._height);
      this.setData({slots,canvasHeight:height});
    };
    if (!this.createSelectorQuery) return layout();
    this.createSelectorQuery().select('.viewport').boundingClientRect(layout).exec();
  },

  onTapScene(e) {
    const id = e.currentTarget.dataset.id || '';
    if (id!==this.data.sceneId) return this.refresh(id);
  },
  onViewportTouchStart(e) {
    const touch=e.touches && e.touches[0];
    if (!touch || !this.data.showScenes || this._cardTouching) return;
    this._navSwipe={x:touch.clientX,y:touch.clientY,lastX:touch.clientX,lastY:touch.clientY,
      onCard:false};
  },
  onViewportTouchMove(e) {
    const touch=e.touches && e.touches[0];
    if (!this._navSwipe || !touch) return;
    this._navSwipe.lastX=touch.clientX;
    this._navSwipe.lastY=touch.clientY;
  },
  onViewportTouchEnd() {
    const gesture=this._navSwipe;
    this._navSwipe=null;
    if (!gesture) return;
    const action=resolveSwipe({dx:gesture.lastX-gesture.x,dy:gesture.lastY-gesture.y,onCard:gesture.onCard});
    if (action) return this._switchSceneBySwipe(action==='next'?1:-1);
  },
  onViewportTouchCancel() { this._navSwipe=null; },
  onCardGestureStart() { this._cardTouching=true; this._navSwipe=null; },
  onCardGestureEnd() { this._cardTouching=false; },
  onSwipeNext() { return this._switchSceneBySwipe(1); },
  _switchSceneBySwipe(delta) {
    const ids=['',...this.data.sceneTabs.map(scene=>scene._id)];
    const index=ids.indexOf(this.data.sceneId);
    const next=index+delta;
    if (index<0 || next<0 || next>=ids.length || ids[next]===this.data.sceneId) return;
    return this.refresh(ids[next]);
  },

  async onMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!this.data.sceneId || !['list','bubble'].includes(mode)) return;
    try { if (this._uid) wx.setStorageSync(preference(this._uid,this.data.sceneId),mode); } catch {}
    if (mode==='bubble' && this.data.items.length) {
      const rect=await this._viewportRect();
      if (!this._visible) return;
      if (rect) { this._width=rect.width; this._height=rect.height; }
      const layout=bubbleLayout(this.data.items.length,this._width,this._height);
      this.setData({mode,scrollTop:0,slots:layout.slots,canvasHeight:layout.height},()=>this.measure());
      return;
    }
    this.setData({mode,scrollTop:0},()=>this.measure());
  },

  onTapAll() { wx.navigateTo({url:'/pages/all-tasks/index'}); },
  onTapSettings() { wx.navigateTo({url:'/pages/settings/index'}); },
  onManageScenes() {
    wx.navigateTo({url:'/pages/scene-manage/index',events:{changed:change=>{this._sceneChange=change;}}});
  },

  startCapture(daily, ready) {
    const settings={daily:Boolean(daily),sceneId:this.data.sceneId || '',
      scenes:this.data.scenes.slice()};
    return new Promise(resolve=>{
      this.setData({captureVisible:true},()=>{
        const capture=this.selectComponent && this.selectComponent('#capture');
        if (capture && capture.start) {
          capture.start(settings);
          if (ready) ready(capture);
        }
        resolve(capture);
      });
    });
  },
  onCaptureClose() { this.setData({captureVisible:false}); },
  _highlight(ids) {
    clearTimeout(this._highlightTimer);
    const map={};
    ids.forEach(id=>{map[id]=true;});
    this.setData({highlighted:map});
    this._highlightTimer=setTimeout(()=>{
      if (!this._unloaded) this.setData({highlighted:{}});
    },1600);
  },
  onCaptureSaved(e) {
    this.setData({captureVisible:false});
    const detail=e.detail || {};
    this._highlight(detail.taskIds || []);
    const candidates=Array.isArray(detail.calendarCandidates)?detail.calendarCandidates:[];
    if(candidates.length && this._phoneCalendar.isSupported()){
      this.setData({calendarCandidates:candidates,calendarResultVisible:true});
    }
    return this.refresh();
  },
  onCalendarResultClose(){this.setData({calendarResultVisible:false,calendarCandidates:[]});},
  onDetail(e) {
    markGestureHintSeen();
    if (this.data.gestureHint) this.setData({gestureHint:false});
    this.setData({detailTaskId:e.detail.taskId,detailVisible:true});
  },
  onDetailClose() { this.setData({detailVisible:false,detailTaskId:''}); },
  onDetailMissing() {
    this.setData({detailVisible:false,detailTaskId:''});
    return this.refresh();
  },
  onDetailSaved(e) {
    this.setData({detailVisible:false,detailTaskId:''});
    this._highlight([e.detail.taskId]);
    return this.refresh();
  },
  onDetailDeleted() {
    this.setData({detailVisible:false,detailTaskId:''});
    return this.refresh();
  },
  onDetailCompleted(e) {
    this.setData({detailVisible:false,detailTaskId:''});
    this._completion.accept(e.detail);
    return this.refresh();
  },
  _removeForCompletion(taskId) {
    const items=this.data.items || [];
    const index=items.findIndex(item=>item._id===taskId);
    if (index<0) return null;
    const snapshot={taskId,item:items[index],index,total:this.data.total};
    const next=items.slice();
    next.splice(index,1);
    this.setData({items:next,total:Math.max(0,(this.data.total||1)-1)},()=>this.measure());
    return snapshot;
  },
  _restoreCompletedItem(snapshot) {
    if (!snapshot) return;
    const items=(this.data.items || []).slice();
    if (items.some(item=>item._id===snapshot.taskId)) return;
    items.splice(Math.min(snapshot.index,items.length),0,snapshot.item);
    this.setData({items,total:Math.max(this.data.total||0,snapshot.total||0)},()=>this.measure());
  },
  onComplete(e) {
    markGestureHintSeen();
    if (this.data.gestureHint) this.setData({gestureHint:false});
    return this._completion.complete(e.detail.taskId);
  },
  dismissGestureHint() {
    markGestureHintSeen();
    this.setData({gestureHint:false});
  },
  onUndo() { return this._completion.undo(); },

  _initVoice() {
    this._voiceSession = createVoiceSession({
      onState: (state) => this._handleVoiceState(state),
      onFinal: (result) => this._handleVoiceFinal(result),
      onError: (error) => this._handleVoiceError(error),
      onCancel: () => this._closeVoiceLayer(),
    });
    this._voiceSession.preload();
  },

  _handleVoiceState(state) {
    const visible = state.state === 'requesting'
      || state.state === 'listening'
      || state.state === 'cancelArmed'
      || state.state === 'processing';

    this.setData({
      voiceVisible: visible,
      voiceState: state.state,
      voiceDurationText: formatDuration(state.durationMs),
    });
  },

  _handleVoiceFinal(result) {
    const token = ++this._voiceFinalToken;
    if (token !== this._voiceFinalToken || this._unloaded || !this._visible) return;

    this._closeVoiceLayer();
    this._voiceSession.release();
    this.startCapture(false,capture=>capture.receiveVoice(result.text));
  },

  _handleVoiceError(error) {
    if (this._voiceSession) this._voiceSession.reset();
    this._closeVoiceLayer();
    showVoiceError(error);
  },

  _closeVoiceLayer() {
    this.setData({
      voiceVisible: false,
      voiceState: 'idle',
      voiceDurationText: '00:00',
    });
    if (this._voiceSession) this._voiceSession.reset();
  },


  onTapJot() {
    if (Date.now() < this._voiceTapSuppressUntil) return;
    if (this._voiceSession && this._voiceSession.isGestureActive()) return;
    return this.startCapture(false);
  },

  onDaily() {
    if (Date.now() < this._voiceTapSuppressUntil) return;
    if (this._voiceSession && this._voiceSession.isGestureActive()) return;
    return this.startCapture(true);
  },

  /**
   * 长按「记一下」→ 唤起语音录制
   *
   * 长按后先检查麦克风授权，再立即进入聆听态。
   * 实时转写只用于内部兜底，不在语音层持续展示。
   */
  onLongPressJot() {
    this._voiceTapSuppressUntil = Date.now() + 800;
    this._requestVoiceStart();
  },

  async _requestVoiceStart() {
    if (this._voiceStarting || !this._voiceSession) return;
    if (this._voiceSession.getState() !== 'idle') return;

    this._voiceStarting = true;
    this._voiceTapSuppressUntil = Date.now() + 1200;
    try {
      const allowed = await ensureRecordPermission();
      if (!allowed || this._unloaded || !this._voiceTouchHeld) return;
      this._voiceUsed = true;
      this._voiceSession.start();
    } finally {
      this._voiceStarting = false;
    }
  },

  onVoiceTouchStart(e) {
    this._voiceTouchHeld = true;
    if (this._voiceSession) {
      this._voiceSession.touchStart(e, { cancelPx: this._voiceCancelPx });
    }
  },

  onVoiceTouchMove(e) {
    if (this._voiceSession) this._voiceSession.touchMove(e);
  },

  onVoiceTouchEnd() {
    this._voiceTouchHeld = false;
    if (this._voiceSession) this._voiceSession.touchEnd();
  },

  onVoiceTouchCancel() {
    this._voiceTouchHeld = false;
    if (this._voiceSession) this._voiceSession.touchCancel();
  },


});
