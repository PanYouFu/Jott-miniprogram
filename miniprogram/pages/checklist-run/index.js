'use strict';
const api=require('../../utils/interaction-api');
const {newRequestId}=require('../../utils/capture-draft');
const {getTheme,syncPageTheme}=require('../../utils/theme');
const CHECKLIST_SYNC_DELAY_MS=300;

function decorateRun(run){
  if(!run)return null;
  const items=(run.items||[]).map(item=>({runItemId:item.runItemId,content:item.content,checked:item.checked===true}));
  return {...run,items,total:items.length,checked:items.filter(item=>item.checked).length};
}
function decorateRecord(record){
  if(!record)return null;
  const items=(record.items||[]).map(item=>({runItemId:item.runItemId,content:item.content,checked:item.checked===true}));
  return {...record,items,summary:items.map(item=>item.content).join('、'),total:items.length,checked:items.filter(item=>item.checked).length};
}

Page({
  data:{theme:getTheme(),statusBarHeight:0,checklistId:'',loading:true,loadingText:'正在读取…',error:'',notFound:false,
    mode:'loading',checklist:null,run:null,revision:null,finishing:false,actionError:'',
    completion:null,supplementVisible:false},
  onLoad(options={}){
    syncPageTheme(this);
    const info=wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync();
    this.setData({statusBarHeight:info.statusBarHeight||0,checklistId:decodeURIComponent(options.checklistId||''),mode:'loading'});
    this._unloaded=false;this._visible=false;this._syncGeneration=0;this._optimistic=new Map();
    this._serverRun=null;this._serverRevision=null;this._syncInFlight=null;this._syncTimer=null;this._flushPromise=null;
  },
  async onShow(){
    syncPageTheme(this);this._visible=true;
    if(this._skipNextShow){this._skipNextShow=false;return;}
    if(this.data.mode==='completed'&&this.data.completion)return;
    if(this.data.mode==='active'&&this._serverRun&&(this._optimistic.size||this._syncInFlight)){
      const synced=await this._flushChecklistSync();
      if(!synced||this._unloaded||!this._visible)return;
    }
    return this.load();
  },
  onHide(){
    this._visible=false;
    if(this.data.mode==='active'&&(this._optimistic.size||this._syncInFlight))this._flushChecklistSync().catch(()=>{});
  },
  onUnload(){
    if(this.data.mode==='active'&&(this._optimistic.size||this._syncInFlight||this._syncTimer))this._flushChecklistSync().catch(()=>{});
    this._unloaded=true;this._visible=false;this._seq=(this._seq||0)+1;
    this._clearSyncTimer();
  },
  _clearSyncTimer(){if(this._syncTimer){clearTimeout(this._syncTimer);this._syncTimer=null;}},
  _resetChecklistSync(run){
    this._clearSyncTimer();this._syncGeneration=(this._syncGeneration||0)+1;
    this._optimistic=new Map();this._syncInFlight=null;this._serverRun=run?decorateRun(run):null;
  },
  _renderRun(){
    if(!this._serverRun){this.setData({run:null});return null;}
    const items=this._serverRun.items.map(item=>({...item,checked:this._optimistic.has(item.runItemId)?this._optimistic.get(item.runItemId):item.checked}));
    const run={...this._serverRun,items,total:items.length,checked:items.filter(item=>item.checked).length};
    this.setData({run});return run;
  },
  _scheduleSync(){
    if(this._syncTimer||this._syncInFlight||!this._optimistic.size||this._unloaded)return;
    this._syncTimer=setTimeout(()=>{
      this._syncTimer=null;
      this._flushChecklistSync().catch(()=>{});
    },CHECKLIST_SYNC_DELAY_MS);
  },
  _sendChecklistSync(flight){
    const promise=(async()=>{
      try{
        const result=await api.task('setChecklistRunItemsChecked',{...flight.request});
        if(flight.generation!==this._syncGeneration)return false;
        if(this._syncInFlight===flight)this._syncInFlight=null;
        this._serverRun=decorateRun(result.run);
        this._serverRevision=result.revision;
        for(const [runItemId,checked] of Object.entries(flight.batch)){
          if(this._optimistic.get(runItemId)===checked)this._optimistic.delete(runItemId);
        }
        if(!this._unloaded){this.setData({revision:result.revision,actionError:''});this._renderRun();}
        return true;
      }catch(err){
        if(flight.generation!==this._syncGeneration)return false;
        if(this._syncInFlight===flight)this._syncInFlight=null;
        if(['CONFLICT','NOT_FOUND','INVALID_STATE','REQUEST_EXPIRED'].includes(err.code)){
          this._optimistic.clear();
          if(this._unloaded)return false;
          await this.load();
          if(!this._unloaded&&this.data.mode==='active')this.setData({actionError:err.message||'进度已变化，请重试'});
          return false;
        }
        this._optimistic.clear();
        if(!this._unloaded){this._renderRun();this.setData({actionError:'没有更新成功，请再点一次重试'});}
        return false;
      }
    })();
    flight.promise=promise;this._syncInFlight=flight;return promise;
  },
  _flushChecklistSync(){
    if(this._flushPromise)return this._flushPromise;
    const promise=this._drainChecklistSync().finally(()=>{if(this._flushPromise===promise)this._flushPromise=null;});
    this._flushPromise=promise;return promise;
  },
  async _drainChecklistSync(){
    this._clearSyncTimer();
    if(this.data.mode!=='active'||!this._serverRun)return false;
    const generation=this._syncGeneration;
    while(this._optimistic.size||this._syncInFlight){
      if(this._syncInFlight){
        const ok=await this._syncInFlight.promise;
        if(!ok||generation!==this._syncGeneration)return false;
        continue;
      }
      const updates=[];
      for(const [runItemId,checked] of Array.from(this._optimistic.entries())){
        const serverItem=this._serverRun.items.find(item=>item.runItemId===runItemId);
        if(!serverItem||serverItem.checked===checked){this._optimistic.delete(runItemId);continue;}
        updates.push({runItemId,checked});
      }
      if(!updates.length)continue;
      const batch={};updates.forEach(row=>{batch[row.runItemId]=row.checked;});
      const request={requestId:newRequestId(),checklistId:this.data.checklistId,runId:this._serverRun._id,updates,revision:this._serverRevision};
      const flight={batch,request,generation,promise:null};
      const ok=await this._sendChecklistSync(flight);
      if(!ok||generation!==this._syncGeneration)return false;
    }
    return true;
  },
  async load(){
    const seq=(this._seq=(this._seq||0)+1);
    this._clearSyncTimer();
    if((!this.data.checklist&&!this.data.completion)||this.data.error){
      this.setData({loading:true,loadingText:'正在读取…',error:'',notFound:false,actionError:'',mode:'loading'});
    }else this.setData({error:'',notFound:false,actionError:''});
    try{
      const result=await api.task('getChecklistRun',{checklistId:this.data.checklistId});
      if(seq!==this._seq||this._unloaded||!this._visible)return;
      const run=decorateRun(result.run);
      this.setData({checklist:result.checklist,revision:result.revision,completion:null});
      if(run){
        this._lastRunId=run._id;this._startPending=null;this._startSignature='';this._resetChecklistSync(run);
        this._serverRevision=result.revision;
        this.setData({loading:false,loadingText:'正在读取…',error:'',notFound:false,mode:'active',run:this._serverRun,actionError:''});
        return;
      }
      if(this._lastRunId){
        try{
          const recordResult=await api.task('getChecklistRecord',{runId:this._lastRunId});
          if(seq!==this._seq||this._unloaded||!this._visible)return;
          const completion=decorateRecord(recordResult.record);
          this._resetChecklistSync(null);
          this.setData({loading:false,loadingText:'正在读取…',error:'',notFound:false,mode:'completed',completion,run:null,
            checklist:{...result.checklist,name:completion.checklistName},revision:recordResult.revision,actionError:''});
          return;
        }catch(recordErr){
          if(seq!==this._seq||this._unloaded||!this._visible)return;
          if(recordErr.code==='CONFLICT'){
            await this.load();
            return;
          }
          if(recordErr.code!=='NOT_FOUND'){
            this.setData({loading:false,loadingText:'正在读取…',mode:'start-error',error:'暂时没能读取这份清单，请重试',actionError:''});
            return;
          }
        }
        this._resetChecklistSync(null);
        this.setData({loading:false,loadingText:'正在读取…',error:'',notFound:false,mode:'ended',run:null,actionError:''});
        return;
      }
      this.setData({loading:true,loadingText:'正在进入核对…',error:'',notFound:false,mode:'starting',run:null,actionError:''});
      const outcome=await this._startRunRequest();
      if(seq!==this._seq||this._unloaded||!this._visible)return;
      if(outcome.ok){
        const started=outcome.result;
        this._lastRunId=started.run._id;this._resetChecklistSync(started.run);
        this._serverRevision=started.revision;
        this.setData({loading:false,loadingText:'正在读取…',error:'',notFound:false,mode:'active',
          checklist:{...this.data.checklist,itemCount:started.checklist.items.length},run:this._serverRun,
          revision:started.revision,actionError:'',completion:null});
        return;
      }
      const startError=outcome.error;
      if(['CONFLICT','NOT_FOUND','INVALID_STATE'].includes(startError.code)){
        await this.load();
        return;
      }
      this.setData({loading:false,loadingText:'正在读取…',mode:'start-error',error:startError.code==='CHECKLIST_EMPTY'?startError.message:'暂时没能进入核对，请重试',actionError:''});
    }catch(err){
      if(seq!==this._seq||this._unloaded||!this._visible)return;
      if(err.code==='NOT_FOUND')this.setData({loading:false,loadingText:'正在读取…',notFound:true,error:''});
      else this.setData({loading:false,loadingText:'正在读取…',error:'暂时没能读取这份清单，请重试'});
    }
  },
  _startRunRequest(){
    const signature=JSON.stringify([this.data.checklistId,this.data.revision]);
    if(this._startPromise&&this._startPromiseSignature===signature)return this._startPromise;
    if(!this._startPending||this._startSignature!==signature){
      this._startPending={requestId:newRequestId(),checklistId:this.data.checklistId,revision:this.data.revision};
      this._startSignature=signature;
    }
    const pending=this._startPending;
    this._startPromiseSignature=signature;
    const promise=api.task('startChecklistRun',{...pending}).then(result=>{
      if(this._startPending===pending){this._startPending=null;this._startSignature='';}
      return {ok:true,result};
    },error=>{
      if(['CONFLICT','NOT_FOUND','INVALID_STATE'].includes(error.code)&&this._startPending===pending){
        this._startPending=null;this._startSignature='';
      }
      return {ok:false,error};
    });
    this._startPromise=promise;
    promise.then(()=>{if(this._startPromise===promise){this._startPromise=null;this._startPromiseSignature='';}});
    return promise;
  },
  retryLoad(){return this.load();},
  async onBack(){
    if(this._backing)return;
    this._backing=true;
    try{
      if(this.data.mode==='active'&&(this._optimistic.size||this._syncInFlight)){
        const synced=await this._flushChecklistSync();
        if(!synced||this._unloaded)return;
      }
      if(getCurrentPages().length>1)wx.navigateBack();else wx.reLaunch({url:'/pages/home/index'});
    }finally{this._backing=false;}
  },
  onBackToLibrary(){return this.onBack();},
  onViewHistory(){this._skipNextShow=true;wx.navigateTo({url:'/pages/history/index?category=checklists'});},
  onToggle(e){
    if(this.data.finishing||this.data.mode!=='active'||!this.data.run||!this._serverRun)return;
    const runItemId=e.currentTarget.dataset.id;
    const current=this.data.run.items.find(row=>row.runItemId===runItemId);
    const serverItem=this._serverRun.items.find(row=>row.runItemId===runItemId);
    if(!current||!serverItem)return;
    const desired=!current.checked;
    const inFlight=Boolean(this._syncInFlight&&Object.prototype.hasOwnProperty.call(this._syncInFlight.batch,runItemId));
    if(!inFlight&&desired===serverItem.checked)this._optimistic.delete(runItemId);
    else this._optimistic.set(runItemId,desired);
    this.setData({actionError:''});
    this._renderRun();
    if(this._optimistic.size)this._scheduleSync();
    else if(!this._syncInFlight)this._clearSyncTimer();
  },
  async onFinish(){
    if(this.data.finishing||this.data.mode!=='active'||!this.data.run)return;
    this.setData({finishing:true,actionError:''});
    if(this._optimistic.size||this._syncInFlight){
      const synced=await this._flushChecklistSync();
      if(!synced){
        if(!this._unloaded&&this.data.mode==='active')this.setData({finishing:false});
        return;
      }
    }
    if(this._unloaded||this.data.mode!=='active'||!this.data.run){
      if(!this._unloaded&&this.data.mode==='active')this.setData({finishing:false});
      return;
    }
    const run=this.data.run;
    const signature=JSON.stringify([run._id,this.data.revision]);
    if(!this._finishPending||this._finishSignature!==signature){this._finishPending={requestId:newRequestId(),checklistId:this.data.checklistId,runId:run._id,revision:this.data.revision};this._finishSignature=signature;}
    try{
      const result=await api.task('completeChecklistRun',{...this._finishPending});
      this._finishPending=null;this._finishSignature='';
      if(this._unloaded)return;
      const record=decorateRecord(result.record);
      this._resetChecklistSync(null);
      this.setData({finishing:false,mode:'completed',completion:record,run:null,checklist:{...this.data.checklist,name:record.checklistName},revision:result.revision});
    }catch(err){
      if(['CONFLICT','NOT_FOUND','INVALID_STATE','REQUEST_EXPIRED'].includes(err.code)){this._finishPending=null;this._finishSignature='';await this.load();if(!this._unloaded)this.setData({finishing:false,actionError:err.message||'核对已变化，请重试'});}
      else if(!this._unloaded)this.setData({finishing:false,actionError:'完成结果暂未确认，请再点一次重试'});
    }
  },
  async onOpenSupplement(){
    if(this.data.finishing||this.data.mode!=='active'||!this.data.run||this._supplementOpening)return;
    this._supplementOpening=true;
    try{
      if(this._optimistic.size||this._syncInFlight){
        const synced=await this._flushChecklistSync();
        if(!synced||this._unloaded||this.data.mode!=='active'||!this.data.run)return;
      }
      this.setData({supplementVisible:true});
      const capture=this.selectComponent&&this.selectComponent('#supplementCapture');
      if(capture&&capture.start)capture.start({context:'checklistSupplement',checklistId:this.data.checklistId,runId:this.data.run._id,revision:this.data.revision});
    }finally{this._supplementOpening=false;}
  },
  onSupplementClose(){this.setData({supplementVisible:false});},
  onSupplementSaved(){this.setData({supplementVisible:false});wx.showToast({title:'已加入本次核对',icon:'none'});return this.load();},
  onSupplementStale(){const capture=this.selectComponent&&this.selectComponent('#supplementCapture');if(capture&&capture.close)capture.close();this.setData({supplementVisible:false});return this.load();}
});
