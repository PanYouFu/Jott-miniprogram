'use strict';
const api=require('../../utils/interaction-api');
const {normalizeHistoryRecord,mergeHistoryPage,groupHistory}=require('../../utils/history');
const app=getApp();
const {getTheme,syncPageTheme}=require('../../utils/theme');
const currentUid=()=>app.globalData.currentUser?.uid || '';

Page({
  data:{
    theme:getTheme(),statusBarHeight:0,loading:true,loadError:false,groups:[],empty:false,hasMore:false,
    loadingMore:false,loadMoreError:false,skeletonRows:[1,2,3,4]
  },
  onLoad() {
    syncPageTheme(this);
    const info=wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const menu=wx.getMenuButtonBoundingClientRect?.();
    this.setData({statusBarHeight:menu?.height ? Math.max(0,menu.top+(menu.height-44)/2) : info.statusBarHeight});
    this._requestToken=0;
  },
  onShow() { syncPageTheme(this); return this._loadPage(true); },
  onHide() { this._requestToken++; },
  onUnload() { this._requestToken++; },
  onReachBottom() {
    if (!this.data.loadMoreError) return this._loadPage(false);
  },
  onRetry() { if (!this.data.loading) return this._loadPage(true); },
  onLoadMoreTap() { return this._loadPage(false); },
  onBack() {
    if (getCurrentPages().length>1) wx.navigateBack();
    else wx.reLaunch({url:'/pages/home/index'});
  },
  async _loadPage(reset,retry=true) {
    if (!reset && (this.data.loading || this.data.loadingMore || !this.data.hasMore)) return;
    const token=++this._requestToken;
    if (this._uid!==currentUid()) reset=true;
    if (reset) {
      this._records=[];
      this._nextSkip=0;
      this.setData({loading:true,loadingMore:false,groups:[],empty:false,hasMore:false,loadError:false,loadMoreError:false});
    } else this.setData({loadingMore:true,loadMoreError:false});
    try {
      if (!currentUid() && app.userReady) await app.userReady;
      if (token!==this._requestToken) return;
      const uid=this._uid=currentUid();
      const result=await api.task('getHistory',{skip:this._nextSkip,limit:30});
      if (token!==this._requestToken) return;
      if (uid!==currentUid()) return this._loadPage(true);
      if (!reset && result.revision!==this._revision) return this._loadPage(true,false);
      if (!Array.isArray(result.records) || (result.hasMore && !(result.nextSkip>this._nextSkip))) {
        throw new Error('历史分页无效');
      }
      const rows=result.records.map(normalizeHistoryRecord).filter(Boolean);
      this._records=mergeHistoryPage(this._records,rows);
      this._nextSkip=result.nextSkip;
      this._revision=result.revision;
      this.setData({groups:groupHistory(this._records),hasMore:result.hasMore===true,
        empty:!this._records.length,loading:false,loadingMore:false});
    } catch (err) {
      if (token!==this._requestToken) return;
      if (retry && err.code==='CONFLICT') return this._loadPage(true,false);
      if (/^AUTH_/.test(err.code) || this._uid!==currentUid()) {
        reset=true;
        this._records=[];
        this.setData({groups:[],empty:false,hasMore:false});
      }
      this.setData({loading:false,loadingMore:false,loadError:reset,loadMoreError:!reset});
    }
  }
});
