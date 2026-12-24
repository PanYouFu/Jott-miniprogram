'use strict';
const {createAuthenticator} = require('./vendor/cloud-auth');
const {businessInput,id,check,fields,read,scan,write,success,failure} = require('./vendor/interaction/operations');
const {normalizeReviewSettings,reserveDailyReview,changeDailyReviewTime,getReviewState} = require('./review-settings');
const {isDevSendAllowed} = require('./daily-review');
const {deliver} = require('./delivery');

const inputFields = new Set(['action','requestId','time']);
function project(row) {
  const {time,timezone,reserved,reserved_at,next_at,last_sent_at,last_error,updated_at} = row;
  const settings = {time,timezone,reserved,reserved_at,next_at,last_sent_at,last_error,updated_at};
  return {settings,state:getReviewState(row)};
}

function createReminder(config) {
  const options = {now:()=>new Date(),logger:console,...config};
  const {cloud,db,now,logger} = options;
  const auth = createAuthenticator({db,now,logger});
  async function dispatch(uid,e) {
    if (e.action==='getDailyReviewSettings') {
      fields(e,['action']);
      const row = await read(db.collection('daily_review_settings').doc(uid));
      check(!row || row.uid===uid,'NOT_FOUND');
      return success(project(normalizeReviewSettings(uid,row)));
    }
    if (e.action==='sendDailyReviewNow') {
      fields(e,['action','requestId']);
      check(isDevSendAllowed(options.envVersion),'DEV_ONLY');
      return success(await deliver(options,uid,e));
    }
    fields(e,['action','requestId','time']);
    const reserve = e.action==='reserveDailyReview';
    check(reserve || e.action==='changeDailyReviewTime');
    return success(await write(options,uid,e,['daily_review_settings'],(state,at)=>{
      const settings = normalizeReviewSettings(uid,state.daily_review_settings[0]);
      check(!settings.sending_at,'IN_FLIGHT');
      const update = reserve ? reserveDailyReview : changeDailyReviewTime;
      const row = update({uid,settings,time:e.time,now:at});
      if (reserve) Object.assign(row,{reservationId:id(),attemptId:null});
      return {changes:{daily_review_settings:[row]},data:project(row)};
    }));
  }
  async function main(e={}) {
    try {
      const context = cloud.getWXContext();
      if (e.Type==='Timer' || e.TriggerName) {
        // 微信不同环境的定时来源值不统一（已知有 not_scf、wx_timer 等）。
        // 小程序客户端调用一定带 OPENID 且来源为 wx_client，HTTP 调用为 wx_http。
        const source=String(context?.SOURCE || '');
        const blockedSource=['wx_client','wx_devtools','wx_http'].includes(source);
        const isTimer=String(e.Type || '').toLowerCase()==='timer';
        if (context?.OPENID || blockedSource || !isTimer) {
          try {
            logger.warn('[remind] timer trigger rejected '+JSON.stringify({
              type:e.Type, trigger:e.TriggerName, hasOpenid:Boolean(context?.OPENID), source
            }));
          } catch {}
          check(false,'FORBIDDEN');
        }
        const due = await scan(db,'daily_review_settings',{reserved:true,next_at:db.command.lte(now()),sending_at:null});
        const counts = {sent:0,empty:0,failed:0};
        for (const row of due) {
          try {
            check(row.uid===row._id && row.reservationId,'NOT_FOUND');
            const result = await deliver(options,row.uid,null,row.reservationId);
            if (result.log) counts[result.log.status]++;
            else if (result.action==='empty') counts.empty++;
          } catch (err) {
            counts.failed++;
            try {
              logger.warn('[remind] timer delivery failed '+JSON.stringify({
                code:err?.code || 'UNKNOWN'
              }));
            } catch {}
          }
        }
        return success(counts);
      }
      return await auth.withAuthenticatedUser({trustedContext:context,allowedStatuses:['active','pending_deletion'],
        handler:({uid})=>dispatch(uid,businessInput(e,inputFields))});
    } catch (err) { return failure(err); }
  }
  return {main};
}
module.exports = {createReminder};
