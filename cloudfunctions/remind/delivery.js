'use strict';
const {id,check,read,scan,write} = require('./vendor/interaction/operations');
const {ensureToday} = require('./vendor/interaction/occurrences');
const {prepareDailyReview,markReviewSent,markReviewFailed,markReviewUnknown} = require('./daily-review');
const {utc8DateKey} = require('./utc8');
const DEFAULT_TEMPLATE_ID = 'LPRr2vYacRme6jsQCSItnSSX2D5plRX5zWygsmVNlO8';
const UNKNOWN_RECOVERY_MS = 2 * 60 * 1000;
function utc8(date) {
  return new Date(date.getTime() + 8 * 3600 * 1000);
}

function pad(num) {
  return String(num).padStart(2, '0');
}

function formatDate4(date) {
  const d = utc8(date);
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}


async function recipient(db,uid,appId) {
  const user = await read(db.collection('users').doc(uid));
  check(['active','pending_deletion'].includes(user?.status),'NOT_FOUND');
  // 定时触发上下文不保证带 APPID，仍按用户身份集合解析唯一 active 微信身份。
  const identities = (await scan(db,'user_identities',{uid,provider:'wechat_mp',status:'active'}))
    .filter(identity => !appId || identity.app_id===appId);
  const subjects = new Set(identities.map(identity => identity.subject)
    .filter(subject => typeof subject==='string' && subject));
  check(subjects.size===1,'NOT_FOUND');
  return [...subjects][0];
}

async function finish(options,uid,claim,errorCode) {
  const {attemptId,reservationId,selection} = claim;
  return write(options,uid,null,['daily_review_settings',['daily_review_logs',{_id:attemptId}]],(state,now)=>{
    const settings = state.daily_review_settings[0];
    const prior = state.daily_review_logs[0];
    check(settings?.attemptId===attemptId && settings.reservationId===reservationId
      && prior?.status==='sending' && +settings.sending_at===selection.attempt,'CONFLICT');
    const mark = errorCode ? markReviewFailed : markReviewSent;
    const result = mark({settings,selection,now,errorCode});
    const log = {...result.log,created_at:prior.created_at};
    return {changes:{daily_review_settings:[result.settings],daily_review_logs:[log]},data:{log}};
  });
}

async function finishUnknown(options,uid,claim) {
  const {attemptId,reservationId,selection} = claim;
  return write(options,uid,null,['daily_review_settings',['daily_review_logs',{_id:attemptId}]],(state,now)=>{
    const settings = state.daily_review_settings[0];
    const prior = state.daily_review_logs[0];
    check(settings?.reserved && settings.attemptId===attemptId && settings.reservationId===reservationId
      && prior?.status==='sending' && +settings.sending_at===selection.attempt,'CONFLICT');
    const result = markReviewUnknown({settings,selection:{
      ...selection,
      totalCount:prior.task_count || selection.totalCount,
      summary:prior.summary || selection.summary
    },now});
    const log = {...result.log,created_at:prior.created_at};
    return {changes:{daily_review_settings:[result.settings],daily_review_logs:[log]},data:{log}};
  });
}

async function recoverUnknown(options,uid,reservationId,cutoff) {
  const settings = await read(options.db.collection('daily_review_settings').doc(uid));
  check(settings?.uid===uid && settings.reserved === true && settings.reservationId===reservationId
    && settings.attemptId && settings.sending_at && +new Date(settings.sending_at)<=+cutoff,'NOT_FOUND');
  return finishUnknown(options,uid,{
    attemptId:settings.attemptId,
    reservationId,
    selection:{uid,attempt:+new Date(settings.sending_at),totalCount:1,summary:''}
  });
}

async function deliver(options,uid,event=null,expected=null) {
  const {db,cloud} = options;
  const touser = await recipient(db,uid,cloud.getWXContext().APPID);
  const {dateKey} = await ensureToday(options,uid);
  const attemptId = id();
  const claim = await write(options,uid,event,['daily_review_settings',['tasks',{status:'pending'}]],(state,now)=>{
    check(dateKey===utc8DateKey(now),'CONFLICT');
    const settings = state.daily_review_settings[0];
    if (event) {
      check(settings?.reserved,'NOT_RESERVED');
      check(!settings.sending_at,'IN_FLIGHT');
    } else if (!settings || settings.reservationId!==expected) return {skip:true,data:{action:'skip'}};
    const result = prepareDailyReview({settings:event ? {...settings,next_at:now} : settings,
      tasks:state.tasks,now,attemptId});
    if (result.action==='skip') return {skip:true,data:{action:'skip'}};
    if (event) check(result.action==='send','EMPTY_CONTENT');
    const {totalCount,summary,attempt} = result.selection;
    const log = result.log || {_id:attemptId,uid,date:dateKey,status:'sending',
      task_count:totalCount,summary,created_at:now,updated_at:now,sent_at:null};
    return {changes:{daily_review_settings:[result.settings],daily_review_logs:[log]},ids:[attemptId],
      data:{action:result.action,attemptId,reservationId:settings.reservationId,
        selection:{totalCount,summary,attempt,uid}}};
  });
  if (claim.action!=='send') return claim;
  // 发送结果不明时显式进入待核实状态，不自动重发；进程被硬杀时由定时器按租约回收。
  let code;
  try {
    const response = await cloud.openapi.subscribeMessage.send({
      touser,templateId:options.templateId || DEFAULT_TEMPLATE_ID,page:'pages/all-tasks/index?from=dailyReview',
      miniprogramState:event ? 'developer' : options.miniprogramState || process.env.MINIPROGRAM_STATE || 'developer',lang:'zh_CN',
      data:{thing2:{value:claim.selection.summary.slice(0,20)},date4:{value:formatDate4(new Date(claim.selection.attempt))}}
    });
    code = response?.errCode ?? response?.errcode;
  } catch (err) {
    if (String(err?.errCode ?? err?.errcode)==='43101') code=43101;
  }
  if (!/^\d{1,8}$/.test(String(code))) return finishUnknown(options,uid,claim);
  return finish(options,uid,claim,Number(code));
}
module.exports = {UNKNOWN_RECOVERY_MS,deliver,finish,finishUnknown,recoverUnknown};
