'use strict';
const { id, key, check, write, head, snapshot } = require('./vendor/interaction/operations');
const scenes = require('./scenes');
const {getCurrentTasks, isHistoryVisible} = require('./task-views');

function references(sceneId) {
  check(typeof sceneId === 'string' && sceneId.length);
  return [['tasks',{scene_id:sceneId}], ['routines',{scene_id:sceneId}]];
}

function mergeImpact(state, event, now) {
  const {sourceId, targetId} = event;
  const {revision, sceneRevision, undo, uid} = state.head;
  check(typeof targetId === 'string' && targetId.length);
  check(sourceId !== targetId, 'INVALID_MERGE_TARGET');
  scenes.findSceneOrThrow(state.scenes, sourceId);
  scenes.findSceneOrThrow(state.scenes, targetId);
  const affectedCounts = {
    current: getCurrentTasks(state.tasks, now).length,
    history: state.tasks.filter(task => isHistoryVisible({task, now, undoTaskId:undo?.taskId})).length,
    activeRoutines: state.routines.filter(r => r.active === true).length,
    tasks: state.tasks.length,
    routines: state.routines.length
  };
  // 跨日或撤销期结束不会推进 revision，但可能改变用户看到的数量。
  const previewKey = key('merge', uid, sourceId, targetId, revision, sceneRevision, affectedCounts);
  return {sourceId, targetId, revision, sceneRevision, affectedCounts, previewKey};
}

async function getSceneMergePreview({db, now}, uid, event) {
  const state = await snapshot(db, uid, ['scenes', ...references(event.sourceId)]);
  check((await head(db, uid)).revision === state.head.revision, 'CONFLICT');
  return mergeImpact(state, event, now());
}

function changeScene(options, uid, e) {
  const {action,sceneRevision} = e;
  const names = ['scenes'];
  const source = action==='mergeScene' ? e.sourceId : e.sceneId;
  if (['mergeScene','deleteScene','reorderScenes'].includes(action)) check(Number.isSafeInteger(sceneRevision));
  if (['updateScene','deleteScene','mergeScene'].includes(action)) {
    names.push(...references(source));
  }
  if (action === 'mergeScene') check(typeof e.previewKey === 'string' && e.previewKey.length);
  return write(options,uid,e,names,(state,now)=>{
    state.scenes.sort((a,b)=>a.order-b.order);
    const input = {...state,...e,uid,now};
    if (action==='createScene') {
      const data = scenes.createScene({...input,id:id()});
      return {sceneChanged:true,ids:[data.scene._id],changes:{scenes:data.scenes},data};
    }
    if (action==='reorderScenes') {
      const data = scenes.reorderScenes(input);
      return {sceneChanged:true,ids:e.orderedIds,changes:data,data};
    }
    let result, data;
    if (action==='updateScene') {
      check(e.name!==undefined || e.icon!==undefined);
      const current = scenes.findSceneOrThrow(state.scenes,source);
      result = scenes.renameScene({...input,name:e.name===undefined ? current.name : e.name});
      data = {scene:result.scene};
    } else if (action==='mergeScene') {
      const impact = mergeImpact(state, e, now);
      check(e.previewKey === impact.previewKey, 'CONFLICT');
      result = scenes.mergeScenes(input);
      data = {target:result.target, affectedCounts:impact.affectedCounts};
    } else {
      result = scenes.deleteScene(input);
      data = {deletedSceneId:source};
    }
    if (!data.affectedCounts) data.affectedCounts = {tasks:state.tasks.length,routines:state.routines.length};
    const changes = {scenes:result.scenes,tasks:result.tasks,routines:result.routines};
    return {sceneChanged:true,ids:[source,e.targetId || e.targetSceneId].filter(Boolean),changes,data};
  });
}
module.exports = { changeScene, getSceneMergePreview };
