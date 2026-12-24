'use strict';
const assert = require('assert/strict');
const {nextReviewAt} = require('../miniprogram/utils/daily-review');

const realNow = Date.now;
(async () => {
  const fixedNight = Date.parse('2026-12-23T14:00:00Z'); // UTC+8 22:00
  Date.now = () => fixedNight;
  let pageDef;
  let subscribeCalls = 0;
  let subscribeResult = 'accept';
  let cloudCalls = [];
  const app = {globalData:{currentUser:{uid:'u-test'}}};
  global.getApp = () => app;
  global.Page = def => { pageDef = def; };
  global.getCurrentPages = () => [{}];
  global.wx = {
    getWindowInfo: () => ({windowWidth:390, windowHeight:844, statusBarHeight:44}),
    getMenuButtonBoundingClientRect: () => ({top:48, height:32, left:300}),
    getStorageSync: () => '', setStorageSync: () => {}, showToast: () => {},
    hideKeyboard: () => {}, navigateBack: () => {},
    requestSubscribeMessage: ({tmplIds, success}) => {
      subscribeCalls++;
      success({[tmplIds[0]]: subscribeResult});
    },
    cloud: {callFunction: async ({name, data}) => {
      cloudCalls.push({name, data});
      if (data.action === 'getDailyReviewSettings') {
        return {result:{success:true,data:{settings:{time:'20:30',last_sent_at:'2026-12-23T12:30:00.000Z'},state:'sent'}}};
      }
      if (data.action === 'reserveDailyReview') {
        return {result:{success:true,data:{settings:{time:'20:30', next_at:new Date(nextReviewAt('20:30', fixedNight)).toISOString()},state:'reserved'}}};
      }
      if (data.action === 'getAllView') {
        return {result:{success:true,data:{revision:1,sceneRevision:1,groups:[],nextCursor:null}}};
      }
      if (data.action === 'getScenes') return {result:{success:true,data:{scenes:[]}}};
      return {result:{success:false,code:'UNEXPECTED',error:'unexpected'}};
    }}
  };
  require('../miniprogram/pages/all-tasks/index.js');
  const page = Object.create(pageDef);
  page.data = JSON.parse(JSON.stringify(pageDef.data));
  page.setData = function (patch, cb) { Object.assign(this.data, patch); if (cb) cb(); };
  page.refresh = () => Promise.resolve();
  page.onLoad({from:'dailyReview'});
  assert.equal(page.data.fromDailyReview, true);
  page.onShow();
  await new Promise(r => setImmediate(r));
  assert.equal(page.data.digestStatusText, '今晚已经看过了');
  assert.equal(page.data.digestActionLabel, '预约明晚回看');
  assert.equal(page.data.digestBooked, false);

  await page.onDigestReserve();
  assert.equal(subscribeCalls, 1);
  assert.ok(cloudCalls.some(c => c.data.action === 'reserveDailyReview'));
  assert.equal(page.data.digestBooked, true);
  assert.equal(page.data.digestStatusText, '明晚会再轻声提醒你');
  assert.equal(page.data.digestActionLabel, '已约好明晚');

  subscribeResult = 'reject';
  subscribeCalls = 0;
  cloudCalls = [];
  const rejected = Object.create(pageDef);
  rejected.data = JSON.parse(JSON.stringify(pageDef.data));
  rejected.setData = function (patch, cb) { Object.assign(this.data, patch); if (cb) cb(); };
  rejected.refresh = () => Promise.resolve();
  rejected.onLoad({from:'dailyReview'});
  rejected.onShow();
  await new Promise(r => setImmediate(r));
  await rejected.onDigestReserve();
  assert.equal(subscribeCalls, 1);
  assert.equal(cloudCalls.some(c => c.data.action === 'reserveDailyReview'), false);
  assert.ok(rejected.data.digestError.includes('需要允许'));
  assert.equal(rejected.data.digestBooked, false);

  subscribeCalls = 0;
  const normal = Object.create(pageDef);
  normal.data = JSON.parse(JSON.stringify(pageDef.data));
  normal.setData = function (patch, cb) { Object.assign(this.data, patch); if (cb) cb(); };
  normal.refresh = () => Promise.resolve();
  normal.onLoad({});
  normal.onShow();
  await new Promise(r => setImmediate(r));
  assert.equal(normal.data.fromDailyReview, false);
  assert.equal(subscribeCalls, 0);

  page.onUnload();
  rejected.onUnload();
  normal.onUnload();
  Date.now = realNow;
  console.log('all-tasks-digest passed');
})().catch(error => { Date.now = realNow; console.error(error); process.exitCode = 1; });
