'use strict';
const { snapshot, head, check, scan } = require('./vendor/interaction/operations');
const { findSceneOrThrow, resolveSceneLabel } = require('./scenes');
const { utc8DateKey, utc8DayStart } = require('./utc8');
const views = require('./task-views');
const { describeCalendar } = require('./calendar-capability');

// 在数据库排除仍可撤销的一条，再分页。否则跳页时会多跳一条正式历史。
async function historyPage(db,uid,e,at) {
  const limit = Math.min(50,e.limit ?? 30);
  const skip = e.skip ?? 0;
  check(Number.isSafeInteger(skip) && skip>=0);
  const {revision,sceneRevision,undo} = await head(db,uid);
  const filter = {uid,kind:'oneoff',status:'done'};
  if (undo && +undo.expiresAt>+at) filter._id = db.command.neq(undo.taskId);
  const [page,scenes] = await Promise.all([
    db.collection('tasks').where(filter).orderBy('completed_at','desc').orderBy('_id','desc')
      .skip(skip).limit(limit+1).get(),
    scan(db,'scenes',{uid})
  ]);
  check((await head(db,uid)).revision===revision,'CONFLICT');
  const result = views.getHistoryView(page.data,scenes,at,{limit});
  return {...result,nextSkip:skip+result.records.length,revision,sceneRevision};
}

async function view({db,now},uid,e,dateKey) {
  if (e.limit!==undefined) check(Number.isSafeInteger(e.limit) && e.limit>0 && e.limit<=100);
  if (e.action==='getHistory') return historyPage(db,uid,e,now());
  const names = ['scenes'];
  if (e.action === 'getItem') {
    check(typeof e.taskId==='string' && e.taskId);
    names.push(['tasks',{_id:e.taskId}],'routines');
  } else if (e.action==='getSceneView') {
    check(typeof e.sceneId==='string' && e.sceneId);
    names.push(['tasks',{status:'pending'}]);
  } else if (['getHomeView','getAllView'].includes(e.action)) names.push(['tasks',{status:'pending'}]);
  const {head:version,tasks,scenes,routines} = await snapshot(db,uid,names);
  const {revision,sceneRevision} = version;
  if (e.action==='getAllView') {
    const done = await scan(db,'tasks',{uid,status:'done',completed_at:db.command.gte(utc8DayStart(dateKey))});
    tasks.push(...done);
  }
  check((await head(db,uid)).revision===revision,'CONFLICT');
  const at = now();
  check(!dateKey || dateKey===utc8DateKey(at),'CONFLICT');
  const base = {revision,sceneRevision};
  const sceneCatalog = () => scenes.slice().sort((a,b)=>a.order-b.order);
  switch(e.action) {
    case 'getScenes': return {...base,scenes:sceneCatalog()};
    case 'getItem': {
      const task = tasks[0];
      check(task,'NOT_FOUND');
      const routine = routines.find(r=>r._id===task.routine_id) || null;
      return {...base,task:{...task,sceneLabel:resolveSceneLabel(task,scenes)},
        routine,scenes:sceneCatalog(),calendar:describeCalendar({task, routine, now:at})};
    }
    case 'getHomeView': return {...base,...views.getHomeView(tasks,scenes,at,e.limit),scenes:sceneCatalog()};
  }
  const prefix = [revision,utc8DateKey(at),e.action,e.sceneId || ''].join(':')+':';
  if (e.cursor!=null) check(typeof e.cursor==='string' && e.cursor.startsWith(prefix),'CONFLICT');
  const start = e.cursor ? Number(e.cursor.slice(prefix.length)) : 0;
  check(Number.isSafeInteger(start) && start>=0);
  const end = start + (e.limit || 30);
  const next = total=>end<total ? prefix+end : null;
  if (e.action==='getSceneView') {
    findSceneOrThrow(scenes,e.sceneId);
    const data = views.getSceneView(tasks,e.sceneId,scenes,at);
    return {...base,...data,items:data.items.slice(start,end),nextCursor:next(data.total),scenes:sceneCatalog()};
  }
  const {groups} = views.getAllView(tasks,at,scenes);
  let offset = 0;
  for (const group of groups) {
    const count = group.items.length;
    group.items = group.items.slice(Math.max(0,start-offset),Math.max(0,end-offset));
    offset += count;
  }
  return {...base,groups,nextCursor:next(offset)};
}
module.exports = { view };
