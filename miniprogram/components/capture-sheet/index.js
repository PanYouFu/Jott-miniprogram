'use strict';
const api = require('../../utils/interaction-api');
const drafts = require('../../utils/capture-draft');
const {createVoiceSession,ensureRecordPermission,formatDuration,showVoiceError} = require('../../utils/voice');
const MAX_INPUT = 1000;
const PARSE_STAGES = [
  {at:0, title:'内容已发送', hint:'正在把原话交给智能整理服务'},
  {at:400, title:'正在理解内容', hint:'正在拆出每件事和时间'},
  {at:900, title:'正在编排', hint:'整理事项、时间和每天重复'},
  {at:1500, title:'场景校验', hint:'核对场景、图标和归类'},
  {at:2200, title:'最后整理中', hint:'内容较多时请再稍等片刻'}
];

Component({
  options: {styleIsolation:'apply-shared'},
  data: {
    visible:false, phase:'input', input:'', source:'text', inputCount:0, inputError:'',
    drafts:[], options:[], editingId:'', originalDrafts:[], showOriginal:false,
    editingDraft:null, voiceVisible:false, voiceState:'idle', voiceDurationText:'00:00',
    processingTitle:PARSE_STAGES[0].title, processingHint:PARSE_STAGES[0].hint,
    processingStep:0, processingSteps:[0,1,2,3,4],
    warnings:[], notice:'', error:'', saving:false, savingText:'', focus:false, unresolved:false,
    inputLength:0, limit:MAX_INPUT
  },
  lifetimes: {
    detached() {
      this._voiceTouchHeld=false;
      this._stopParseProgress();
      if (this._voiceSession) this._voiceSession.destroy();
    }
  },
  methods: {
    noop() {},
    start(settings = {}) {
      this._parseToken = (this._parseToken || 0) + 1;
      this._stopParseProgress();
      this._voiceTouchHeld = false;
      this._daily = Boolean(settings.daily);
      this._sceneId = settings.sceneId || '';
      this._scenes = Array.isArray(settings.scenes) ? settings.scenes : [];
      if (this._resume) {
        this._resume = false;
        this.setData({visible:true});
        return;
      }
      this._pending = null;
      this._pendingSignature = '';
      this._unresolved = false;
      this._drafts = [];
      this._original = [];
      this.setData({
        visible:true, phase:'input', input:'', source:'text', inputCount:0, inputError:'',
        drafts:[], options:[], editingId:'', editingDraft:null, originalDrafts:[], showOriginal:false,
        voiceVisible:false, voiceState:'idle', voiceDurationText:'00:00',
        processingTitle:PARSE_STAGES[0].title, processingHint:PARSE_STAGES[0].hint, processingStep:0,
        warnings:[], notice:'', error:'', saving:false, savingText:'', focus:true, inputLength:0,
        unresolved:false
      });
    },
    _draftLocked() {
      if (!this._unresolved) return false;
      this.setData({error:'保存结果暂未确认，请先重试确认，暂时不要修改草稿'});
      return true;
    },
    close() {
      if (this.data.saving) return;
      // 正在编辑某一条时，右上角回退先收起编辑，回到「帮你理好了」的结果列表。
      if (this.data.phase==='confirm' && this.data.editingId) {
        this.setData({editingId:'', editingDraft:null, error:''});
        return;
      }
      if (this._voiceSession && this._voiceSession.isGestureActive()) this._voiceSession.cancel('hide');
      this._voiceTouchHeld=false;
      this.setData({voiceVisible:false,voiceState:'idle',voiceDurationText:'00:00'});
      this._parseToken++;
      this._stopParseProgress();
      if (this._unresolved) this._resume = true;
      this.setData({visible:false, focus:false, phase:this._unresolved ? this.data.phase : 'input'});
      if (wx.hideKeyboard) wx.hideKeyboard();
      this.triggerEvent('close');
    },
    setList(list, extra = {}) {
      this._drafts = list;
      const editingId = Object.prototype.hasOwnProperty.call(extra,'editingId')
        ? extra.editingId : this.data.editingId;
      this.setData({...extra,
        editingId,
        editingDraft: editingId ? list.find(item=>item.clientItemId===editingId) || null : null,
        drafts:drafts.decorateDrafts(list, this._scenes),
        options:drafts.sceneOptions(list, this._scenes)});
      return list;
    },
    onInput(e) {
      const value = e.detail.value;
      const length = drafts.textLength(value);
      this.setData({input:value, source:'text', inputCount:length,
        inputError:length>MAX_INPUT?'超过 1000 字了，请精简后再整理':''});
    },
    _startParseProgress(token) {
      this._stopParseProgress();
      this._progressToken=token;
      this.setData({processingTitle:PARSE_STAGES[0].title, processingHint:PARSE_STAGES[0].hint, processingStep:0});
      this._progressTimers=PARSE_STAGES.slice(1).map((stage,index)=>setTimeout(()=>{
        if(token!==this._parseToken || this._progressToken!==token || this.data.phase!=='processing' || !this.data.visible) return;
        this.setData({processingTitle:stage.title, processingHint:stage.hint, processingStep:index+1});
      },stage.at));
    },
    _stopParseProgress(token) {
      if (token!==undefined && this._progressToken!==token) return;
      (this._progressTimers || []).forEach(timer=>clearTimeout(timer));
      this._progressTimers=[];
      this._progressToken=null;
    },
    onPaste() {
      if (this.data.phase!=='input' || this.data.inputError) return;
      wx.getClipboardData({
        success: res => this.onInput({detail:{value:String(res.data || '')}}),
        fail: () => wx.showToast({title:'没有读到剪贴板内容',icon:'none'})
      });
    },
    receiveVoice(text) {
      if (!this.data.visible) return Promise.resolve();
      this.setData({source:'voice'});
      return this.parseVoice(String(text || ''));
    },
    async parseVoice(text) {
      this.setData({input:text, inputCount:drafts.textLength(text), inputError:''});
      if (!text.trim()) {
        this.setData({phase:'input', error:'没听清，可以打字记下'});
        return;
      }
      return this.runParse();
    },
    // bindtap 会传入点击事件，输入来源只从组件状态读取。
    async runParse() {
      const source = this.data.source === 'voice' ? 'voice' : 'text';
      if (this.data.saving) return;
      const raw = this.data.input.trim();
      const length = drafts.textLength(raw);
      if (!length || length > MAX_INPUT) {
        this.setData({inputError:!length?'写点内容再整理':'超过 1000 字了，请精简后再整理'});
        return;
      }
      const token = ++this._parseToken;
      this.setData({phase:'processing', error:'', focus:false});
      this._startParseProgress(token);
      if (wx.hideKeyboard) wx.hideKeyboard();
      try {
        const result = await api.invoke('parseUserInput', {action:'parse', text:raw,
          source, ...(this._sceneId?{sceneId:this._sceneId}:{})});
        this._stopParseProgress(token);
        if (token!==this._parseToken || !this.data.visible) return;
        const list = drafts.fromParsed(result.items || [], {daily:this._daily, sceneId:this._sceneId});
        if (!list.length) throw Object.assign(new Error('暂时没整理出来'),{code:'AI_RESPONSE_INVALID'});
        this._original = list.map(item => JSON.parse(JSON.stringify(item)));
        this.setList(list, {
          phase:'confirm', originalDrafts:list, editingId:'', showOriginal:false, error:'', source,
          warnings:drafts.warningText(result.warnings || []),
          notice:result.truncated?'内容较多，只整理了前 15 项，可以再补一条':'',
        });
      } catch (err) {
        this._stopParseProgress(token);
        if (token!==this._parseToken || !this.data.visible) return;
        this.setData({phase:'failed', error:err.message || '暂时没整理出来'});
      }
    },
    async onOriginal() {
      if (this.data.saving) return;
      const raw = this.data.input.trim();
      const item = drafts.newDraft({content:raw, routine:this._daily, scene:this._sceneId?{id:this._sceneId}:null});
      const check = drafts.validateDrafts([item]);
      if (!check.ok) {
        this._original = [];
        this.setList([item], {phase:'confirm', originalDrafts:[],
          editingId:item.clientItemId, error:check.error, warnings:[], notice:''});
        return;
      }
      await this.save([item], []);
    },
    onRewrite() {
      if (this._draftLocked()) return;
      if (this.data.saving) return;
      this._parseToken++;
      this._stopParseProgress();
      this.setData({phase:'input', focus:true, error:'', inputError:''});
    },
    onAdd() {
      if (this._draftLocked()) return;
      const item = drafts.newDraft({routine:this._daily, scene:this._sceneId?{id:this._sceneId}:null});
      this.setList(this._drafts.concat(item), {editingId:item.clientItemId, error:'', notice:''});
    },
    onRemove(e) {
      if (this._draftLocked()) return;
      const id = e.currentTarget.dataset.id;
      const list = this._drafts.filter(item=>item.clientItemId!==id);
      this.setList(list, {editingId:this.data.editingId===id?'':this.data.editingId, error:'', notice:''});
    },
    onSelect(e) {
      if (this._draftLocked()) return;
      const id = e.currentTarget.dataset.id;
      const editingId=this.data.editingId===id?'':id;
      this.setData({editingId, editingDraft:editingId ? this._drafts.find(item=>item.clientItemId===editingId) || null : null, error:''});
    },
    onChange(e) {
      if (this._draftLocked()) return;
      this.setList(drafts.patchDrafts(this._drafts, this.data.editingId, e.detail || {}), {error:'', notice:''});
    },
    finishEditing() {
      if (this.data.saving) return;
      this.setData({editingId:'', editingDraft:null, error:''});
      if (wx.hideKeyboard) wx.hideKeyboard();
    },
    toggleOriginal() { this.setData({showOriginal:!this.data.showOriginal}); },
    async save(draftsOverride, originalOverride) {
      if (this.data.saving) return;
      const list = draftsOverride || this._drafts;
      const checked = drafts.validateDrafts(list);
      if (!checked.ok) {
        this.setData({error:checked.error, editingId:checked.invalidId || this.data.editingId});
        return;
      }
      const items = checked.items;
      const signature = JSON.stringify({source:this.data.source,items});
      if (this._pending && this._pendingSignature!==signature) {
        this._unresolved = true;
        this.setData({unresolved:true, error:'上一批保存结果还没确认，请先重试确认，暂时不要修改内容'});
        return;
      }
      if (!this._pending || this._pendingSignature!==signature) {
        this._pendingSignature = signature;
        this._pending = {action:'commitReview', requestId:drafts.newRequestId(), source:this.data.source, items};
      }
      this.setData({saving:true, savingText:'正在记下…', error:''});
      try {
        const result = await api.invoke('taskCrud', this._pending);
        const original = originalOverride !== undefined ? originalOverride : this._original;
        const review = drafts.reviewFor(original, list, this.data.source, this._scenes.map(scene=>scene._id));
        if (review) api.invoke('taskCrud',{action:'recordAiReview',review}).catch(()=>{});
        this._unresolved = false;
        this._resume = false;
        this._pending = null;
        this._pendingSignature = '';
        this.setData({saving:false, savingText:'', visible:false, phase:'input', unresolved:false});
        this.triggerEvent('saved', result || {});
      } catch (err) {
        if (err.code==='NOT_FOUND') {
          try {
            const catalog=await api.task('getScenes');
            this._scenes=catalog.scenes;
            const valid=new Set(catalog.scenes.map(scene=>scene._id));
            let changed=false;
            const next=list.map(item=>{
              if (item.scene && item.scene.id && !valid.has(item.scene.id)) {
                changed=true;
                return {...item,scene:null};
              }
              return item;
            });
            this._pending=null;this._pendingSignature='';this._unresolved=false;
            this.setList(next,{saving:false,savingText:'',
              editingId:changed?next.find(item=>!item.scene).clientItemId:this.data.editingId,
              unresolved:false, error:'场景有变化，已改为未归类，请重新选择后再保存'});
            return;
          } catch {}
        }
        this._unresolved = !err.code || err.code==='INTERNAL' || Boolean(err.retryable);
        if (!this._unresolved) {
          this._pending=null;
          this._pendingSignature='';
        }
        this.setData({saving:false, savingText:'', unresolved:this._unresolved,
          error:this._unresolved?'保存结果暂未确认，请直接重试，暂时不要修改草稿':'没有记下：'+err.message});
      }
    },
    _ensureVoiceSession() {
      if (this._voiceSession) return this._voiceSession;
      this._voiceSession = createVoiceSession({
        onState: state => this._handleVoiceState(state),
        onFinal: result => this._handleVoiceFinal(result),
        onError: error => this._handleVoiceError(error),
        onCancel: () => this._closeVoiceLayer()
      });
      if (this._voiceSession.preload) this._voiceSession.preload();
      return this._voiceSession;
    },
    _handleVoiceState(state) {
      const visible = ['requesting','listening','cancelArmed','processing'].includes(state.state);
      this.setData({
        voiceVisible: visible,
        voiceState: state.state,
        voiceDurationText: formatDuration(state.durationMs)
      });
    },
    _handleVoiceFinal(result) {
      if (!this.data.visible) return;
      this._closeVoiceLayer();
      if (this._voiceSession) this._voiceSession.release();
      return this.receiveVoice(result.text);
    },
    _handleVoiceError(error) {
      if (this._voiceSession) this._voiceSession.reset();
      this._closeVoiceLayer();
      showVoiceError(error);
    },
    _closeVoiceLayer() {
      this.setData({voiceVisible:false, voiceState:'idle', voiceDurationText:'00:00'});
      if (this._voiceSession) this._voiceSession.reset();
    },
    async _requestVoiceStart() {
      if (this._voiceStarting || !this._voiceSession) return;
      if (this._voiceSession.getState() !== 'idle') return;
      this._voiceStarting = true;
      try {
        const allowed = await ensureRecordPermission();
        if (!allowed || !this.data.visible || !this._voiceTouchHeld) return;
        this._voiceSession.start();
      } finally {
        this._voiceStarting = false;
      }
    },
    onVoiceStart(e) {
      if (this.data.saving || this.data.phase !== 'input') return;
      this._voiceTouchHeld = true;
      const session = this._ensureVoiceSession();
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const cancelPx = 96 * info.windowWidth / 750;
      session.touchStart(e, {cancelPx});
      return this._requestVoiceStart();
    },
    onVoiceMove(e) {
      if (this._voiceSession) this._voiceSession.touchMove(e);
    },
    onVoiceEnd() {
      this._voiceTouchHeld = false;
      if (this._voiceSession) this._voiceSession.touchEnd();
    },
    onVoiceCancel() {
      this._voiceTouchHeld = false;
      if (this._voiceSession) this._voiceSession.touchCancel();
    },
    onSave() { return this.save(); },
    onRetryParse() { return this.runParse(); }
  }
});
