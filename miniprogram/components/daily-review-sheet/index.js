'use strict';
const {createDailyReviewClient, describeReview, friendlyError} = require('../../utils/daily-review');

Component({
  options: {styleIsolation:'apply-shared'},
  properties: {
    visible: Boolean
  },
  data: {
    loading:false, error:'', saving:false, savingText:'', review:null, info:null, time:'20:30'
  },
  lifetimes: {
    attached() {
      this._token = 0;
      this._client = createDailyReviewClient();
    }
  },
  observers: {
    'visible'(visible) {
      if (visible) this.load();
      else this._token = (this._token || 0) + 1;
    }
  },
  methods: {
    noop() {},
    load() {
      const token = ++this._token;
      this.setData({loading:true, error:''});
      return this._client.getSettings().then((payload) => {
        if (token !== this._token) return;
        this._apply(payload);
      }).catch((err) => {
        if (token !== this._token) return;
        this.setData({loading:false, error: friendlyError(err)});
      });
    },
    _apply(payload) {
      const info = describeReview(payload, Date.now());
      if (!info) { this.setData({loading:false, error:'暂时没能读取回看设置'}); return; }
      this.setData({loading:false, error:'', review:payload, info, time:info.time});
    },
    _refreshKeeping(message) {
      const token = this._token;
      this._client.getSettings().then((payload) => {
        if (token !== this._token) return;
        this._apply(payload);
        if (message) this.setData({error:message});
      }).catch(() => {});
    },
    retry() { return this.load(); },
    async onTimePicked(e) {
      const value = e.detail.value;
      if (this.data.info && this.data.info.needsCheck) return;
      if (this.data.saving || value === this.data.time) return;
      const token = this._token;
      this.setData({saving:true, savingText:'正在调整时间…', error:''});
      const result = await this._client.changeTime(value);
      if (token !== this._token) return;
      if (result.ok) {
        this._apply(result.payload);
        this.setData({saving:false, savingText:''});
        this.triggerEvent('changed', {payload:result.payload});
      } else {
        this.setData({saving:false, savingText:'', error:result.error});
        if (!result.retryable) this._refreshKeeping(result.error);
      }
    },
    async onReserve() {
      if (this.data.saving || !this.data.info || !this.data.info.canReserve) return;
      const token = this._token;
      const pending = this._client.reserve(this.data.time);
      this.setData({saving:true, savingText:'正在预约…', error:''});
      const result = await pending;
      if (token !== this._token) return;
      if (result.ok) {
        this._apply(result.payload);
        this.setData({saving:false, savingText:''});
        this.triggerEvent('changed', {payload:result.payload});
      } else {
        this.setData({saving:false, savingText:'', error:result.error});
        if (['ALREADY_RESERVED','CONFLICT','IN_FLIGHT','REQUEST_EXPIRED'].includes(result.code)) {
          this._refreshKeeping(result.error);
        }
      }
    },
    async _resolveUnknown(received) {
      if (this.data.saving || !this.data.info || !this.data.info.needsCheck) return;
      const token = this._token;
      const pending = this._client.resolveUnknown(received);
      this.setData({saving:true, savingText:'正在确认…', error:''});
      const result = await pending;
      if (token !== this._token) return;
      if (result.ok) {
        this._apply(result.payload);
        this.setData({saving:false, savingText:''});
        this.triggerEvent('changed', {payload:result.payload});
      } else {
        this.setData({saving:false, savingText:'', error:result.error});
        if (!result.retryable) this._refreshKeeping(result.error);
      }
    },
    onResolveReceived() { return this._resolveUnknown(true); },
    onResolveMissed() { return this._resolveUnknown(false); },
    close() {
      if (this.data.saving) return;
      this.triggerEvent('close');
    }
  }
});
