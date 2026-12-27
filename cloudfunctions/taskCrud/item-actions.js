'use strict';
const { id, check, fields, write } = require('./vendor/interaction/operations');
const items = require('./items');
const { requireCurrent } = require('./task-guards');
const { enableRoutineForTask, disableRoutineForTask } = require('./routines');
const { planned } = require('./commit-review');
const { describeCalendar } = require('./calendar-capability');

// 先按最终类型决定日期语义，避免关闭重复时把未来日期折回今天。
function editDetail(input, patch) {
  const {routine: repeat, ...fieldsToEdit} = patch;
  const {task, now, scenes} = input;
  const repeating = task.kind === 'routine';
  if (repeating && repeat === false) {
    check(input.routine?.active, 'INVALID_STATE');
    const stopped = disableRoutineForTask(input);
    const edited = items.updateItem({task:stopped.task, now, scenes, patch:fieldsToEdit});
    return {task:edited.task, routine:stopped.routine};
  }
  const edited = items.updateItem({...input, patch:fieldsToEdit});
  if (!repeating && repeat === true) {
    return enableRoutineForTask({task:edited.task, now, routineId:id()});
  }
  return edited;
}

function changeItem(options, uid, e) {
  const { taskId, action } = e;
  check(typeof taskId === 'string' && taskId.length);
  const names = [['tasks', {_id:taskId}]];
  if (['deleteItem','toggleRoutine','updateItem'].includes(action)) {
    check(Number.isSafeInteger(e.revision));
    names.push('routines');
  }
  if (action === 'updateItem') {
    fields(e.patch,['planned_at','planned_date','time_text','content','scene_id','routine']);
    if ('routine' in e.patch) check(typeof e.patch.routine === 'boolean');
    check(Object.keys(e.patch).length);
    planned(e.patch.planned_at);
    names.push('scenes');
  }
  return write(options,uid,e,names,(state,now,head) => {
    const task = state.tasks[0];
    check(task,'NOT_FOUND');
    const ids = [taskId];
    if (action === 'completeItem') {
      const done = items.completeItem({task,now});
      const completionId = id();
      const expiresAt = new Date(+now + items.UNDO_WINDOW_MS);
      return { ids, changes:{tasks:[done]}, undo:{taskId,completionId,expiresAt},
        data:{task:done,undoTaskId:taskId,completionId,undoUntil:expiresAt} };
    }
    if (action === 'confirmCompletion' || action === 'restoreItem') {
      check(typeof e.completionId === 'string' && e.completionId);
      const match = head.undo?.taskId === taskId && head.undo.completionId === e.completionId;
      if (action === 'confirmCompletion') {
        return { ids, undo:match ? null : head.undo, data:{confirmed:match} };
      }
      check(match,'UNDO_WINDOW_EXPIRED');
      requireCurrent(task,now);
      const restored = items.restoreLatestCompletion({tasks:[task],undoTaskId:taskId,now});
      return { ids, undo:null, changes:{tasks:restored.tasks}, data:{task:restored.task} };
    }
    const routine = state.routines.find(r=>r._id===task.routine_id);
    const input = {...state,task,routine,now};
    check(task.status==='pending','INVALID_STATE');
    if (action === 'deleteItem') {
      const result = items.deleteItem(input);
      return { ids, changes:{tasks:result.tasks,routines:result.routines},
        data:{deletedSource:task.created_by,deletedTaskIds:result.deleted_task_ids,deletedRoutineIds:result.deleted_routine_ids} };
    }
    let data;
    if (action === 'updateItem') data = editDetail(input,e.patch);
    else {
      check(typeof e.enabled === 'boolean');
      data = e.enabled ? enableRoutineForTask({...input,routineId:id()}) : disableRoutineForTask(input);
    }
    data.calendar = describeCalendar({task:data.task, routine:data.routine || null, now});
    const changes = {tasks:[data.task]};
    if (data.routine) changes.routines = state.routines.filter(r=>r._id!==data.routine._id).concat(data.routine);
    return { ids, changes, data };
  });
}
module.exports = { changeItem };
