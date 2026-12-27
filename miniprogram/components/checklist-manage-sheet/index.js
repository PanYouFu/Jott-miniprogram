'use strict';
const api=require('../../utils/interaction-api');
const {newRequestId}=require('../../utils/capture-draft');

Component({
  options:{styleIsolation:'apply-shared'},
  properties:{visible:Boolean,checklistId:{type:String,value:''}},
  data:{loading:false,error:'',checklist:null,name:'',nameDirty:false,newItem:'',canAdd:false,revision:null,hasActiveRun:false,saving:false,savingText:'',actionError:'',confirmDelete:false},
  observers:{'visible, checklistId'(visible,id){if(!visible){this._token=(this._token||0)+1;return;}if(id)this._load(id);}},
  methods:{
    noop(){},
    async _load(id){
      const token=this._token=(this._token||0)+1;
      this.setData({loading:true,error:'',checklist:null,confirmDelete:false,actionError:'',newItem:''});
      try{
        const result=await api.task('getChecklistRun',{checklistId:id});
        if(token!==this._token||!this.properties.visible)return;
        this._pending=null;this._pendingSignature='';
        this.setData({loading:false,error:'',checklist:result.checklist,name:result.checklist.name,nameDirty:false,newItem:'',canAdd:false,revision:result.revision,hasActiveRun:Boolean(result.run),saving:false});
      }catch(err){if(token!==this._token||!this.properties.visible)return;this.setData({loading:false,error:err.code==='NOT_FOUND'?'这份清单已经不在了':'暂时没能读取，请重试'});}
    },
    close(){if(this.data.saving)return;this.triggerEvent('close');},
    onName(e){if(this.data.saving)return;const name=String(e.detail.value||'');this.setData({name,nameDirty:name.trim()!==String(this.data.checklist&&this.data.checklist.name||''),actionError:''});},
    onNewItem(e){if(this.data.saving)return;const newItem=String(e.detail.value||'');this.setData({newItem,canAdd:Boolean(newItem.trim()),actionError:''});},
    async _send(signature,fields,onSuccess){
      if(this.data.saving)return;
      if(this._pending&&this._pendingSignature!==signature){this.setData({actionError:'上一次修改结果还没确认，请先重试'});return;}
      if(!this._pending||this._pendingSignature!==signature){this._pendingSignature=signature;this._pending={...fields,requestId:newRequestId()};}
      this.setData({saving:true,savingText:'正在保存…',actionError:''});
      try{
        const result=await api.invoke('taskCrud',this._pending);
        this._pending=null;this._pendingSignature='';onSuccess(result);
        this.triggerEvent('changed',{checklistId:this.properties.checklistId});
      }catch(err){
        if(['CONFLICT','NOT_FOUND','INVALID_STATE','REQUEST_EXPIRED'].includes(err.code)||['INVALID_CHECKLIST_NAME','INVALID_CONTENT','CHECKLIST_FULL','CHECKLIST_EMPTY','INVALID_ARGUMENT'].includes(err.code)){
          this._pending=null;this._pendingSignature='';
          if(err.code==='CONFLICT'){await this._load(this.properties.checklistId);if(!this.data.error)this.setData({saving:false,savingText:'',actionError:'清单刚有变化，已刷新，请再试一次'});}
          else this.setData({saving:false,savingText:'',actionError:err.message||'没有保存成功'});
        } else this.setData({saving:false,savingText:'',actionError:'修改结果未确认，请再点一次重试'});
      }
    },
    async onRename(){
      const name=this.data.name.trim();if(!name){this.setData({actionError:'清单名称不能为空'});return;}
      const signature=JSON.stringify(['rename',this.properties.checklistId,this.data.revision,name]);
      await this._send(signature,{action:'renameChecklist',checklistId:this.properties.checklistId,name,revision:this.data.revision},result=>{
        this.setData({saving:false,savingText:'',checklist:result.checklist,name:result.checklist.name,nameDirty:false,revision:result.revision,hasActiveRun:Boolean(result.run),actionError:''});
      });
    },
    async onAddItem(){
      const content=this.data.newItem.trim();if(!content){this.setData({actionError:'写点要添加的内容'});return;}
      const signature=JSON.stringify(['add',this.properties.checklistId,this.data.revision,content]);
      await this._send(signature,{action:'addChecklistTemplateItems',checklistId:this.properties.checklistId,items:[{content}],revision:this.data.revision},result=>{
        this.setData({saving:false,savingText:'',checklist:result.checklist,name:result.checklist.name,nameDirty:false,revision:result.revision,newItem:'',canAdd:false,hasActiveRun:result.run?true:this.data.hasActiveRun,actionError:''});
      });
    },
    async onDeleteItem(e){
      if(this.data.checklist.items.length<=1){this.setData({actionError:'至少保留一项，或直接删除整份清单'});return;}
      const itemId=e.currentTarget.dataset.id;const signature=JSON.stringify(['deleteItem',this.properties.checklistId,this.data.revision,itemId]);
      await this._send(signature,{action:'deleteChecklistTemplateItem',checklistId:this.properties.checklistId,itemId,revision:this.data.revision},result=>{
        this.setData({saving:false,savingText:'',checklist:result.checklist,name:result.checklist.name,nameDirty:false,revision:result.revision,hasActiveRun:result.run?true:this.data.hasActiveRun,actionError:''});
      });
    },
    onAskDelete(){if(this.data.saving)return;this.setData({confirmDelete:true,actionError:''});},
    onCancelDelete(){if(!this.data.saving)this.setData({confirmDelete:false});},
    async onConfirmDelete(){
      if(this.data.saving)return;
      const signature=JSON.stringify(['deleteChecklist',this.properties.checklistId,this.data.revision]);
      if(this._pending&&this._pendingSignature!==signature){this.setData({actionError:'上一次修改结果还没确认，请先重试'});return;}
      if(!this._pending||this._pendingSignature!==signature){this._pendingSignature=signature;this._pending={action:'deleteChecklist',checklistId:this.properties.checklistId,revision:this.data.revision,requestId:newRequestId()};}
      this.setData({saving:true,savingText:'正在删除…',actionError:''});
      try{
        const result=await api.invoke('taskCrud',this._pending);this._pending=null;this._pendingSignature='';
        this.setData({saving:false,savingText:'',confirmDelete:false});
        this.triggerEvent('deleted',{checklistId:this.properties.checklistId,deletedActiveRunId:result.deletedActiveRunId||null});
      }catch(err){
        if(['CONFLICT','NOT_FOUND','REQUEST_EXPIRED'].includes(err.code)){this._pending=null;this._pendingSignature='';await this._load(this.properties.checklistId);if(!this.data.error)this.setData({saving:false,savingText:'',confirmDelete:false});}
        else this.setData({saving:false,savingText:'',actionError:'删除结果未确认，请再点一次重试'});
      }
    }
  }
});
