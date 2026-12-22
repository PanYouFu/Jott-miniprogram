'use strict';
const app = getApp();
const api = require('../../utils/interaction-api');
const {newRequestId} = require('../../utils/capture-draft');
const {bubbleLayout, displayMode, plannedLabel, untilTomorrow} = require('../../utils/scene-layout');
const {createVoiceSession, ensureRecordPermission, formatDuration, showVoiceError} = require('../../utils/voice');

function currentUid() {
  return app.globalData.currentUser && app.globalData.currentUser.uid || '';
}

function initialView() {
  return {
    scenes:[], items:[], slots:[], sceneId:'', total:0, mode:'list', showScenes:false,
    empty:false, loaded:false, loading:false, error:'', nextCursor:null,
    loadingMore:false, moreError:false, canvasHeight:0, scrollTop:0
  };
}

function preference(uid, sceneId) {
  return 'jott.scene.mode.'+uid+'.'+sceneId;
}

Page({
  data:{
    ...initialView(),
    greeting:'你好', navTop:44, navRight:100,
    voiceVisible:false, voiceState:'idle', voiceDurationText:'00:00',
    captureVisible:false, detailVisible:false, detailTaskId:'', highlighted:{}, completing:{},
    undoVisible:false, undoTaskId:'', undoCompletionId:'', undoText:'', undoBusy:false
  },

  onLoad() {
    this._sequence = 0;
    this._uid = currentUid();
    this._metrics();
    this._voiceTapSuppressUntil = 0;
    this._voiceFinalToken = 0;
    this._completing = new Set();
    this._completionRequests = new Map();
    this._undoToken = 0;
    this._restorePending = null;
    this._initVoice();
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
    this._confirmUndo();
    this._voiceTouchHeld = false;
    if (this._voiceSession && this._voiceSession.isGestureActive()) this._voiceSession.cancel('hide');
  },

  onUnload() {
    this.onHide();
    this._unloaded = true;
    this._voiceFinalToken++;
    clearTimeout(this._highlightTimer);
    clearTimeout(this._undoTimer);
    if (this._voiceSession) this._voiceSession.destroy();
  },

  _mode(sceneId,total) {
    if (!sceneId) return 'list';
    let saved;
    try { if (this._uid) saved = wx.getStorageSync(preference(this._uid,sceneId)); } catch {}
    return displayMode(total,saved);
  },

  _resetOwner(uid) {
    this._uid = uid;
    this.setData(initialView());
  },

  _accept(sequence) {
    if (sequence !== this._sequence || !this._visible) return false;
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
      if (!this._uid && app.userReady) {
        await app.userReady;
        if (sequence !== this._sequence) return;
        this._uid = currentUid();
      }
      // 首页读取可能补齐日常。场景版本不同或场景被删除时重新取一致的视角。
      for (let attempt=0;attempt<2;attempt++) {
        let view, catalog;
        try {
          [view,catalog] = await Promise.all([
            target ? api.task('getSceneView',{sceneId:target}) : api.task('getHomeView'),
            api.task('getScenes')
          ]);
        } catch (err) {
          if (!this._accept(sequence)) return;
          if (attempt===0 && err.code==='CONFLICT') continue;
          if (target && err.code==='NOT_FOUND') return this.refresh('');
          throw err;
        }
        if (!this._accept(sequence)) return;
        if (view.sceneRevision!==catalog.sceneRevision) continue;
        this.setData({
          loaded:true,loading:false,scenes:catalog.scenes,sceneId:target,
          showScenes:Boolean(target || view.total),empty:!target && !view.total,
          mode:this._mode(target,view.total),total:view.total,slots:[],
          nextCursor:view.nextCursor || null,items:this._decorate(view.items)
        },()=>this.measure());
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
      this.setData({items:items.concat(this._decorate(page.items)),nextCursor:page.nextCursor,
        loadingMore:false},()=>this.measure());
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
    return rows.map(t=>({...t,timeText:t.planned_at ? plannedLabel(t.planned_at) : ''}));
  },

  measure() {
    if (!this._visible || this.data.mode!=='bubble' || !this.data.items.length) return;
    const sequence = this._sequence;
    const layout = rect=>{
      if (!this._accept(sequence) || this.data.mode!=='bubble') return;
      const {slots,height} = bubbleLayout(this.data.items.length,
        rect && rect.width || this._width,rect && rect.height || this._height);
      this.setData({slots,canvasHeight:height});
    };
    if (!this.createSelectorQuery) return layout();
    this.createSelectorQuery().select('.viewport').boundingClientRect(layout).exec();
  },

  onTapScene(e) {
    const id = e.currentTarget.dataset.id || '';
    if (id!==this.data.sceneId) return this.refresh(id);
  },

  onMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!this.data.sceneId || !['list','bubble'].includes(mode)) return;
    try { if (this._uid) wx.setStorageSync(preference(this._uid,this.data.sceneId),mode); } catch {}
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
    this._highlight((e.detail && e.detail.taskIds) || []);
    return this.refresh();
  },
  onDetail(e) {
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
    this._showUndo(e.detail);
    return this.refresh();
  },
  _showUndo(result) {
    clearTimeout(this._undoTimer);
    const token=++this._undoToken;
    this._restorePending=null;
    if (!result || !result.completionId || !result.undoUntil) {
      this.setData({undoVisible:false,undoTaskId:'',undoCompletionId:'',undoText:'',undoBusy:false});
      return;
    }
    const remaining=Math.min(3000,Date.parse(result.undoUntil)-Date.now());
    if (!(remaining>0) || !this._visible) {
      this.setData({undoVisible:false,undoTaskId:'',undoCompletionId:'',undoText:'',undoBusy:false});
      if (!this._visible) api.task('confirmCompletion',{taskId:result.taskId,
        completionId:result.completionId,requestId:newRequestId()}).catch(()=>{});
      return;
    }
    const current=this.data.items.find(item=>item._id===result.taskId);
    const text=(result.task && result.task.content) || current && current.content || '这件事';
    this.setData({undoVisible:true,undoTaskId:result.taskId,undoCompletionId:result.completionId,
      undoText:Array.from(text).slice(0,12).join(''),undoBusy:false});
    this._undoTimer=setTimeout(()=>{
      if (token===this._undoToken && !this._unloaded) {
        this.setData({undoVisible:false,undoTaskId:'',undoCompletionId:'',undoText:'',undoBusy:false});
      }
    },remaining+20);
  },
  async onComplete(e) {
    const taskId=e.detail.taskId;
    if (!taskId || this._completing.has(taskId)) return;
    this._completing.add(taskId);
    this.setData({completing:{...this.data.completing,[taskId]:true}});
    const pending=this._completionRequests.get(taskId) || {taskId,requestId:newRequestId()};
    this._completionRequests.set(taskId,pending);
    try {
      const result=await api.task('completeItem',{taskId,requestId:pending.requestId});
      this._completionRequests.delete(taskId);
      if (this._visible) this._showUndo({...result,taskId});
      else api.task('confirmCompletion',{taskId,completionId:result.completionId,
        requestId:newRequestId()}).catch(()=>{});
      await this.refresh();
    } catch (err) {
      const explicit=['NOT_FOUND','INVALID_STATE','REQUEST_EXPIRED'].includes(err.code);
      if (explicit) this._completionRequests.delete(taskId);
      if (explicit || err.code==='CONFLICT') await this.refresh();
      else if (wx.showToast) wx.showToast({title:'还没有完成，请稍后重试',icon:'none'});
    } finally {
      this._completing.delete(taskId);
      if (!this._unloaded) {
        const completing={...this.data.completing};
        delete completing[taskId];
        this.setData({completing});
      }
    }
  },
  async onUndo() {
    if (!this.data.undoVisible || this.data.undoBusy || !this.data.undoTaskId) return;
    const taskId=this.data.undoTaskId, completionId=this.data.undoCompletionId;
    const signature=taskId+'|'+completionId;
    if (!this._restorePending || this._restorePending.signature!==signature) {
      this._restorePending={signature,requestId:newRequestId()};
    }
    this.setData({undoBusy:true});
    try {
      await api.task('restoreItem',{taskId,completionId,requestId:this._restorePending.requestId});
      this._restorePending=null;
      if (this.data.undoCompletionId===completionId) {
        this._undoToken++;
        clearTimeout(this._undoTimer);
        this.setData({undoVisible:false,undoTaskId:'',undoCompletionId:'',undoText:'',undoBusy:false});
      }
      await this.refresh();
    } catch (err) {
      if (['UNDO_WINDOW_EXPIRED','INVALID_STATE','NOT_FOUND'].includes(err.code)) {
        this._restorePending=null;
        if (this.data.undoCompletionId===completionId) {
          this._undoToken++;
          clearTimeout(this._undoTimer);
          this.setData({undoVisible:false,undoTaskId:'',undoCompletionId:'',undoText:'',undoBusy:false});
        }
        await this.refresh();
      } else if (this.data.undoCompletionId===completionId) {
        this.setData({undoBusy:false});
        if (wx.showToast) wx.showToast({title:'撤销结果未确认，请重试',icon:'none'});
      }
    }
  },
  _confirmUndo() {
    if (!this.data.undoVisible || !this.data.undoTaskId) return;
    const {undoTaskId:taskId,undoCompletionId:completionId}=this.data;
    this._undoToken++;
    clearTimeout(this._undoTimer);
    this.setData({undoVisible:false,undoTaskId:'',undoCompletionId:'',undoText:'',undoBusy:false});
    this._restorePending=null;
    api.task('confirmCompletion',{taskId,completionId,requestId:newRequestId()}).catch(()=>{});
  },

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
