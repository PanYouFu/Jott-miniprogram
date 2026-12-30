'use strict';
const api=require('../../utils/interaction-api');
const {normalizeHistoryRecord,normalizeChecklistHistoryRecord,mergeHistoryPage,groupHistory}=require('../../utils/history');
const app=getApp();
const {getTheme,syncPageTheme}=require('../../utils/theme');
const {dayKey}=require('../../utils/scene-layout');
const currentUid=()=>app.globalData.currentUser&&app.globalData.currentUser.uid||'';

function snapshotView(raw){
  if(!raw||!raw._id)return null;
  const completed=Date.parse(raw.completed_at);const day=Number.isFinite(completed)?dayKey(completed):'';
  const items=(raw.items||[]).map(item=>({runItemId:item.runItemId,content:item.content,checked:item.checked===true}));
  return {...raw,items,total:items.length,checked:items.filter(i=>i.checked).length,
    dateLabel:day?Number(day.slice(5,7))+'月'+Number(day.slice(8))+'日':''};
}

Page({
  data:{theme:getTheme(),statusBarHeight:0,category:'items',loading:true,loadError:false,groups:[],empty:false,hasMore:false,
    loadingMore:false,loadMoreError:false,snapshotVisible:false,snapshotLoading:false,snapshotError:'',snapshot:null},
  onLoad(options={}){
    syncPageTheme(this);
    const info=wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync();
    const menu=wx.getMenuButtonBoundingClientRect&&wx.getMenuButtonBoundingClientRect();
    const category=options.category==='checklists'?'checklists':'items';
    this.setData({statusBarHeight:menu&&menu.height?Math.max(0,menu.top+(menu.height-44)/2):info.statusBarHeight,category});
    this._requestToken=0;this._snapshotToken=0;
  },
  onShow(){syncPageTheme(this);return this._loadPage(true);},
  onHide(){this._requestToken++;this._snapshotToken++;},
  onUnload(){this._requestToken++;this._snapshotToken++;},
  onReachBottom(){if(!this.data.loadMoreError)return this._loadPage(false);},
  onRetry(){if(!this.data.loading)return this._loadPage(true);},
  onLoadMoreTap(){return this._loadPage(false);},
  onBack(){if(getCurrentPages().length>1)wx.navigateBack();else wx.reLaunch({url:'/pages/home/index'});},
  onCategory(e){
    const category=e.currentTarget.dataset.category;
    if(!['items','checklists'].includes(category)||category===this.data.category)return;
    this.setData({category});return this._loadPage(true);
  },
  async _loadPage(reset,retry=true){
    if(!reset&&(this.data.loading||this.data.loadingMore||!this.data.hasMore))return;
    const token=++this._requestToken;
    if(this._uid!==currentUid())reset=true;
    const category=this.data.category;
    if(reset){
      const keepGroups=this._uid===currentUid() && category===this._loadedCategory;
      this._records=[];this._nextSkip=0;
      this.setData({loading:true,loadingMore:false,groups:keepGroups?this.data.groups:[],empty:false,hasMore:false,loadError:false,loadMoreError:false});
    }else this.setData({loadingMore:true,loadMoreError:false});
    try{
      const result=await api.task('getHistory',{category,skip:this._nextSkip,limit:30});
      if(token!==this._requestToken||category!==this.data.category)return;
      this._uid=currentUid();
      if(!reset&&result.revision!==this._revision)return this._loadPage(true,false);
      if(!Array.isArray(result.records)||(result.hasMore&&!(result.nextSkip>this._nextSkip)))throw new Error('历史分页无效');
      const normalize=category==='checklists'?normalizeChecklistHistoryRecord:normalizeHistoryRecord;
      const rows=result.records.map(normalize).filter(Boolean);
      this._records=mergeHistoryPage(this._records,rows);this._nextSkip=result.nextSkip;this._revision=result.revision;
      this._loadedCategory=category;
      this.setData({groups:groupHistory(this._records),hasMore:result.hasMore===true,empty:!this._records.length,loading:false,loadingMore:false});
    }catch(err){
      if(token!==this._requestToken||category!==this.data.category)return;
      if(retry&&err.code==='CONFLICT')return this._loadPage(true,false);
      if(/^AUTH_/.test(err.code)||this._uid!==currentUid()){reset=true;this._records=[];this.setData({groups:[],empty:false,hasMore:false});}
      this.setData({loading:false,loadingMore:false,loadError:reset,loadMoreError:!reset});
    }
  },
  async onOpenRecord(e){
    const runId=e.currentTarget.dataset.id;if(!runId)return;
    const token=++this._snapshotToken;
    this.setData({snapshotVisible:true,snapshotLoading:true,snapshotError:'',snapshot:null});
    try{
      const result=await api.task('getChecklistRecord',{runId});
      if(token!==this._snapshotToken)return;
      const snapshot=snapshotView(result.record);
      if(!snapshot)throw new Error('记录无效');
      this.setData({snapshotLoading:false,snapshot,empty:false});
    }catch(err){if(token!==this._snapshotToken)return;this.setData({snapshotLoading:false,snapshotError:'这份记录暂时没能读取'});}
  },
  onCloseSnapshot(){this._snapshotToken++;this.setData({snapshotVisible:false,snapshot:null,snapshotError:''});},
  noop(){}
});
