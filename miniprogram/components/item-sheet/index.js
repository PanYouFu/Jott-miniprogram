'use strict';
const api = require('../../utils/interaction-api');
const draftApi = require('../../utils/item-draft');
const {newRequestId} = require('../../utils/capture-draft');
const {createPhoneCalendar} = require('../../utils/phone-calendar');

const clone = value => JSON.parse(JSON.stringify(value));
const detailOptions = scenes => [{key:'',label:'未归类',scene:null}].concat(
  (scenes || []).map(scene => ({key:'id:'+scene._id,label:scene.name,scene:{id:scene._id}})));

Component({
  options: {styleIsolation:'apply-shared'},
  properties: {
    visible: Boolean,
    taskId: {type:String,value:''},
    scenes: {type:Array,value:[]}
  },
  data: {
    loading:false,error:'',task:null,routine:null,original:null,draft:null,dirty:false,
    revision:0,sceneList:[],sceneOptions:[{key:'',label:'未归类',scene:null}],confirmingDelete:false,saving:false,savingText:'',conflictNotice:'',
    calendar:null,calendarSupported:false,calendarMarked:false,calendarLabel:'添加到手机日历',calendarBusy:false,calendarStatus:'',calendarError:''
  },
  lifetimes: { attached() { this._phoneCalendar=createPhoneCalendar(); }, detached() { this._unloaded=true; } },
  observers: {
    'visible, taskId'(visible, taskId) {
      if (!visible) { this._token=(this._token||0)+1; return; }
      if (taskId) this._load(taskId);
    }
  },
  methods: {
    noop() {},
    _uid() { try { const app=getApp(); return app.globalData.currentUser && app.globalData.currentUser.uid || ''; } catch { return ''; } },
    _syncCalendar(calendar, taskId) {
      const supported=Boolean(this._phoneCalendar && this._phoneCalendar.isSupported());
      const marked=supported && calendar ? this._phoneCalendar.isAdded(this._uid(),{...calendar,taskId}) : false;
      return {calendar:calendar||null,calendarSupported:supported,calendarMarked:marked,calendarLabel:supported&&calendar?this._phoneCalendar.buttonLabel(marked):'添加到手机日历'};
    },
    async _load(taskId, preserve) {
      this._token=(this._token||0)+1;
      const token=this._token;
      this.setData({loading:true,error:'',confirmingDelete:false,saving:false,conflictNotice:'',calendarStatus:'',calendarError:''});
      try {
        const item=await api.task('getItem',{taskId});
        if (token!==this._token || !this.properties.visible) return;
        const scenes=Array.isArray(item.scenes) ? item.scenes : [];
        if (!item.task || item.task.status!=='pending') {
          throw Object.assign(new Error('这件事项已经完成或不存在'),{code:'NOT_FOUND'});
        }
        const original=draftApi.editable(item.task);
        const cal=this._syncCalendar(item.calendar,item.task._id);
        if (preserve) {
          const draft=clone(preserve.draft);
          this.setData({loading:false,error:'',task:item.task,routine:item.routine || null,
            original,draft,dirty:Object.keys(draftApi.diff(original,draft)).length>0,
            revision:item.revision,sceneList:scenes,sceneOptions:detailOptions(scenes),confirmingDelete:false,saving:false,...cal});
        } else {
          this._pending=null;
          this._pendingSignature='';
          this.setData({loading:false,error:'',task:item.task,routine:item.routine || null,
            original,draft:clone(original),dirty:false,revision:item.revision,
            sceneList:scenes,sceneOptions:detailOptions(scenes),confirmingDelete:false,saving:false,savingText:'',conflictNotice:'',...cal});
        }
      } catch (err) {
        if (token!==this._token || !this.properties.visible) return;
        if (preserve) {
          this.setData({saving:false,savingText:'',error:'现有版本已失效，请关闭后重新打开'});
        } else this.setData({loading:false,error:err.message || '没能读取这条记录'});
      }
    },
    retryLoad() { return this._load(this.properties.taskId); },
    onClose() {
      if (this.data.saving) return;
      this._token=(this._token||0)+1;
      this.setData({confirmingDelete:false});
      this.triggerEvent('close');
    },
    onChange(e) {
      if (this.data.saving || !this.data.original) return;
      const patch={...(e.detail || {})};
      if ('scene' in patch) {
        patch.scene_id=patch.scene && patch.scene.id ? patch.scene.id : null;
        delete patch.scene;
        delete patch.proposalName;
      }
      if ('routine' in patch && patch.routine) { patch.planned_date=null; patch.time_text=null; }
      const draft={...this.data.draft,...patch};
      if(patch.routine) { draft.planned_date=null; draft.time_text=null; }
      if(patch.planned_at && !('planned_date' in patch)) { draft.planned_date=null; draft.time_text=null; }
      if(patch.planned_date) { draft.planned_at=null; draft.time_text=null; }
      if(patch.time_text) { draft.planned_at=null; draft.planned_date=null; }
      this.setData({draft,dirty:Object.keys(draftApi.diff(this.data.original,draft)).length>0,error:'',calendarStatus:'',calendarError:''});
    },
    async onSave() {
      if (!this.data.original || this.data.saving) return;
      const request=newRequestId();
      const prepared=draftApi.prepareSave(this.data.task,this.data.revision,this.data.draft,request);
      if (!prepared.ok) {
        if (prepared.unchanged) this.setData({dirty:false});
        else this.setData({error:prepared.error});
        return;
      }
      const fields=prepared.payload;
      const signature=JSON.stringify([fields.taskId,fields.revision,fields.patch]);
      if (!this._pending || this._pendingSignature!==signature) {
        this._pending={signature,requestId:fields.requestId,fields};
        this._pendingSignature=signature;
      }
      this.setData({saving:true,savingText:'正在保存…',error:'',conflictNotice:''});
      try {
        const result=await api.task('updateItem',this._pending.fields);
        this._pending=null;this._pendingSignature='';
        this.setData({saving:false,savingText:''});
        this.triggerEvent('saved',{taskId:this.data.task._id,revision:result.revision,task:result.task,routine:result.routine,calendar:result.calendar||null});
      } catch (err) {
        if (err.code==='CONFLICT') {
          await this._load(this.data.task._id,{draft:clone(this.data.draft)});
          if (this.data.original) this.setData({conflictNotice:
            '这条事项刚有新变化：「'+(this.data.original.content || '').slice(0,40)+'」。你的修改还保留，请核对后再保存。'});
          this._pending=null;this._pendingSignature='';
        } else if (err.code==='NOT_FOUND' || err.code==='INVALID_STATE') {
          this.setData({saving:false,savingText:'',error:err.message || '事项状态已变化'});
          this.triggerEvent('missing',{taskId:this.data.task._id});
        } else {
          this.setData({saving:false,savingText:'',error:'没有保存成功，可以再用同一份修改重试'});
        }
      }
    },
    onRequestDelete() {
      if (this.data.saving || this.data.dirty) return;
      this.setData({confirmingDelete:true,error:''});
    },
    onCancelDelete() { this.setData({confirmingDelete:false}); },
    async onConfirmDelete() {
      if (this.data.saving || !this.data.task) return;
      this.setData({saving:true,savingText:'正在删除…',error:''});
      if (!this._deletePending || this._deletePending.taskId!==this.data.task._id) {
        this._deletePending={taskId:this.data.task._id,revision:this.data.revision,requestId:newRequestId()};
      }
      try {
        const result=await api.task('deleteItem',{taskId:this.data.task._id,
          revision:this._deletePending.revision,requestId:this._deletePending.requestId});
        this._deletePending=null;
        this.setData({saving:false,savingText:'',confirmingDelete:false});
        this.triggerEvent('deleted',{taskId:this.data.task._id,result});
      } catch (err) {
        if (['REQUEST_EXPIRED','NOT_FOUND','INVALID_STATE'].includes(err.code)) this._deletePending=null;
        if (err.code==='CONFLICT') {
          await this._load(this.data.task._id,{draft:clone(this.data.draft)});
          if (this.data.original) this.setData({conflictNotice:'内容刚有新变化，请核对后再删除。'});
        } else if (err.code==='NOT_FOUND' || err.code==='INVALID_STATE') {
          this.setData({saving:false,savingText:'',error:err.message || '事项已经发生变化'});
          this.triggerEvent('missing',{taskId:this.data.task._id});
        } else this.setData({saving:false,savingText:'',error:'没有删除成功，请重试'});
      }
    },
    async onComplete() {
      if (this.data.saving || this.data.dirty || !this.data.task) return;
      this.setData({saving:true,savingText:'正在完成…',error:''});
      if (!this._completePending || this._completePending.taskId!==this.data.task._id) {
        this._completePending={taskId:this.data.task._id,requestId:newRequestId()};
      }
      try {
        const result=await api.task('completeItem',{taskId:this._completePending.taskId,
          requestId:this._completePending.requestId});
        this._completePending=null;
        this.setData({saving:false,savingText:''});
        this.triggerEvent('completed',{taskId:this.data.task._id,...result});
      } catch (err) {
        if (['NOT_FOUND','INVALID_STATE','REQUEST_EXPIRED'].includes(err.code)) this._completePending=null;
        if (err.code==='NOT_FOUND' || err.code==='INVALID_STATE') {
          this.setData({saving:false,savingText:'',error:err.message || '事项已经发生变化'});
          this.triggerEvent('missing',{taskId:this.data.task._id});
        } else this.setData({saving:false,savingText:'',error:'没有完成，请重试'});
      }
    },
    async onPhoneCalendar() {
      if(this.data.calendarBusy || this.data.dirty || !this.data.calendar) return;
      this.setData({calendarBusy:true,calendarStatus:'',calendarError:''});
      const result=await this._phoneCalendar.invoke({...this.data.calendar,taskId:this.data.task._id},this._uid());
      if(this._unloaded) return;
      if(result.status==='success') this.setData({calendarBusy:false,calendarMarked:true,calendarLabel:this._phoneCalendar.buttonLabel(true),calendarStatus:result.message,calendarError:''});
      else if(result.status==='expired') { this.setData({calendarBusy:false,calendarError:result.message||'时间已过，请刷新后再试'}); this._load(this.data.task._id,{draft:this.data.draft}).catch(()=>{}); }
      else if(result.status==='denied'||result.status==='failed') this.setData({calendarBusy:false,calendarError:result.message});
      else this.setData({calendarBusy:false,calendarSupported:false});
    }
  }
});
