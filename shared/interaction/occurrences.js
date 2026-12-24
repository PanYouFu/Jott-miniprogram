'use strict';

const { ERROR_CODES, DomainError } = require('./errors');
const { requireDate, assertDateKey, utc8DateKey, addUtc8Days, utc8DayStart, utc8Clock } = require('./utc8');
const { checkSnapshot } = require('./task-guards');

const ROUTINE_RETENTION_DAYS = 30;
const PRUNE_BATCH_SIZE = 20;
const prunedDates = new Map();

function routineOccurrenceId(routineId, dateKey) {
  if (typeof routineId !== 'string' || !routineId) {
    throw new DomainError(ERROR_CODES.INVALID_ARGUMENT, 'routineId 不能为空');
  }
  assertDateKey(dateKey);
  return `routine_${routineId}_${dateKey}`;
}

function plannedAtForDate(dateKey, plannedTime) {
  assertDateKey(dateKey);
  if (plannedTime === null || plannedTime === undefined || plannedTime === '') return null;
  if (typeof plannedTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(plannedTime)) {
    throw new DomainError(ERROR_CODES.INVALID_ROUTINE_TIME, '日常计划时间格式应为 HH:MM');
  }
  const [hours, minutes] = plannedTime.split(':').map(Number);
  return new Date(
    utc8DayStart(dateKey).getTime() + (hours * 60 + minutes) * 60 * 1000
  );
}

function materializeRoutineOccurrences(input) {
  const payload = input || {};
  checkSnapshot(payload);
  const routines = Array.isArray(payload.routines) ? payload.routines : [];
  const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
  const dateKey = assertDateKey(payload.dateKey);
  const now = requireDate(payload.now || new Date(), 'now');
  const existingKeys = new Set(
    tasks
      .filter((task) => (
        task
        && task.kind === 'routine'
        && task.routine_id
        && task.occurrence_date
      ))
      .map((task) => `${task.routine_id}|${task.occurrence_date}`)
  );
  const created = [];

  routines.forEach((routine) => {
    if (!routine || routine.active !== true || typeof routine._id !== 'string') return;
    const key = `${routine._id}|${dateKey}`;
    if (existingKeys.has(key)) return;
    existingKeys.add(key);
    created.push({
      _id: routineOccurrenceId(routine._id, dateKey),
      uid: routine.uid,
      content: routine.content,
      icon_name: routine.icon_name || null,
      emoji: routine.emoji || null,
      scene_id: routine.scene_id || null,
      scene_label_snapshot: routine.scene_label_snapshot || null,
      planned_at: plannedAtForDate(dateKey, routine.planned_time),
      status: 'pending',
      created_by: 'routine',
      created_at: now,
      completed_at: null,
      kind: 'routine',
      routine_id: routine._id,
      occurrence_date: dateKey
    });
  });

  return { created, tasks: tasks.concat(created) };
}


const { key, read, head, put, write, check } = require('./operations');

// 自动物化的旧日实例与停用模板保留 30 天供排障；回收在独立事务中限额执行，避免撑大业务提交。
async function pruneRoutineData(options, uid, dateKey) {
  const { db } = options;
  const cutoffKey = addUtc8Days(dateKey, -ROUTINE_RETENTION_DAYS);
  const cutoffAt = utc8DayStart(cutoffKey);
  const [oldTasks, oldRoutines] = await Promise.all([
    db.collection('tasks').where({uid,kind:'routine',created_by:'routine',
      occurrence_date:db.command.lt(cutoffKey)}).orderBy('_id','asc').limit(PRUNE_BATCH_SIZE).get(),
    db.collection('routines').where({uid,active:false,
      updated_at:db.command.lt(cutoffAt)}).orderBy('_id','asc').limit(PRUNE_BATCH_SIZE).get()
  ]);
  if (!oldTasks.data.length && !oldRoutines.data.length) return {tasks:0,routines:0};
  return db.runTransaction(async tx => {
    const current = await head(tx,uid);
    const deleted = {tasks:0,routines:0};
    for (const candidate of oldTasks.data) {
      const ref = tx.collection('tasks').doc(candidate._id);
      const latest = await read(ref);
      if (latest && latest.uid===uid && latest.kind==='routine' && latest.created_by==='routine'
        && latest.occurrence_date && latest.occurrence_date<cutoffKey) {
        await ref.remove();
        deleted.tasks++;
      }
    }
    for (const candidate of oldRoutines.data) {
      const ref = tx.collection('routines').doc(candidate._id);
      const latest = await read(ref);
      if (latest && latest.uid===uid && latest.active===false && latest.updated_at
        && new Date(latest.updated_at).getTime()<cutoffAt.getTime()) {
        await ref.remove();
        deleted.routines++;
      }
    }
    if (deleted.tasks || deleted.routines) {
      current.revision++;
      await put(tx.collection('interaction_operations').doc(key('head',uid)),current);
    }
    return deleted;
  });
}

async function ensureToday(options, uid) {
  const today = utc8DateKey(options.now());
  const active = await options.db.collection('routines').where({uid,active:true}).limit(1).get();
  const result = active.data.length
    ? await write(options,uid,null,[['routines',{active:true}],['tasks',{kind:'routine',occurrence_date:today}]],
      (state, now) => {
        check(today === utc8DateKey(now),'CONFLICT');
        const {created,tasks} = materializeRoutineOccurrences({...state,dateKey:today,now});
        return {changes:{tasks},skip:!created.length,data:{dateKey:today,created:created.map(t=>t._id)}};
      })
    : {dateKey:today,created:[]};
  if (prunedDates.get(uid)!==today) {
    if (prunedDates.size>1000) prunedDates.clear();
    prunedDates.set(uid,today);
    try {
      await pruneRoutineData(options,uid,today);
    } catch (error) {
      if (prunedDates.get(uid)===today) prunedDates.delete(uid);
      try { options.logger.warn('[occurrences] routine prune failed'); } catch (logError) {}
    }
  }
  return result;
}
module.exports = { ROUTINE_RETENTION_DAYS, routineOccurrenceId, plannedAtForDate,
  materializeRoutineOccurrences, pruneRoutineData, ensureToday };
