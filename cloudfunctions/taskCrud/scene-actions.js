'use strict';
const { id, check, write } = require('./vendor/interaction/operations');
const scenes = require('./scenes');

function changeScene(options, uid, e) {
  const {action,sceneRevision} = e;
  const names = ['scenes'];
  const source = action==='mergeScene' ? e.sourceId : e.sceneId;
  if (['mergeScene','deleteScene','reorderScenes'].includes(action)) check(Number.isSafeInteger(sceneRevision));
  if (['updateScene','deleteScene','mergeScene'].includes(action)) {
    check(typeof source==='string' && source);
    names.push(['tasks',{scene_id:source}],['routines',{scene_id:source}]);
  }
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
      result = scenes.mergeScenes(input);
      data = {target:result.target};
    } else {
      result = scenes.deleteScene(input);
      data = {deletedSceneId:source};
    }
    data.affectedCounts = {tasks:state.tasks.length,routines:state.routines.length};
    const changes = {scenes:result.scenes,tasks:result.tasks,routines:result.routines};
    return {sceneChanged:true,ids:[source,e.targetId || e.targetSceneId].filter(Boolean),changes,data};
  });
}
module.exports = { changeScene };
