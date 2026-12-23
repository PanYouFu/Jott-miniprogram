'use strict';
const api = require('../../utils/interaction-api');
const drafts = require('../../utils/capture-draft');
const MAX_INPUT = 1000;

Component({
  options: {styleIsolation:'apply-shared'},
  data: {
    visible:false, phase:'input', input:'', source:'text', inputCount:0, inputError:'',
    drafts:[], options:[], editingId:'', originalDrafts:[], showOriginal:false,
    warnings:[], notice:'', error:'', saving:false, savingText:'', focus:false,
    inputLength:0, limit:MAX_INPUT
  },
  methods: {
    noop() {},
    start(settings = {}) {
      this._parseToken = (this._parseToken || 0) + 1;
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
        drafts:[], options:[], editingId:'', originalDrafts:[], showOriginal:false,
        warnings:[], notice:'', error:'', saving:false, savingText:'', focus:true, inputLength:0
      });
    },
    close() {
      if (this.data.saving) return;
      // 正在编辑某一条时，右上角回退先收起编辑，回到「帮你理好了」的结果列表。
      if (this.data.phase==='confirm' && this.data.editingId) {
        this.setData({editingId:'', error:''});
        return;
      }
      this._parseToken++;
      if (this._unresolved) this._resume = true;
      this.setData({visible:false, focus:false, phase:this._unresolved ? this.data.phase : 'input'});
      if (wx.hideKeyboard) wx.hideKeyboard();
      this.triggerEvent('close');
    },
    setList(list, extra = {}) {
      this._drafts = list;
      this.setData({...extra,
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
      if (wx.hideKeyboard) wx.hideKeyboard();
      try {
        const result = await api.invoke('parseUserInput', {action:'parse', text:raw,
          source, ...(this._sceneId?{sceneId:this._sceneId}:{})});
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
      if (this.data.saving) return;
      this._parseToken++;
      this.setData({phase:'input', focus:true, error:'', inputError:''});
    },
    onAdd() {
      const item = drafts.newDraft({routine:this._daily, scene:this._sceneId?{id:this._sceneId}:null});
      this.setList(this._drafts.concat(item), {editingId:item.clientItemId, error:'', notice:''});
    },
    onRemove(e) {
      const id = e.currentTarget.dataset.id;
      const list = this._drafts.filter(item=>item.clientItemId!==id);
      this.setList(list, {editingId:this.data.editingId===id?'':this.data.editingId, error:'', notice:''});
    },
    onSelect(e) {
      const id = e.currentTarget.dataset.id;
      this.setData({editingId:this.data.editingId===id?'':id, error:''});
    },
    onChange(e) {
      this.setList(drafts.patchDrafts(this._drafts, this.data.editingId, e.detail || {}), {error:'', notice:''});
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
        this.setData({saving:false, savingText:'', visible:false, phase:'input'});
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
              error:'场景有变化，已改为未归类，请重新选择后再保存'});
            return;
          } catch {}
        }
        this._unresolved = !err.code || err.code==='INTERNAL' || Boolean(err.retryable);
        this.setData({saving:false, savingText:'', error:this._unresolved?'保存结果暂未确认，请重试':'没有记下：'+err.message});
      }
    },
    onSave() { return this.save(); },
    onRetryParse() { return this.runParse(); }
  }
});
