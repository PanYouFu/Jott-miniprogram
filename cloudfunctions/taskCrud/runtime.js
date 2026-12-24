'use strict';
const {createAuthenticator} = require('./vendor/cloud-auth');
const {businessInput,check,fields,write,success,failure} = require('./vendor/interaction/operations');
const {ensureToday} = require('./vendor/interaction/occurrences');
const {view} = require('./views');
const {changeScene,getSceneMergePreview} = require('./scene-actions');
const {changeItem} = require('./item-actions');
const {commitReview} = require('./commit-review');
const {recordAiReview,logMutation} = require('./behavior');

const schema = {
  commitReview:['items','source'], ensureTodayRoutines:[],
  getHomeView:['limit'],getSceneView:['sceneId','cursor','limit'],getAllView:['cursor','limit'],
  getHistory:['skip','limit'],getItem:['taskId'],getScenes:[],
  completeItem:['taskId'],confirmCompletion:['taskId','completionId'],restoreItem:['taskId','completionId'],
  updateItem:['taskId','patch','revision'],deleteItem:['taskId','revision'],toggleRoutine:['taskId','enabled','revision'],
  createScene:['name','icon','origin'],updateScene:['sceneId','name','icon','sceneRevision'],
  getSceneMergePreview:['sourceId','targetId'],
  mergeScene:['sourceId','targetId','sceneRevision','previewKey'],deleteScene:['sceneId','targetSceneId','sceneRevision'],
  reorderScenes:['orderedIds','sceneRevision'],getProfileStats:[],recordAiReview:['review']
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
    if (action==='getSceneMergePreview') return success(await getSceneMergePreview(options,uid,e));
    if (action==='getProfileStats') return success(await getProfileStats(uid,db));
    let dateKey;
    if (['ensureTodayRoutines','getHomeView','getAllView','getSceneView'].includes(action)) {
      const ensured = await ensureToday(options,uid);
      dateKey = ensured.dateKey;
      if (action==='ensureTodayRoutines') return success(ensured);
    }
    if (!writing) return success(await view(options,uid,e,dateKey));
    let data;
    if (action==='commitReview') {
      data = await write(options,uid,e,['scenes'],(state,at)=>commitReview(e,uid,state,at));
    } else if (action.endsWith('Scene') || action==='reorderScenes') {
      data = await changeScene(options,uid,e);
    } else {
      data = await changeItem(options,uid,e);
    }
    if (!data.idempotent) await logMutation(options,uid,e,data);
    return success(data);
  }
  async function main(e={}) {
    try {
      return await auth.withAuthenticatedUser({trustedContext:cloud.getWXContext(),
        allowedStatuses:['active','pending_deletion'],handler:({uid})=>dispatch(businessInput(e,inputFields),uid)});
    } catch (err) { return failure(err); }
  }
  return {main};
}
async function getProfileStats(uid, db) {
  const [totalRes, autoRes, userRes] = await Promise.all([
    db.collection('tasks').where({ uid }).count(),
    db.collection('tasks').where({ uid, created_by: 'routine' }).count(),
    db.collection('users').doc(uid).get()
  ]);

  return {
    // “记下”只统计用户主动创建或从用户事项转成的记录；系统按天物化的日常实例不算新记录。
    totalCount: Math.max(0, totalRes.total - autoRes.total),
    firstCreatedAt: userRes.data && userRes.data.created_at || null,
  };
}
module.exports = { createTaskCrud };
