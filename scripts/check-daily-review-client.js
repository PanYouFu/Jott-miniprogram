'use strict';
const assert = require('assert/strict');
const {
  nextReviewAt, slotWord, describeReview, digestBar, friendlyError, createDailyReviewClient
} = require('../miniprogram/utils/daily-review');

(async () => {
  const morning = Date.parse('2026-12-23T02:00:00Z'); // UTC+8 10:00
  const night = Date.parse('2026-12-23T14:00:00Z');   // UTC+8 22:00
  assert.equal(new Date(nextReviewAt('20:30', morning)).toISOString(), '2026-12-23T12:30:00.000Z');
  assert.equal(new Date(nextReviewAt('20:30', night)).toISOString(), '2026-12-24T12:30:00.000Z');
  assert.equal(slotWord(nextReviewAt('20:30', morning), morning), '今晚');
  assert.equal(slotWord(nextReviewAt('20:30', night), night), '明晚');

  const idle = describeReview({settings:{time:'20:30'}, state:'idle'}, morning);
  assert.equal(idle.summary, '未预约');
  assert.equal(idle.statusText, '下一次回看未预约');
  assert.equal(idle.hint, '一次预约 · 提醒一次');
  assert.equal(idle.actionLabel, '预约今晚回看');
  assert.equal(idle.canReserve, true);
  assert.equal(describeReview({settings:{time:'20:30'}, state:'idle'}, night).actionLabel, '预约明晚回看');

  const reserved = describeReview({settings:{time:'20:30', next_at:'2026-12-23T12:30:00.000Z'}, state:'reserved'}, morning);
  assert.equal(reserved.summary, '今晚 20:30 · 已预约');
  assert.equal(reserved.actionLabel, '已约好今晚');
  assert.equal(reserved.canReserve, false);
  assert.equal(reserved.canEditTime, true);
  assert.equal(describeReview({settings:{time:'20:30'}, state:'sent'}, morning).summary, '已送达');
  assert.equal(describeReview({settings:{time:'20:30'}, state:'failed'}, morning).actionLabel, '重新预约');
  const unknown = describeReview({settings:{time:'20:30'}, state:'unknown'}, morning);
  assert.equal(unknown.summary, '送达待确认');
  assert.equal(unknown.needsCheck, true);
  assert.equal(unknown.canReserve, false);
  assert.equal(unknown.canEditTime, false);
  assert.equal(digestBar(unknown, morning).needsCheck, true);
  assert.equal(friendlyError({code:'ALREADY_RESERVED'}), '已经预约过了，请查看当前状态');
  assert.equal(friendlyError({code:'REVIEW_UNKNOWN'}), '上次回看结果待确认，请先核实是否收到');

  const morningNext = new Date(nextReviewAt('08:30', morning)).toISOString();
  const morningBar = digestBar({booked:false,time:'08:30',nextAt:morningNext,lastSentAt:'2026-12-23T00:30:00.000Z'}, morning);
  assert.equal(morningBar.statusText, '今早已经看过了');
  assert.equal(morningBar.actionLabel, '预约明早回看');
  const eveningNext = new Date(nextReviewAt('20:30', morning)).toISOString();
  const eveningBar = digestBar({booked:false,time:'20:30',nextAt:eveningNext,lastSentAt:'2026-12-22T12:30:00.000Z'}, morning);
  assert.equal(eveningBar.statusText, '这次已经看过了');
  assert.equal(eveningBar.actionLabel, '预约今晚回看');
  assert.equal(digestBar({booked:true,actionLabel:'已约好明晚'}, morning).statusText, '明晚会再轻声提醒你');

  const calls = [];
  const subscriptions = [];
  let nextStatus = 'reject';
  let failNext = false;
  let seq = 0;
  const client = createDailyReviewClient({
    now: () => morning,
    newRequestId: () => 'rid' + (++seq),
    subscribe: async () => { subscriptions.push(nextStatus); return {status: nextStatus}; },
    invoke: async data => {
      calls.push(data);
      if (failNext) {
        failNext = false;
        throw Object.assign(new Error('network'), {code:'INTERNAL', retryable:true});
      }
      if (data.action === 'reserveDailyReview') {
        return {settings:{time:data.time || '20:30', next_at:'2026-12-23T12:30:00.000Z'}, state:'reserved'};
      }
      if (data.action === 'changeDailyReviewTime') {
        return {settings:{time:data.time, next_at:'2026-12-23T13:00:00.000Z'}, state:'reserved'};
      }
      if (data.action === 'resolveDailyReviewUnknown') {
        return {settings:{time:'20:30'}, state:data.received ? 'sent' : 'failed'};
      }
      return {settings:{time:'20:30'}, state:'idle'};
    }
  });

  const denied = await client.reserve();
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENIED');
  assert.equal(calls.length, 0, '拒绝授权不调用预约接口');
  assert.equal(subscriptions.length, 1);

  nextStatus = 'accept';
  failNext = true;
  const failed = await client.reserve();
  assert.equal(failed.ok, false);
  assert.equal(failed.retryable, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'reserveDailyReview');
  assert.equal(calls[0].requestId, 'rid1');

  const retried = await client.reserve();
  assert.equal(retried.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].requestId, 'rid1', '重试复用同一 requestId');
  assert.equal(subscriptions.length, 2, '网络重试不再次弹授权');
  assert.equal(retried.info.actionLabel, '已约好今晚');

  const changed = await client.changeTime('21:00');
  assert.equal(changed.ok, true);
  assert.equal(calls.at(-1).action, 'changeDailyReviewTime');
  assert.equal(calls.at(-1).time, '21:00');
  assert.equal(subscriptions.length, 2, '改时间不申请订阅授权');

  failNext = true;
  const resolveFailed = await client.resolveUnknown(true);
  assert.equal(resolveFailed.retryable, true);
  const resolveRequestId = calls.at(-1).requestId;
  const resolved = await client.resolveUnknown(true);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.info.state, 'sent');
  assert.equal(calls.at(-1).action, 'resolveDailyReviewUnknown');
  assert.equal(calls.at(-1).received, true);
  assert.equal(calls.at(-1).requestId, resolveRequestId, '核实重试复用同一 requestId');
  assert.equal(subscriptions.length, 2, '核实不重新申请订阅授权');

  const unsupported = createDailyReviewClient({subscribe: async () => ({status:'unsupported'}), invoke: async () => { throw Error('should not call'); }});
  assert.equal((await unsupported.reserve()).code, 'UNSUPPORTED');
  console.log('daily-review-client passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
