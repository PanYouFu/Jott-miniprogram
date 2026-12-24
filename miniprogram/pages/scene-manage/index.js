'use strict';
const api=require('../../utils/interaction-api');
const {newRequestId}=require('../../utils/capture-draft');
const {ICONS,validName,movedIds,otherScenes,mergeCopy,impactLines}=require('../../utils/scene-manage');
const app=getApp();
const {getTheme,syncPageTheme}=require('../../utils/theme');
const NONE='__none__';
const blankForm=()=>({formVisible:false,formMode:'create',editingId:'',name:'',icon:'',saving:false,formError:''});

Page({
  data:{
    theme:getTheme(),navTop:44,navRight:20,loading:true,error:'',scenes:[],sceneRevision:0,
    ...blankForm(),iconChoices:ICONS,sheet:'',selected:null,selectedIndex:-1,
    mergeTargets:[],mergeTargetId:'',preview:null,previewLoading:false,
    deleteTargetId:NONE,deleteTargets:[],deleteCopy:''
  },
  onLoad() {
    syncPageTheme(this);
    const info=wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const menu=wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
    this.setData({navTop:menu&&menu.height?Math.max(0,menu.top+(menu.height-44)/2):info.statusBarHeight,
      navRight:menu&&menu.left?info.windowWidth-menu.left+4:20});
    this._previewToken=0;
    this._changed=false;
  },
  noop() {},
  onShow() { syncPageTheme(this); return this.loadScenes(); },
  async loadScenes() {
    this.setData({loading:true,error:''});
    try {
      const data=await api.task('getScenes');
      const selectedId=this.data.selected && this.data.selected._id;
      const selected=selectedId?data.scenes.find(scene=>scene._id===selectedId) || null:null;
      this.setData({loading:false,scenes:data.scenes,sceneRevision:data.sceneRevision,
        selected,selectedIndex:selected?data.scenes.indexOf(selected):-1});
    } catch (err) {
      this.setData({loading:false,error:err.message || '没能读取场景'});
    }
  },
  onBack() { if (!this.data.saving) wx.navigateBack(); },
  emitChange(sourceId,targetId) {
    this._changed=true;
    const channel=this.getOpenerEventChannel && this.getOpenerEventChannel();
    if (channel && channel.emit) channel.emit('changed',{sourceId,targetId:targetId || ''});
  },
  openCreate() {
    this.setData({...blankForm(),formVisible:true,formMode:'create'});
  },
  onName(e) { this.setData({name:e.detail.value,formError:''}); },
  onIcon(e) { this.setData({icon:e.currentTarget.dataset.icon || ''}); },
  closeForm() { if (!this.data.saving) this.setData(blankForm()); },
  async _write(action,fields) {
    const signature=JSON.stringify([action,fields]);
    if (this._pending && this._pending.signature!==signature) {
      throw Object.assign(new Error('上一次操作结果尚未确认，请保持原内容重试'),{code:'RESULT_UNKNOWN'});
    }
    if (!this._pending) this._pending={signature,requestId:newRequestId()};
    try {
      const result=await api.task(action,{...fields,requestId:this._pending.requestId});
      this._pending=null;
      return result;
    } catch (err) {
      if (['CONFLICT','NOT_FOUND','INVALID_ARGUMENT','INVALID_SCENE_NAME','INVALID_REORDER',
        'INVALID_MERGE_TARGET','REQUEST_EXPIRED','INVALID_STATE'].includes(err.code)) this._pending=null;
      throw err;
    }
  },
  async saveForm() {
    if (this.data.saving) return;
    if (!validName(this.data.name)) {
      this.setData({formError:'场景名需为 1–10 个字，不能包含换行'});
      return;
    }
    this.setData({saving:true,formError:''});
    try {
      if (this.data.formMode==='create') {
        const result=await this._write('createScene',{name:this.data.name.trim(),icon:this.data.icon || null,
          origin:'manual'});
        const createdId=result.scene ? result.scene._id : result.affectedIds && result.affectedIds[0];
        if (createdId) this.emitChange('',createdId);
      } else {
        await this._write('updateScene',{sceneId:this.data.editingId,name:this.data.name.trim(),
          icon:this.data.icon || null});
        this.emitChange(this.data.editingId,this.data.editingId);
      }
      this.setData({...blankForm(),saving:false});
      await this.loadScenes();
    } catch (err) {
      this.setData({saving:false,formError:err.message || '没有保存成功'});
    }
  },
  openActions(e) {
    const id=e.currentTarget.dataset.id || this.data.selected && this.data.selected._id;
    const selected=this.data.scenes.find(scene=>scene._id===id);
    if (!selected) return;
    const index=this.data.scenes.indexOf(selected);
    this.setData({selected,selectedIndex:index,sheet:'actions',formError:'',icon:selected.icon || '',name:selected.name});
  },
  closeSheet() { this.setData({sheet:'',preview:null,previewLoading:false,mergeTargetId:'',formError:''}); this._previewToken++; },
  editSelected() {
    this.setData({sheet:'',formVisible:true,formMode:'rename',editingId:this.data.selected._id,
      name:this.data.selected.name,icon:this.data.selected.icon || '',formError:''});
  },
  async moveSelected(e) {
    if (this.data.saving) return;
    const delta=Number(e.currentTarget.dataset.delta);
    const ids=movedIds(this.data.scenes,this.data.selected._id,delta);
    if (!ids) return;
    this.setData({saving:true,formError:''});
    try {
      await this._write('reorderScenes',{orderedIds:ids,sceneRevision:this.data.sceneRevision});
      this.setData({saving:false});
      await this.loadScenes();
      this.setData({sheet:'actions'});
    } catch (err) {
      this.setData({saving:false});
      if (err.code==='CONFLICT') {
        await this.loadScenes();
        this.closeSheet();
        wx.showToast({title:'场景刚有变化，请重新调整',icon:'none'});
      } else this.setData({formError:err.message || '没有调整成功'});
    }
  },
  openMerge() {
    const targets=otherScenes(this.data.scenes,this.data.selected._id);
    this._previewToken++;
    this.setData({sheet:'merge',mergeTargets:targets,mergeTargetId:'',preview:null,previewLoading:false,formError:''});
  },
  async chooseMergeTarget(e) {
    const id=e.currentTarget.dataset.id;
    this.setData({mergeTargetId:id,preview:null,previewLoading:true,formError:''});
    return this.loadPreview(id);
  },
  async loadPreview(targetId) {
    const token=++this._previewToken;
    try {
      const preview=await api.task('getSceneMergePreview',{sourceId:this.data.selected._id,targetId});
      if (token!==this._previewToken || this.data.sheet!=='merge') return false;
      this.setData({preview:{...preview,impactLines:impactLines(preview.affectedCounts)},
        previewCopy:mergeCopy(this.data.selected,this.data.mergeTargets.find(scene=>scene._id===targetId)),
        previewLoading:false});
      return true;
    } catch (err) {
      if (token!==this._previewToken || this.data.sheet!=='merge') return false;
      this.setData({previewLoading:false,preview:null,formError:err.message || '没能读取影响范围'});
      return false;
    }
  },
  async confirmMerge() {
    if (this.data.saving || this.data.previewLoading || !this.data.preview) return;
    const preview=this.data.preview, sourceId=this.data.selected._id, targetId=this.data.mergeTargetId;
    this.setData({saving:true,formError:''});
    try {
      await this._write('mergeScene',{sourceId,targetId,sceneRevision:preview.sceneRevision,
        previewKey:preview.previewKey});
      this.setData({saving:false});
      this.emitChange(sourceId,targetId);
      this.closeSheet();
      await this.loadScenes();
      wx.showToast({title:'已合并',icon:'none'});
    } catch (err) {
      this.setData({saving:false});
      if (err.code==='CONFLICT') {
        this.setData({preview:null});
        await this.loadScenes();
        this.setData({formError:'事项刚有变化，已重新读取，请再次确认合并'});
        if (this.data.mergeTargets.some(scene=>scene._id===targetId)) await this.loadPreview(targetId);
        else this.setData({mergeTargetId:''});
      } else if (['NOT_FOUND','INVALID_MERGE_TARGET'].includes(err.code)) {
        this.setData({preview:null});
        await this.loadScenes();
        this.closeSheet();
        wx.showToast({title:'场景刚有变化，请重新选择',icon:'none'});
      } else this.setData({formError:'合并结果暂未确认，请再点一次确认重试原请求'});
    }
  },
  openDelete() {
    const targets=[{_id:NONE,name:'未归类'}].concat(otherScenes(this.data.scenes,this.data.selected._id));
    this.setData({sheet:'delete',deleteTargets:targets,deleteTargetId:NONE,formError:'',
      deleteCopy:`删除「${this.data.selected.name}」后，场景不会保留。当前事项会移到「未归类」，过去的记录保留原场景语境。`});
  },
  chooseDeleteTarget(e) {
    const id=e.currentTarget.dataset.id;
    const target=this.data.deleteTargets.find(scene=>scene._id===id);
    this.setData({deleteTargetId:id,deleteCopy:`删除「${this.data.selected.name}」后，当前事项会移到「${target.name}」，过去的记录保留原场景语境。`});
  },
  async confirmDelete() {
    if (this.data.saving) return;
    const sourceId=this.data.selected._id;
    const target=this.data.deleteTargetId===NONE?null:this.data.deleteTargetId;
    this.setData({saving:true,formError:''});
    try {
      await this._write('deleteScene',{sceneId:sourceId,targetSceneId:target,
        sceneRevision:this.data.sceneRevision});
      this.setData({saving:false});
      this.emitChange(sourceId,target || '');
      this.closeSheet();
      await this.loadScenes();
      wx.showToast({title:'场景已删除，事项已保留',icon:'none'});
    } catch (err) {
      this.setData({saving:false});
      if (err.code==='CONFLICT' || err.code==='NOT_FOUND') {
        await this.loadScenes();
        this.closeSheet();
        wx.showToast({title:'场景刚有变化，请重新选择',icon:'none'});
      } else this.setData({formError:'删除结果暂未确认，请再点一次确认重试原请求'});
    }
  }
});
