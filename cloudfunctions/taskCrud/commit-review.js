'use strict';
const { id,check,fields } = require('./vendor/interaction/operations');
const { createScene,findSceneOrThrow,normalizeSceneName } = require('./scenes');
const { normalizeContent } = require('./items');
const { enableRoutineForTask } = require('./routines');
const { normalizeScheduleFields, normalizeExactPlan } = require('./task-time');
const { calendarCandidates } = require('./calendar-capability');

const planned = normalizeExactPlan;
function commitReview(e,uid,state,now) {
  check(['text','voice'].includes(e.source) && Array.isArray(e.items) && e.items.length);
  const seen = new Set(), proposals = new Map(), tasks = [], routines = [];
  let scenes = state.scenes;
  function resolve(scene) {
    if (scene==null) return null;
    if (scene.id) {
      fields(scene,['id']);
      return findSceneOrThrow(scenes,scene.id);
    }
    fields(scene,['proposalId','name','icon']);
    const {proposalId,icon=null} = scene;
    const name = normalizeSceneName(scene.name);
    check(typeof proposalId==='string' && proposalId.trim());
    if (!proposals.has(proposalId)) {
      const created = createScene({id:id(),uid,name,icon,origin:'ai',scenes,now});
      scenes = created.scenes;
      proposals.set(proposalId,created.scene);
    }
    const result = proposals.get(proposalId);
    check(result.name===name && result.icon===icon);
    return result;
  }
  for (const row of e.items) {
    fields(row,['clientItemId','content','scene','planned_at','planned_date','time_text','routine','created_by','icon_name','emoji']);
    check(typeof row.clientItemId==='string' && row.clientItemId.trim() && !seen.has(row.clientItemId));
    seen.add(row.clientItemId);
    check(row.created_by===undefined || ['manual','ai'].includes(row.created_by));
    check(typeof row.routine==='boolean');
    check(row.icon_name==null || (typeof row.icon_name==='string' && /^[a-z0-9-]{1,40}$/.test(row.icon_name)));
    check(row.emoji==null || (typeof row.emoji==='string' && Array.from(row.emoji).length<=8));
    const scene = resolve(row.scene);
    const schedule = normalizeScheduleFields(row, { routine: row.routine });
    const task = {_id:id(),uid,content:normalizeContent(row.content),planned_at:schedule.planned_at,planned_date:schedule.planned_date,time_text:schedule.time_text,
      scene_id:scene?._id || null,scene_label_snapshot:scene?.name || null,
      kind:'oneoff',status:'pending',created_by:row.created_by || 'manual',created_at:now,completed_at:null,
      icon_name:row.icon_name || null,emoji:row.emoji || null,routine_id:null,occurrence_date:null};
    if (row.routine) {
      const enabled = enableRoutineForTask({task,routineId:id(),now});
      routines.push(enabled.routine);
      tasks.push(enabled.task);
    } else tasks.push(task);
  }
  return { changes:{scenes,tasks,routines},sceneChanged:proposals.size>0,
    data:{taskIds:tasks.map(t=>t._id),createdSceneIds:Array.from(proposals.values(),s=>s._id),
      calendarCandidates:calendarCandidates({tasks,routines,now}),idempotent:false} };
}
module.exports = { commitReview,planned };
