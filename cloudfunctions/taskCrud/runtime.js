'use strict';
const {createAuthenticator} = require('./vendor/cloud-auth');
const {businessInput,check,fields,write,success,failure} = require('./vendor/interaction/operations');
const {ensureToday} = require('./vendor/interaction/occurrences');
const {view} = require('./views');
const {changeItem} = require('./item-actions');
const {WRITE_ACTIONS,changeChecklist} = require('./checklist-actions');
const {commitReview} = require('./commit-review');
const {recordAiReview,logMutation} = require('./behavior');

const schema = {
  commitReview:['items','source'], ensureTodayRoutines:[],
  getHomeView:['limit'],getAllView:['cursor','limit'],
  getHistory:['skip','limit','category'],getItem:['taskId'],getProfileStats:[],
  completeItem:['taskId'],confirmCompletion:['taskId','completionId'],restoreItem:['taskId','completionId'],
  updateItem:['taskId','patch','revision'],deleteItem:['taskId','revision'],toggleRoutine:['taskId','enabled','revision'],
  createChecklist:['name','items','source'],renameChecklist:['checklistId','name','revision'],
  deleteChecklist:['checklistId','revision'],addChecklistTemplateItems:['checklistId','items','revision'],
  deleteChecklistTemplateItem:['checklistId','itemId','revision'],startChecklistRun:['checklistId','revision'],
  getChecklistRecord:['runId'],getChecklists:[],getChecklistRun:['checklistId'],
  setChecklistRunItemChecked:['checklistId','runId','runItemId','checked','revision'],
  setChecklistRunItemsChecked:['checklistId','runId','updates','revision'],
  supplementChecklistRun:['checklistId','runId','items','revision'],
  completeChecklistRun:['checklistId','runId','revision'],
  recordAiReview:['review']
};
const inputFields = new Set(['action','requestId',...Object.values(schema).flat()]);

function createTaskCrud(config) {
  const options = {now:()=>new Date(), logger:console,...config};
  const {db,cloud,now,logger} = options;
  const auth = createAuthenticator({db,now,logger});

  async function dispatch(e,uid) {
    check(e && typeof e==='object');
    const action = e.action;
    check(typeof action==='string' && Object.hasOwnProperty.call(schema,action));
    const writing = !action.startsWith('get') && !['ensureTodayRoutines','recordAiReview'].includes(action);
    fields(e,['action',...schema[action],...(writing?['requestId']:[])]);
    if (action==='recordAiReview') return recordAiReview(e,uid,db,now,logger);
    if (action==='getProfileStats') return success(await getProfileStats(uid,db));
    let dateKey;
    if (['ensureTodayRoutines','getHomeView','getAllView'].includes(action)) {
      const ensured = await ensureToday(options,uid);
      dateKey = ensured.dateKey;
      if (action==='ensureTodayRoutines') return success(ensured);
    }
    if (!writing) return success(await view(options,uid,e,dateKey));
    let data;
    if (WRITE_ACTIONS.has(action)) {
      data = await changeChecklist(options,uid,e);
    } else if (action==='commitReview') {
      data = await write(options,uid,e,[],(state,at)=>commitReview(e,uid,state,at));
    } else {
      data = await changeItem(options,uid,e);
    }
    if (!data.idempotent) await logMutation(options,uid,e,data);
    return success(data);
  }

  async function main(e={}) {
    try {
      return await auth.withAuthenticatedUser({
        trustedContext:cloud.getWXContext(),
        allowedStatuses:['active','pending_deletion'],
        handler:({uid})=>dispatch(businessInput(e,inputFields),uid)
      });
    } catch (err) { return failure(err); }
  }
  return {main};
}

async function getProfileStats(uid, db) {
  const [totalRes,autoRes,userRes] = await Promise.all([
    db.collection('tasks').where({uid}).count(),
    db.collection('tasks').where({uid,created_by:'routine'}).count(),
    db.collection('users').doc(uid).get()
  ]);
  return {
    totalCount:Math.max(0,totalRes.total-autoRes.total),
    firstCreatedAt:userRes.data && userRes.data.created_at || null
  };
}
module.exports = {createTaskCrud};
