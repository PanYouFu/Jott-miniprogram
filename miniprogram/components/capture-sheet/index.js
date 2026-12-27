'use strict';
const api = require('../../utils/interaction-api');
const drafts = require('../../utils/capture-draft');
const checklistDrafts = require('../../utils/checklist-draft');
const {createVoiceSession,ensureRecordPermission,formatDuration,showVoiceError} = require('../../utils/voice');
const MAX_INPUT = 1000;
const CHECKLIST_SAVED_HOLD_MS = 1500;
const PARSE_STAGES = [
  {at:0, title:'内容已发送', hint:'正在把原话交给智能整理服务'},
  {at:400, title:'正在理解内容', hint:'正在拆出每件事和明确时间'},
  {at:900, title:'正在整理', hint:'整理条目并保留原文信息'},
  {at:1500, title:'正在核对', hint:'检查有没有补造时间或遗漏'},
  {at:2200, title:'最后整理中', hint:'内容较多时请再稍等片刻'}
];

function copyFor(context) {
  if (context === 'checklistCreate') {
    return {headTitle:'说一句，生成清单', inputTitle:'说一句，要反复核对的事', placeholder:'比如：周末露营要带帐篷、充电宝和驱蚊液', submit:'生成清单', voiceHint:'松手后自动识别并整理成清单', panel:'checklistCreate'};
  }
  if (context === 'checklistSupplement') {
    return {headTitle:'补充清单', inputTitle:'补充要带或要准备的东西', placeholder:'比如：再带折叠椅和手电筒', submit:'整理补充', voiceHint:'松手后自动识别并整理成补充条目', panel:'checklistSupplement'};
  }
  return {headTitle:'记一下', inputTitle:'写下或粘贴你想记住的事', placeholder:'明天下午3点交电费，周末露营带帐篷和充电宝', submit:'整理', voiceHint:'松手后自动识别并整理成待办', panel:'now'};
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function decorateChecklist(draft) {
  return {...draft,items:(draft.items || []).map(item=>({...item,selected:item.selected !== false}))};
}

Component({
  options: {styleIsolation:'apply-shared'},
  data: {
    visible:false, context:'now', copy:copyFor('now'), phase:'input', input:'', source:'text', inputCount:0, inputError:'',
    drafts:[], editingId:'', showOriginal:false, editingDraft:null,
    checklistSuggestion:null, suggestionVisible:false, checklistDraft:{name:'',items:[]}, savedChecklist:null, supplementLabel:'加入本次核对 (0)', editingChecklistId:'', confirmKind:'items', convertedFromNow:false,
    voiceVisible:false, voiceState:'idle', voiceDurationText:'00:00',
    processingTitle:PARSE_STAGES[0].title, processingHint:PARSE_STAGES[0].hint, processingStep:0, processingSteps:[0,1,2,3,4],
    warnings:[], notice:'', error:'', saving:false, savingText:'', focus:false, unresolved:false
  },
  lifetimes: {
    detached() {
      this._voiceTouchHeld=false;
      this._stopParseProgress();
      this._clearChecklistSaved();this._savedChecklistResult=null;
      if (this._voiceSession) this._voiceSession.destroy();
    }
  },
  methods: {
    noop() {},
    start(settings = {}) {
      this._clearChecklistSaved();this._savedChecklistResult=null;
      this._parseToken = (this._parseToken || 0) + 1;
      this._stopParseProgress();
      this._voiceTouchHeld = false;
      this._context = settings.context || 'now';
      this._checklistId = settings.checklistId || '';
      this._runId = settings.runId || '';
      this._revision = Number.isSafeInteger(settings.revision) ? settings.revision : null;
      this._forceDaily = this._context === 'now' && Boolean(settings.daily);
      if (this._resume) {
        this._resume = false;
        this.setData({visible:true});
        return;
      }
      this._pending = null; this._pendingSignature = ''; this._unresolved = false;
      this._ordinaryDrafts = []; this._original = []; this._checklistDraft = {name:'',items:[]}; this._checklistOriginal = [];
      this._convertedFromOrdinary = false;
      const copy = copyFor(this._context);
      this.setData({
        visible:true, context:this._context, copy, phase:'input', input:'', source:'text', inputCount:0, inputError:'',
        drafts:[], editingId:'', editingDraft:null, showOriginal:false,
        checklistSuggestion:null, suggestionVisible:false, checklistDraft:{name:'',items:[]}, savedChecklist:null, editingChecklistId:'', confirmKind:this._context==='now'?'items':(this._context==='checklistCreate'?'checklist':'supplement'), convertedFromNow:false,
        voiceVisible:false, voiceState:'idle', voiceDurationText:'00:00',
        processingTitle:PARSE_STAGES[0].title, processingHint:PARSE_STAGES[0].hint, processingStep:0,
        warnings:[], notice:'', error:'', saving:false, savingText:'', focus:true, unresolved:false
      });
    },
    _draftLocked() {
      if (!this._unresolved) return false;
      this.setData({error:'保存结果暂未确认，请先重试确认，暂时不要修改草稿'});
      return true;
    },
    close() {
      if (this.data.saving || this.data.phase==='checklistSaved') return;
      if (this.data.phase==='confirm' && this.data.editingChecklistId) {
        const editing=this._checklistDraft.items.find(item=>item.clientItemId===this.data.editingChecklistId);
        if(editing && !String(editing.content||'').trim()){
          this._setChecklistDraft({...this._checklistDraft,items:this._checklistDraft.items.filter(item=>item.clientItemId!==editing.clientItemId)},{editingChecklistId:'',error:''});
        } else this.setData({editingChecklistId:'',error:''});
        if(wx.hideKeyboard) wx.hideKeyboard();
        return;
      }
      if (this.data.phase==='confirm' && this.data.editingId) {
        this.setData({editingId:'',editingDraft:null,error:''}); return;
      }
      if (this._voiceSession && this._voiceSession.isGestureActive()) this._voiceSession.cancel('hide');
      this._voiceTouchHeld=false;
      this.setData({voiceVisible:false,voiceState:'idle',voiceDurationText:'00:00'});
      this._parseToken++; this._stopParseProgress();
      if (this._unresolved) this._resume = true;
      this.setData({visible:false,focus:false,phase:this._unresolved?this.data.phase:'input'});
      if (wx.hideKeyboard) wx.hideKeyboard();
      this.triggerEvent('close');
    },
    setList(list, extra = {}) {
      this._ordinaryDrafts = list;
      const editingId = Object.prototype.hasOwnProperty.call(extra,'editingId') ? extra.editingId : this.data.editingId;
      const suggestion = Object.prototype.hasOwnProperty.call(extra,'checklistSuggestion') ? extra.checklistSuggestion : this.data.checklistSuggestion;
      const nextConfirmKind = Object.prototype.hasOwnProperty.call(extra,'confirmKind') ? extra.confirmKind : this.data.confirmKind;
      const nextConverted = Object.prototype.hasOwnProperty.call(extra,'convertedFromNow') ? extra.convertedFromNow : this.data.convertedFromNow;
      const suggestionVisible = nextConfirmKind==='items' && !nextConverted && checklistDrafts.canShowSuggestion(list, suggestion);
      const next = {...extra, editingId, editingDraft:editingId?list.find(item=>item.clientItemId===editingId)||null:null,
        drafts:drafts.decorateDrafts(list, Date.now()), checklistSuggestion:suggestion || null, suggestionVisible};
      this.setData(next);
      return list;
    },
    _setChecklistDraft(draft, extra = {}) {
      this._checklistDraft = decorateChecklist(draft);
      const selectedCount=this._checklistDraft.items.filter(item=>item.selected!==false).length;
      this.setData({...extra, checklistDraft:clone(this._checklistDraft),supplementLabel:'加入本次核对 ('+selectedCount+')'});
      return this._checklistDraft;
    },
    onInput(e) {
      const value = e.detail.value;
      const length = drafts.textLength(value);
      this.setData({input:value, source:'text', inputCount:length, inputError:length>MAX_INPUT?'超过 1000 字了，请精简后再整理':''});
    },
    _startParseProgress(token) {
      this._stopParseProgress(); this._progressToken=token;
      this.setData({processingTitle:PARSE_STAGES[0].title,processingHint:PARSE_STAGES[0].hint,processingStep:0});
      this._progressTimers=PARSE_STAGES.slice(1).map((stage,index)=>setTimeout(()=>{
        if(token!==this._parseToken || this._progressToken!==token || this.data.phase!=='processing' || !this.data.visible) return;
        this.setData({processingTitle:stage.title,processingHint:stage.hint,processingStep:index+1});
      },stage.at));
    },
    _stopParseProgress(token) {
      if (token!==undefined && this._progressToken!==token) return;
      (this._progressTimers || []).forEach(timer=>clearTimeout(timer));
      this._progressTimers=[]; this._progressToken=null;
    },
    onPaste() {
      if (this.data.phase!=='input' || this.data.inputError) return;
      wx.getClipboardData({success:res=>this.onInput({detail:{value:String(res.data||'')}}),fail:()=>wx.showToast({title:'没有读到剪贴板内容',icon:'none'})});
    },
    receiveVoice(text) {
      if (!this.data.visible) return Promise.resolve();
      this.setData({source:'voice'});
      return this.parseVoice(String(text || ''));
    },
    async parseVoice(text) {
      this.setData({input:text,inputCount:drafts.textLength(text),inputError:''});
      if (!text.trim()) { this.setData({phase:'input',error:'没听清，可以打字记下'}); return; }
      return this.runParse();
    },
    async runParse() {
      const source=this.data.source==='voice'?'voice':'text';
      if (this.data.saving) return;
      const raw=this.data.input.trim(); const length=drafts.textLength(raw);
      if (!length || length>MAX_INPUT) { this.setData({inputError:!length?'写点内容再整理':'超过 1000 字了，请精简后再整理'}); return; }
      const token=++this._parseToken; const context=this._context;
      const mode=context==='checklistCreate'?'checklistCreate':context==='checklistSupplement'?'checklistSupplement':'now';
      this.setData({phase:'processing',error:'',focus:false}); this._startParseProgress(token);
      if (wx.hideKeyboard) wx.hideKeyboard();
      try {
        const result=await api.invoke('parseUserInput',{action:'parse',text:raw,source,mode});
        this._stopParseProgress(token);
        if(token!==this._parseToken || !this.data.visible) return;
        const warnings=drafts.warningText(result.warnings || []);
        const notice=result.truncated?'内容较多，只整理了前 15 项，可以再补一条':'';
        if (mode==='now') {
          const list=drafts.fromParsed(result.items || [], {daily:this._forceDaily});
          if(!list.length) throw Object.assign(new Error('暂时没整理出来'),{code:'AI_RESPONSE_INVALID'});
          this._original=clone(list); this._convertedFromOrdinary=false;
          this.setList(list,{phase:'confirm',confirmKind:'items',editingId:'',editingChecklistId:'',
            showOriginal:false,error:'',source,warnings,notice,checklistSuggestion:result.checklistSuggestion||null,convertedFromNow:false});
        } else {
          const parsed=checklistDrafts.fromParsedChecklist(result.checklist || result);
          if(!parsed.items.length) throw Object.assign(new Error('暂时没整理出来'),{code:'AI_RESPONSE_INVALID'});
          parsed.items=parsed.items.map(item=>({...item,selected:true}));
          this._checklistOriginal=clone(parsed.items);
          this._setChecklistDraft(parsed,{phase:'confirm',confirmKind:mode==='checklistSupplement'?'supplement':'checklist',editingChecklistId:'',
            showOriginal:false,error:'',source,warnings,notice,convertedFromNow:false});
        }
      } catch(error) {
        this._stopParseProgress(token);
        if(token!==this._parseToken || !this.data.visible) return;
        this.setData({phase:'failed',error:error.message || '暂时没整理出来'});
      }
    },
    onRewrite() {
      if(this._draftLocked() || this.data.saving) return;
      this._parseToken++; this._stopParseProgress();
      this.setData({phase:'input',focus:true,error:'',inputError:''});
    },
    onOriginal() {
      if (this._context!=='now' || this.data.saving) return;
      const raw=this.data.input.trim();
      const item=drafts.newDraft({content:raw,routine:this._forceDaily});
      const check=drafts.validateDrafts([item]);
      if(!check.ok) { this._original=[]; this.setList([item],{phase:'confirm',confirmKind:'items',editingId:item.clientItemId,error:check.error,warnings:[],notice:'',checklistSuggestion:null}); return; }
      return this.save([item],[]);
    },
    onAdd() {
      if(this._draftLocked() || this.data.confirmKind!=='items') return;
      const item=drafts.newDraft({routine:this._forceDaily});
      this.setList(this._ordinaryDrafts.concat(item),{editingId:item.clientItemId,error:'',notice:''});
    },
    onRemove(e) {
      if(this._draftLocked()) return;
      const id=e.currentTarget.dataset.id;
      this.setList(this._ordinaryDrafts.filter(item=>item.clientItemId!==id),{editingId:this.data.editingId===id?'':this.data.editingId,error:'',notice:''});
    },
    onSelect(e) {
      if(this._draftLocked() || this.data.confirmKind!=='items') return;
      const id=e.currentTarget.dataset.id;
      const editingId=this.data.editingId===id?'':id;
      this.setData({editingId,editingDraft:editingId?this._ordinaryDrafts.find(item=>item.clientItemId===editingId)||null:null,error:''});
    },
    onChange(e) {
      if(this._draftLocked()) return;
      this.setList(drafts.patchDrafts(this._ordinaryDrafts,this.data.editingId,e.detail||{}),{error:'',notice:''});
    },
    finishEditing() {
      if(this.data.saving) return;
      this.setData({editingId:'',editingDraft:null,error:''});
      if(wx.hideKeyboard) wx.hideKeyboard();
    },
    toggleOriginal() { this.setData({showOriginal:!this.data.showOriginal}); },
    onConvertToList() {
      if(this._draftLocked() || this.data.saving || this.data.confirmKind!=='items') return;
      if(!checklistDrafts.canShowSuggestion(this._ordinaryDrafts,this.data.checklistSuggestion)) {
        this.setData({suggestionVisible:false}); return;
      }
      const converted=checklistDrafts.fromOrdinaryDrafts(this._ordinaryDrafts,this.data.checklistSuggestion);
      this._convertedFromOrdinary=true;
      this._checklistOriginal=clone(converted.items);
      this._setChecklistDraft(converted,{confirmKind:'checklist',editingChecklistId:'',convertedFromNow:true,error:'',notice:''});
      if(wx.hideKeyboard) wx.hideKeyboard();
    },
    onBackToItems() {
      if(this._draftLocked() || this.data.saving || !this._convertedFromOrdinary) return;
      this._convertedFromOrdinary=false;
      this.setList(this._ordinaryDrafts,{confirmKind:'items',editingId:'',editingChecklistId:'',convertedFromNow:false,error:'',notice:''});
    },
    onChecklistName(e) {
      if(this._draftLocked()) return;
      this._checklistDraft={...this._checklistDraft,name:String(e.detail.value||'')};
      this.setData({checklistDraft:clone(this._checklistDraft),error:''});
    },
    onSelectChecklistItem(e) {
      if(this._draftLocked()) return;
      const id=e.currentTarget.dataset.id;
      if(id===this.data.editingChecklistId) return;
      if(!this._settleChecklistEdit()) return;
      this.setData({editingChecklistId:id,error:''});
    },
    onChecklistItemInput(e) {
      if(this._draftLocked()) return;
      const id=e.currentTarget.dataset.id;
      const content=String(e.detail.value||'');
      const next={...this._checklistDraft,items:this._checklistDraft.items.map(item=>item.clientItemId===id?{...item,content}:item)};
      this._setChecklistDraft(next,{error:''});
    },
    _settleChecklistEdit() {
      if(!this.data.editingChecklistId) return true;
      const item=this._checklistDraft.items.find(row=>row.clientItemId===this.data.editingChecklistId);
      if(!item) return true;
      const content=String(item.content||'').trim();
      if(!content){
        this._setChecklistDraft({...this._checklistDraft,items:this._checklistDraft.items.filter(row=>row.clientItemId!==item.clientItemId)},{editingChecklistId:'',error:''});
        return true;
      }
      if(Array.from(content).length>checklistDrafts.ITEM_LIMIT){ this.setData({error:'每条内容需在 '+checklistDrafts.ITEM_LIMIT+' 字以内'}); return false; }
      return true;
    },
    onDoneChecklistEdit() {
      if(this.data.saving || !this._settleChecklistEdit()) return;
      this.setData({editingChecklistId:'',error:''});
      if(wx.hideKeyboard) wx.hideKeyboard();
    },
    onAddChecklistItem() {
      if(this._draftLocked()) return;
      if(!this._settleChecklistEdit()) return;
      if(this._checklistDraft.items.length>=checklistDrafts.MAX_ITEMS) { this.setData({error:'一份清单最多保存 100 项'}); return; }
      const id='ci_'+Math.floor(Math.random()*0xffffffff).toString(16);
      const item={clientItemId:id,content:'',selected:true};
      this._setChecklistDraft({...this._checklistDraft,items:this._checklistDraft.items.concat([item])},{editingChecklistId:id,error:''});
    },
    onRemoveChecklistItem(e) {
      if(this._draftLocked()) return;
      const id=e.currentTarget.dataset.id;
      this._setChecklistDraft({...this._checklistDraft,items:this._checklistDraft.items.filter(item=>item.clientItemId!==id)},{editingChecklistId:this.data.editingChecklistId===id?'':this.data.editingChecklistId,error:''});
    },
    onToggleCandidate(e) {
      if(this._draftLocked() || this.data.confirmKind!=='supplement') return;
      if(!this._settleChecklistEdit()) return;
      const id=e.currentTarget.dataset.id;
      this._setChecklistDraft({...this._checklistDraft,items:this._checklistDraft.items.map(item=>item.clientItemId===id?{...item,selected:item.selected===false}:item)},{error:''});
    },
    async save(draftsOverride,originalOverride) {
      if(this.data.saving) return;
      const list=draftsOverride || this._ordinaryDrafts;
      const checked=drafts.validateDrafts(list);
      if(!checked.ok) { this.setData({error:checked.error,editingId:checked.invalidId||this.data.editingId}); return; }
      const signature=JSON.stringify({source:this.data.source,items:checked.items});
      if(this._pending && this._pendingSignature!==signature) { this._unresolved=true; this.setData({unresolved:true,error:'上一批保存结果还没确认，请先重试确认，暂时不要修改内容'}); return; }
      if(!this._pending || this._pendingSignature!==signature) {
        this._pendingSignature=signature;
        this._pending={action:'commitReview',requestId:drafts.newRequestId(),source:this.data.source,items:checked.items};
      }
      this.setData({saving:true,savingText:'正在记下…',error:''});
      try {
        const result=await api.invoke('taskCrud',this._pending);
        const original=originalOverride!==undefined?originalOverride:this._original;
        const review=drafts.reviewFor(original,list,this.data.source,{target:'items',suggestion:this.data.suggestionVisible?'shown_ignored':'not_shown'});
        if(review) api.invoke('taskCrud',{action:'recordAiReview',review}).catch(()=>{});
        this._unresolved=false; this._resume=false; this._pending=null; this._pendingSignature='';
        this.setData({saving:false,savingText:'',visible:false,phase:'input',unresolved:false});
        this.triggerEvent('saved',{...(result||{}),target:'items'});
      } catch(err) {
        this._handleSaveError(err,'没有记下：'+err.message);
      }
    },
    async saveChecklist() {
      if(this.data.saving) return;
      if(this.data.editingChecklistId && !this._settleChecklistEdit()) return;
      if(this.data.editingChecklistId) this.setData({editingChecklistId:'',error:''});
      const all=this._checklistDraft;
      const selected=this.data.confirmKind==='supplement'?all.items.filter(item=>item.selected!==false):all.items;
      const checked=checklistDrafts.validateChecklistDraft({...all,items:selected},{requireName:this.data.confirmKind!=='supplement'});
      if(!checked.ok) { this.setData({error:checked.error,editingChecklistId:checked.invalidId||this.data.editingChecklistId}); return; }
      const direct=this.data.confirmKind==='checklist';
      const signature=JSON.stringify(direct?{name:checked.payload.name,items:checked.payload.items}:{runId:this._runId,items:checked.payload.items});
      if(this._pending && this._pendingSignature!==signature) { this._unresolved=true; this.setData({unresolved:true,error:'上一批保存结果还没确认，请先重试确认，暂时不要修改内容'}); return; }
      if(!this._pending || this._pendingSignature!==signature) {
        this._pendingSignature=signature;
        this._pending=direct
          ? {action:'createChecklist',requestId:drafts.newRequestId(),name:checked.payload.name,items:checked.payload.items,source:'ai'}
          : {action:'supplementChecklistRun',requestId:drafts.newRequestId(),checklistId:this._checklistId,runId:this._runId,items:checked.payload.items,revision:this._revision};
      }
      this.setData({saving:true,savingText:direct?'正在保存清单…':'正在加入…',error:''});
      try {
        const result=await api.invoke('taskCrud',this._pending);
        const review=drafts.reviewFor(this._checklistOriginal,selected,this.data.source,{target:'checklist',suggestion:this._convertedFromOrdinary?'shown_accepted':(this.data.confirmKind==='supplement'?'not_shown':'not_shown')});
        if(review) api.invoke('taskCrud',{action:'recordAiReview',review}).catch(()=>{});
        this._unresolved=false; this._resume=false; this._pending=null; this._pendingSignature='';
        if(direct){
          const checklist=result&&result.checklist||{};
          const items=(checklist.items||checked.payload.items||[]).map(item=>item.content);
          this._savedChecklistResult={...(result||{})};
          this._clearChecklistSaved();
          this.setData({saving:false,savingText:'',unresolved:false,error:'',phase:'checklistSaved',savedChecklist:{_id:checklist._id||'',name:checklist.name||checked.payload.name,itemCount:items.length,summary:items.join('、')}});
          this._savedHoldTimer=setTimeout(()=>this._finishChecklistSaved(),CHECKLIST_SAVED_HOLD_MS);
          return;
        }
        this.setData({saving:false,savingText:'',visible:false,phase:'input',unresolved:false});
        this.triggerEvent('saved',{...(result||{}),target:'checklistSupplement'});
      } catch(err) { this._handleSaveError(err,this.data.confirmKind==='supplement'?'没有加入成功，请重试':'没有保存成功，请重试'); }
    },
    _clearChecklistSaved() {
      if(this._savedHoldTimer){clearTimeout(this._savedHoldTimer);this._savedHoldTimer=null;}
    },
    _finishChecklistSaved() {
      this._clearChecklistSaved();
      if(this.data.phase!=='checklistSaved') return;
      const result=this._savedChecklistResult||{};this._savedChecklistResult=null;
      this.setData({visible:false,phase:'input',savedChecklist:null,focus:false,unresolved:false,error:''});
      this.triggerEvent('saved',{...result,target:'checklist'});
    },
    _handleSaveError(err,prefix) {
      if(['CONFLICT','INVALID_STATE','NOT_FOUND','REQUEST_EXPIRED'].includes(err.code)) {
        this._pending=null; this._pendingSignature=''; this._unresolved=false;
        this.setData({saving:false,savingText:'',unresolved:false,error:err.message||'当前状态已变化，请关闭后重试'});
        this.triggerEvent('stale',{code:err.code});
        return;
      }
      this._unresolved=!err.code || err.code==='INTERNAL' || Boolean(err.retryable);
      if(!this._unresolved) { this._pending=null; this._pendingSignature=''; }
      this.setData({saving:false,savingText:'',unresolved:this._unresolved,error:this._unresolved?'保存结果暂未确认，请直接重试，暂时不要修改草稿':prefix});
    },
    _ensureVoiceSession() {
      if(this._voiceSession) return this._voiceSession;
      this._voiceSession=createVoiceSession({onState:state=>this._handleVoiceState(state),onFinal:result=>this._handleVoiceFinal(result),onError:error=>this._handleVoiceError(error),onCancel:()=>this._closeVoiceLayer()});
      if(this._voiceSession.preload) this._voiceSession.preload();
      return this._voiceSession;
    },
    _handleVoiceState(state) {
      const visible=['requesting','listening','cancelArmed','processing'].includes(state.state);
      this.setData({voiceVisible:visible,voiceState:state.state,voiceDurationText:formatDuration(state.durationMs)});
    },
    _handleVoiceFinal(result) {
      if(!this.data.visible) return;
      this._closeVoiceLayer();
      if(this._voiceSession) this._voiceSession.release();
      return this.receiveVoice(result.text);
    },
    _handleVoiceError(error) {
      if(this._voiceSession) this._voiceSession.reset();
      this._closeVoiceLayer(); showVoiceError(error);
    },
    _closeVoiceLayer() { this.setData({voiceVisible:false,voiceState:'idle',voiceDurationText:'00:00'}); if(this._voiceSession) this._voiceSession.reset(); },
    async _requestVoiceStart() {
      if(this._voiceStarting || !this._voiceSession) return;
      if(this._voiceSession.getState()!=='idle') return;
      this._voiceStarting=true;
      try {
        const allowed=await ensureRecordPermission();
        if(!allowed || !this.data.visible || !this._voiceTouchHeld) return;
        this._voiceSession.start();
      } finally { this._voiceStarting=false; }
    },
    onVoiceStart(e) {
      if(this.data.saving || this.data.phase!=='input') return;
      this._voiceTouchHeld=true; const session=this._ensureVoiceSession();
      const info=wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync();
      session.touchStart(e,{cancelPx:96*info.windowWidth/750});
      return this._requestVoiceStart();
    },
    onVoiceMove(e) { if(this._voiceSession) this._voiceSession.touchMove(e); },
    onVoiceEnd() { this._voiceTouchHeld=false; if(this._voiceSession) this._voiceSession.touchEnd(); },
    onVoiceCancel() { this._voiceTouchHeld=false; if(this._voiceSession) this._voiceSession.touchCancel(); },
    onSave() { return this.data.confirmKind==='items'?this.save():this.saveChecklist(); },
    onRetryParse() { return this.runParse(); }
  }
});
