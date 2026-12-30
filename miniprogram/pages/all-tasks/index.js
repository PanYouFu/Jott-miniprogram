'use strict';
const app=getApp();
const api=require('../../utils/interaction-api');
const {createCompletion,completionData}=require('../../utils/item-completion');
const {createView,decorate}=require('../../utils/all-tasks-view');
const {bubbleLayout,displayMode,untilTomorrow}=require('../../utils/scene-layout');
const {createDailyReviewClient,describeReview,digestBar}=require('../../utils/daily-review');
const {getTheme,syncPageTheme}=require('../../utils/theme');
const {hasSeenGestureHint,markGestureHintSeen}=require('../../utils/gesture-hint');
const {resolveSwipe}=require('../../utils/swipe-navigation');

const currentUid=()=>app.globalData.currentUser?.uid || '';
const preference=uid=>'jott.all.mode.'+uid;
function initial() {
  return {theme:getTheme(),tabs:[],active:'',label:'',count:'',mode:'',items:[],slots:[],canvasHeight:0,
    loading:true,more:false,loadingMore:false,error:false,moreError:false,empty:false,
    detailVisible:false,detailTaskId:'',detailPreview:null,scrollTop:0,digestBooked:false,digestBusy:false,digestNeedsCheck:false,
    digestError:'',digestStatusText:'今晚已经看过了',digestActionLabel:'预约明晚回看',
    gestureHint:false,gestureHintText:'左右滑换分组 · 向右滑完成',...completionData()};
}
Page({
  data:{navTop:44,fromDailyReview:false,...initial()},
  onLoad(options={}) {
    syncPageTheme(this);
    let from='';
    try { from=decodeURIComponent((options&&options.from)||''); } catch {}
    this._fromDailyReview=from==='dailyReview';
    this._digestClient=createDailyReviewClient();
    this._digestToken=0;
    this._hiddenCompletionIds=new Set();
    this.setData({fromDailyReview:this._fromDailyReview});
    this._completion=createCompletion(this,currentUid);
    this._uid=currentUid();
    this._metrics();
  },
  _metrics() {
    const info=wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const menu=wx.getMenuButtonBoundingClientRect?.();
    const navTop=menu?.height ? Math.max(0,menu.top+(menu.height-44)/2) : info.statusBarHeight;
    this.setData({navTop});
    this._width=info.windowWidth-40;
    this._height=info.windowHeight-navTop-208;
  },
  onResize() { this._metrics(); this.measure(); },
  async onShow() {
    syncPageTheme(this);
    this._visible=true;
    this._schedule();
    if (this._fromDailyReview) this._loadDigest();
    // 视口测量与数据读取并行；测量只校准气泡坐标，不能阻塞首屏请求。
    this._measureViewport().then(rect=>{
      if (!this._visible || !rect) return;
      this._width=rect.width;
      this._height=rect.height;
      if (this.data.mode==='bubble') this.measure();
    });
    return this.refresh();
  },
  _measureViewport() {
    return new Promise(resolve=>{
      if (!this.createSelectorQuery) { resolve(null); return; }
      this.createSelectorQuery().select('.viewport').boundingClientRect(rect=>{
        resolve(rect && rect.width>0 && rect.height>0
          ? {width:rect.width,height:rect.height} : null);
      }).exec();
    });
  },
  _schedule() {
    clearTimeout(this._midnight);
    this._midnight=setTimeout(()=>{
      if (!this._visible) return;
      this._schedule();
      this.refresh();
    },untilTomorrow(Date.now())+100);
  },
  onHide() {
    this._visible=false;
    clearTimeout(this._midnight);
    this._view=null;
    this._completion.leave();
  },
  onUnload() { this.onHide(); this._unloaded=true; this._digestToken=(this._digestToken||0)+1; },
  onBack() {
    if (getCurrentPages().length>1) wx.navigateBack();
    else wx.reLaunch({url:'/pages/home/index'});
  },
  _owner(uid) {
    if (uid===this._uid) return;
    this._uid=uid;
    this._scroll=0;
    this._completion.reset();
    if (this._hiddenCompletionIds) this._hiddenCompletionIds.clear();
    if (this._digestClient) this._digestClient.reset();
    this.setData(initial());
  },
  _valid(view) {
    if (!this._visible || view!==this._view) return false;
    if (!this._uid && currentUid()) this._uid=currentUid();
    if (this._uid!==currentUid()) { this.refresh(); return false; }
    return true;
  },
  async refresh(retry=true) {
    if (!this._visible) return;
    this._owner(currentUid());
    const view=this._view=createView();
    this._inflight=null;
    this._depth=Math.max(1,this.data.items.length);
    this.setData({loading:true,error:false,moreError:false,loadingMore:false,more:false});
    return this._load(view,retry);
  },
  _load(view,retry=true) {
    if (!this._valid(view)) return;
    if (this._inflight) return this._inflight;
    const promise=this._read(view,retry).finally(()=>{
      if (this._inflight===promise) this._inflight=null;
    });
    this._inflight=promise;
    return promise;
  },
  async _read(view,retry) {
    try {
      do {
        const fields={limit:30};
        if (view.cursor) fields.cursor=view.cursor;
        const page=await api.task('getAllView',fields);
        if (!this._uid) this._uid=currentUid();
        if (!this._valid(view)) return;
        view.append(page);
        // 刷新已滚动的长列表时先补齐原有深度，避免中途缩短列表导致滚动位置丢失。
        if (!this.data.items.length || !this._needsPage(view)) this._render(view);
        // 快速切换时以最近一次选择为准，沿途缓存其他组。
      } while (this._needsPage(view));
    } catch (err) {
      if (!this._valid(view)) return;
      if (err.code==='CONFLICT' && retry) return this.refresh(false);
      if (/^AUTH_/.test(err.code)) {
        this._owner('');
        this._view=null;
        this.setData({...initial(),loading:false,error:true});
        return;
      }
      const selected=view.select(this.data.active);
      if (selected && !this._needsPage(view) && err.code!=='CONFLICT') {
        // 等待旧组的续页期间切到了已完整加载的组。
        this._render(view);
        return;
      }
      const moreError=!!selected?.items.length && err.code!=='CONFLICT';
      if (moreError) this._render(view);
      this.setData({loading:false,loadingMore:false,error:!moreError,moreError});
    }
  },
  _needsPage(view) {
    const group=view.select(this.data.active);
    return !!view.cursor && group.items.length<Math.min(group.pending,this._depth);
  },
  _render(view) {
    const group=view.select(this.data.active);
    const hidden=this._hiddenCompletionIds || new Set();
    const items=group.items.filter(row=>!hidden.has(row._id)).map(row=>decorate(row,group.key));
    let mode=this.data.mode;
    if (!mode) {
      let choice;
      try { if (this._uid) choice=wx.getStorageSync(preference(this._uid)); } catch {}
      mode=displayMode(view.total,choice);
    }
    const waiting=this._needsPage(view);
    const layout=bubbleLayout(mode==='bubble'?items.length:0,this._width,this._height);
    this.setData({tabs:view.tabs,active:group.key,label:group.label,count:group.count,
      mode,items,empty:!view.total,loading:waiting&&!items.length,loadingMore:waiting&&!!items.length,
      more:items.length<group.pending,moreError:false,error:false,
      slots:layout.slots,canvasHeight:layout.height,
      gestureHint:items.length>0&&!hasSeenGestureHint()},()=>this.measure());
  },
  measure() {
    if (!this.createSelectorQuery || this.data.mode!=='bubble' || !this.data.items.length) return;
    const view=this._view;
    this.createSelectorQuery().select('.viewport').boundingClientRect(rect=>{
      if (!rect?.width || !rect.height || !view || view!==this._view || this.data.mode!=='bubble') return;
      this._width=rect.width;
      this._height=rect.height;
      const {slots,height}=bubbleLayout(this.data.items.length,rect.width,rect.height);
      this.setData({slots,canvasHeight:height});
    }).exec();
  },
  onGroup(e) {
    return this._selectGroup(e.currentTarget.dataset.key);
  },
  _selectGroup(active) {
    const view=this._view;
    if (!view?.tabs.length || this.data.active===active || !this._valid(view)) return;
    this._depth=1;
    this._resetScroll();
    this.setData({active});
    this._render(view);
    if (this._needsPage(view)) return this._load(view);
  },
  _switchGroupBySwipe(delta) {
    const tabs=this.data.tabs || [];
    const index=tabs.findIndex(tab=>tab.key===this.data.active);
    const next=index+delta;
    if (index<0 || next<0 || next>=tabs.length) return;
    return this._selectGroup(tabs[next].key);
  },
  onViewportTouchStart(e) {
    const touch=e.touches && e.touches[0];
    if (!touch || this.data.tabs.length<2 || this._cardTouching) return;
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
    if (action) return this._switchGroupBySwipe(action==='next'?1:-1);
  },
  onViewportTouchCancel() { this._navSwipe=null; },
  onCardGestureStart() { this._cardTouching=true; this._navSwipe=null; },
  onCardGestureEnd() { this._cardTouching=false; },
  onSwipeNext() { return this._switchGroupBySwipe(1); },
  onMode(e) {
    const mode=e.currentTarget.dataset.mode;
    if (!['bubble','list'].includes(mode) || !this._view?.tabs.length || !this._valid(this._view)) return;
    try { if (this._uid) wx.setStorageSync(preference(this._uid),mode); } catch {}
    this._resetScroll();
    this.setData({mode});
    this._render(this._view);
    if (this._needsPage(this._view)) return this._load(this._view);
  },
  _resetScroll() {
    // scroll-view 不会将用户滚动位置同步回绑定值，先对齐再回顶。
    if (this._scroll) this.setData({scrollTop:this._scroll});
    this._scroll=0;
    this.setData({scrollTop:0});
  },
  onScroll(e) { this._scroll=e.detail.scrollTop; },
  loadMore() {
    if (!this.data.more || this.data.moreError || this.data.loading || this.data.error) return;
    return this.retryMore();
  },
  retryMore() {
    if (!this._view?.cursor || this._inflight) return;
    this._depth=this.data.items.length+1;
    this.setData({loadingMore:true,moreError:false});
    return this._load(this._view);
  },
  retry() { return this.refresh(); },
  onDetail(e) {
    markGestureHintSeen();
    const taskId=e.detail.taskId;
    const detailPreview=this.data.items.find(item=>item._id===taskId)||null;
    this.setData({detailVisible:true,detailTaskId:taskId,detailPreview,gestureHint:false});
  },
  dismissGestureHint() {
    markGestureHintSeen();
    this.setData({gestureHint:false});
  },
  onDetailClose() { this.setData({detailVisible:false,detailTaskId:'',detailPreview:null}); },
  onChange() { this.onDetailClose(); return this.refresh(); },
  onDetailSaved(e) { return e && e.detail && e.detail.keepOpen ? this.refresh() : this.onChange(); },
  onDetailCompleted(e) {
    this._completion.accept(e.detail);
    return this.onChange();
  },
  _removeForCompletion(taskId) {
    const items=this.data.items || [];
    const index=items.findIndex(item=>item._id===taskId);
    if (index<0) return null;
    if (!this._hiddenCompletionIds) this._hiddenCompletionIds=new Set();
    this._hiddenCompletionIds.add(taskId);
    const snapshot={taskId,index,item:items[index]};
    if (this._view) this._render(this._view);
    else this.setData({items:items.filter(item=>item._id!==taskId)});
    return snapshot;
  },
  _restoreCompletedItem(snapshot) {
    if (!snapshot) return;
    if (this._hiddenCompletionIds) this._hiddenCompletionIds.delete(snapshot.taskId);
    if (this._view) this._render(this._view);
    else {
      const items=(this.data.items || []).slice();
      if (!items.some(item=>item._id===snapshot.taskId)) {
        items.splice(Math.min(snapshot.index,items.length),0,snapshot.item);
        this.setData({items},()=>this.measure());
      }
    }
  },
  onComplete(e) {
    markGestureHintSeen();
    if (this.data.gestureHint) this.setData({gestureHint:false});
    return this._completion.complete(e.detail.taskId);
  },
  onUndo() { return this._completion.undo(); },
  async _loadDigest() {
    if (!this._fromDailyReview) return;
    const token=++this._digestToken;
    try {
      const payload=await this._digestClient.getSettings();
      if (token!==this._digestToken||this._unloaded) return;
      this._applyDigest(describeReview(payload,Date.now()));
    } catch {}
  },
  _applyDigest(info) {
    const bar=digestBar(info);
    this.setData({digestBooked:bar.booked,digestNeedsCheck:Boolean(bar.needsCheck),
      digestStatusText:bar.statusText,digestActionLabel:bar.actionLabel});
  },
  async onDigestReserve() {
    if (!this._fromDailyReview||this.data.digestBusy||this.data.digestBooked||this.data.digestNeedsCheck) return;
    const token=++this._digestToken;
    const pending=this._digestClient.reserve();
    this.setData({digestBusy:true,digestError:''});
    const result=await pending;
    if (token!==this._digestToken||this._unloaded) return;
    if (result.ok) {
      this._applyDigest(result.info);
      this.setData({digestBusy:false});
    } else {
      this.setData({digestBusy:false,digestError:result.error});
      if (['ALREADY_RESERVED','CONFLICT','IN_FLIGHT','REQUEST_EXPIRED'].includes(result.code)) this._loadDigest();
    }
  }
});
