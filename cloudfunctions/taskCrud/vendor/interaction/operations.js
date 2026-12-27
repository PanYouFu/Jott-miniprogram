'use strict';
const crypto = require('crypto');
const { isDeepStrictEqual } = require('util');
const TABLE = 'interaction_operations';
const id = () => crypto.randomBytes(12).toString('hex');
const key = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,32);
function check(ok, code = 'INVALID_ARGUMENT') {
  if (!ok) throw Object.assign(new Error(code), { code, business:true });
}
// 微信可在 event 顶层追加元数据。仅提取业务字段，避免元数据进入校验和幂等摘要。
// 保留受保护字段交给各 action 的白名单显式拒绝，身份只取 getWXContext。
const protectedFields = new Set([
  'uid','_id','openid','_openid','unionid','touser','recipient','apiversion',
  'now','server_time','created_at','updated_at','completed_at','sent_at','sending_at',
  'last_sent_at','reserved','reserved_at','next_at','status','attemptid','reservationid',
  'sceneid','scenes'
]);
function businessInput(event, names) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return event;
  return Object.fromEntries(Object.entries(event).filter(([name]) =>
    names.has(name) || protectedFields.has(name.toLowerCase())));
}
function fields(obj, names) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(k => names.includes(k)));
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map(k => [k,canonical(value[k])]));
  return value;
}
async function read(ref) {
  try { return (await ref.get()).data || null; }
  catch (err) {
    if (/document with _id .* does not exist/i.test(err.message)) return null;
    throw err;
  }
}
async function scan(db, name, query) {
  const rows = [];
  for (;;) {
    const page = await db.collection(name).where(query).orderBy('_id','asc').skip(rows.length).limit(100).get();
    rows.push(...page.data);
    if (page.data.length < 100) return rows;
  }
}
async function head(db,uid) {
  const data = await read(db.collection(TABLE).doc(key('head',uid)));
  check(!data || data.uid === uid,'NOT_FOUND');
  return data || { type:'head', uid, revision:0, sceneRevision:0, undo:null };
}
async function snapshot(db,uid,names) {
  const [stateHead,rows] = await Promise.all([head(db,uid),Promise.all(names.map(async spec => {
    const [name,filter] = typeof spec === 'string' ? [spec,{}] : spec;
    return [name, await scan(db,name,{...filter,uid})];
  }))]);
  const state = { head:stateHead };
  for (const [name,scanned] of rows) state[name] = scanned;
  return state;
}
async function put(ref,row) {
  const { _id, ...data } = row;
  await ref.set({ data });
}
// 仅写变更文档。新增 ID 也要在事务内检查，以防覆盖其他记录。
async function persist(tx, uid, before, changes) {
  const writes = [];
  for (const [name,rows] of Object.entries(changes)) {
    const previous = new Map((before[name] || []).map(row => [row._id,row]));
    for (const row of rows) {
      check(row.uid === uid && row._id,'NOT_FOUND');
      const old = previous.get(row._id);
      previous.delete(row._id);
      if (isDeepStrictEqual(old,row)) continue;
      const ref = tx.collection(name).doc(row._id);
      if (!old) check(!await read(ref),'CONFLICT');
      writes.push(() => put(ref,row));
    }
    for (const row of previous.values()) {
      check(row.uid === uid,'NOT_FOUND');
      writes.push(() => tx.collection(name).doc(row._id).remove());
    }
  }
  for (const apply of writes) await apply();
}
function receiptFor(options,uid,event) {
  const { requestId } = event;
  check(typeof requestId === 'string' && /^\d{13}_[a-f0-9]{32}$/.test(requestId));
  const created = Number(requestId.slice(0,13));
  const now = +options.now();
  check(created <= now + 300000);
  check(now < created + 86400000,'REQUEST_EXPIRED');
  return { _id:key('receipt',uid,requestId),type:'receipt',uid,requestId,action:event.action,
    digest:crypto.createHash('sha256').update(JSON.stringify(canonical(event))).digest('hex'),
    expiresAt:new Date(created+86400000) };
}
// event=null 仅供服务端物化、定时抢占及回写。每次事务重试都重读 head。
async function write(options,uid,event,names,reduce) {
  const {db,now} = options;
  const receipt = event && receiptFor(options,uid,event);
  function replay(saved) {
    check(saved.uid===uid && saved.digest===receipt.digest,'CONFLICT');
    return {...saved.result,idempotent:true};
  }
  // 重试直接返回原回执，避免重新扫描已删除的业务数据。并发首写仍在事务内复查。
  if (receipt) {
    const saved = await read(db.collection(TABLE).doc(receipt._id));
    if (saved) return replay(saved);
  }
  for (let round=0; round<4; round++) {
    const state = await snapshot(db,uid,names);
    const result = await db.runTransaction(async tx => {
      const ref = receipt && tx.collection(TABLE).doc(receipt._id);
      const saved = ref && await read(ref);
      if (receipt) check(+now() < +receipt.expiresAt,'REQUEST_EXPIRED');
      if (saved) return replay(saved);
      const current = await head(tx,uid);
      if (current.revision !== state.head.revision) return null;
      for (const field of ['revision','sceneRevision']) {
        if (event && field in event) check(event[field]===current[field],'CONFLICT');
      }
      if (state.daily_review_settings) {
        const settings = await read(tx.collection('daily_review_settings').doc(uid));
        check(!settings || settings.uid===uid,'NOT_FOUND');
        state.daily_review_settings = settings ? [settings] : [];
      }
      const at = now();
      if (current.undo && +current.undo.expiresAt <= +at) current.undo = null;
      const {data,changes={},undo,sceneChanged=false,ids=[],skip=false} = reduce(state,at,current);
      if (skip) return data;
      await persist(tx,uid,state,changes);
      if (undo !== undefined) current.undo = undo;
      current.revision++;
      if (sceneChanged) current.sceneRevision++;
      await put(tx.collection(TABLE).doc(key('head',uid)),current);
      if (receipt) {
        const result = event.action==='commitReview'
          ? {taskIds:data.taskIds,calendarCandidates:data.calendarCandidates||[],revision:current.revision,sceneRevision:current.sceneRevision}
          : Object.assign({},data&&typeof data==='object'&&!Array.isArray(data)?data:{}, {
            affectedIds:ids,revision:current.revision,sceneRevision:current.sceneRevision
          });
        await put(ref,{...receipt,result});
      }
      return { ...data,revision:current.revision,sceneRevision:current.sceneRevision };
    });
    if (result !== null) return result;
  }
  check(false,'CONFLICT');
}
function success(data) {
  // 数据库文档仅返回明确列出的业务字段，后续新增的私有列不会随响应泄露。
  const allowed = new Set([
    '_id','name','icon','order','origin','items','created_at','updated_at','content','icon_name','emoji',
    'kind','routine_id','occurrence_date','created_by','planned_at','planned_date','time_text',
    'status','completed_at','planned_time','active','date','task_count','summary','sent_at',
    'error','error_code','checked','total','started_at','finished_at','runItemId','templateItemId','checklistId',
    'checklistName','activeRunId','activeRun','lastCompletedRun','itemCount','runId','revision','source'
  ]);
  const project = (key,value) => {
    if (!value || typeof value!=='object' || !('_id' in value)) return value;
    return Object.fromEntries(Object.entries(value).filter(([field])=>allowed.has(field)));
  };
  return {success:true,data:JSON.parse(JSON.stringify(data,project))};
}
function failure(err) {
  const oversized = /transaction.{0,40}(too large|size limit|too many|exceeds)|too many (writes|operations)/i.test(err?.message);
  const code = err?.business || err?.name==='DomainError' ? err.code : oversized ? 'TRANSACTION_TOO_LARGE' : 'INTERNAL';
  const messages = {TRANSACTION_TOO_LARGE:'本次变更超出单次事务容量，请缩小范围',NOT_FOUND:'记录不存在',CONFLICT:'数据已变化，请刷新',REQUEST_EXPIRED:'请求已过期，请刷新',
    UNDO_WINDOW_EXPIRED:'撤销时间已过',INTERNAL:'服务暂不可用',IN_FLIGHT:'回看正在发送，请稍后再试',
    ALREADY_RESERVED:'这次回看已预约，请勿重复消耗授权',REVIEW_UNKNOWN:'上次回看结果待确认，请先核实是否收到',
    NOT_RESERVED:'当前没有待发送的回看预约',EMPTY_CONTENT:'今天和明天暂时没有可回看的内容',DEV_ONLY:'仅开发版可以立即发送',
    INVALID_CHECKLIST_NAME:'清单名称需为 1–20 个字',INVALID_CONTENT:'条目内容不能为空或过长',
    CHECKLIST_FULL:'一份清单最多保存 100 项',CHECKLIST_EMPTY:'清单里还没有条目',
    INVALID_STATE:'当前状态已变化，请刷新',INVALID_PLANNED_AT:'计划时间无效',INVALID_ROUTINE_TIME:'日常时间无效'};
  return {success:false,code,error:messages[code] || '请检查输入或当前状态',retryable:code==='INTERNAL'};
}
module.exports = { id,key,check,businessInput,fields,read,scan,head,put,snapshot,write,success,failure };
