'use strict';

const crypto = require('crypto');
const { parseRemindAt } = require('./time');
const history = require('./history');
const { createAuthenticator } = require('./vendor/cloud-auth');

/**
 * Jott 待办事项统一 CRUD 云函数
 *
 * 通过 action 参数区分操作类型，支持以下操作：
 *   - batchAdd       批量添加待办事项（自动解析所属清单）
 *   - getByScene     按场景获取进行中清单的全部任务
 *   - toggleTask     完成 / 恢复单个待办（纯状态翻转）
 *   - recordTaskSkip / recordAiReview 第一层无原文行为记录
 *   - closeList      关闭一轮清单（全部完成后）
 *   - getRecentTasks 获取最近 N 条待办
 *   - getSceneStatus 批量查询场景状态（有无进行中清单 + 待办数）
 *
 * 设计原则：
 *   1. 所有查询均使用 uid 做数据隔离，每个用户只能操作自己的数据
 *   2. 清单（list_id）是一轮任务；关闭后写入 list_closed_at，任务保留供历史使用
 *   3. 完成 ≠ 删除：toggleTask 只改 status / completed_at，不写删除标记
 *   4. 删除是硬删除，F4 不提供入口（F6 再加 deleteTask）
 *   5. 写操作记录 behavior_logs，用于后续 AI 习惯挖掘（Phase 2）
 */

const SCENES = ['goout', 'work', 'shop'];
const ALLOWED_STATUSES = Object.freeze(['active', 'pending_deletion']);
const MAX_TASK_CONTENT_CHARS = 500;
const MAX_TASK_ICON_CHARS = 40;
const MAX_TASK_EMOJI_CHARS = 8;

/** 生成一轮清单的 id */
const makeListId = (now) => `l_${now.getTime()}_${Math.random().toString(36).slice(2, 8)}`;

function createTaskCrud(options) {
  const config = options || {};
  const cloud = config.cloud;
  const db = config.db;
  const logger = config.logger || console;
  const now = typeof config.now === 'function' ? config.now : () => new Date();

  if (!cloud || typeof cloud.getWXContext !== 'function') {
    throw new TypeError('cloud.getWXContext is required');
  }
  if (!db || !db.command) {
    throw new TypeError('database with command is required');
  }

  const authenticator = createAuthenticator({ db, now, logger });

  async function dispatch(event, uid) {
    switch (event.action) {
      case 'batchAdd':
        return batchAdd(event.tasks, uid, db, now, logger);
      case 'getByScene':
        return getByScene(event.sceneId, uid, db);
      case 'toggleTask':
        return toggleTask(event.taskId, event.status, uid, db, now, logger);
      case 'updateTask':
        return updateTask(event, uid, db, now, logger);
      case 'deleteTask':
        return deleteTask(event, uid, db, now, logger);
      case 'recordTaskSkip':
        return recordTaskSkip(event, uid, db, now, logger);
      case 'recordAiReview':
        return recordAiReview(event, uid, db, now, logger);
      case 'closeList':
        return closeList(event.listId, uid, db, now);
      case 'getRecentTasks':
        return getRecentTasks(event.limit || 3, uid, db);
      case 'getAllTasks':
        return getAllTasks(event, uid, db);
      case 'getHistory':
        return getHistory(event, uid, db, now);
      case 'getProfileStats':
        return getProfileStats(uid, db);
      case 'getSceneStatus':
        return getSceneStatus(event.sceneIds, uid, db);
      default:
        return { success: false, error: `未知的 action: ${event.action}` };
    }
  }

  async function main(event) {
    const input = event && typeof event === 'object' ? event : {};
    if (!input.action) {
      return { success: false, error: '缺少必填参数: action' };
    }

    let trustedContext = null;
    try {
      trustedContext = cloud.getWXContext();
    } catch (error) {
      trustedContext = null;
    }

    return authenticator.withAuthenticatedUser({
      trustedContext,
      allowedStatuses: ALLOWED_STATUSES,
      handler: ({ uid }) => dispatch(input, uid)
    });
  }

  return { main };
}

function makeBehaviorContext(at) {
  return {
    time: at.toISOString(),
    dayOfWeek: at.getDay()
  };
}

function sourceForTask(task) {
  return task && task.created_by === 'ai_suggest' ? 'ai_suggest' : 'manual';
}

function countTaskChars(value) {
  return Array.from(value === null || value === undefined ? '' : String(value)).length;
}

/** 字符串字段服务端归一化：trim + 限长，空/非法返回 null */
function boundedTaskField(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  return Array.from(text).slice(0, max).join('');
}

async function safeWriteBehaviorLog(db, logger, data) {
  try {
    await db.collection('behavior_logs').add({ data });
    return true;
  } catch (error) {
    try {
      logger.warn('[taskCrud] behavior log write failed');
    } catch (logError) {
      // 忽略日志失败
    }
    return false;
  }
}

async function findOwnedTask(taskId, uid, db, activeOnly = true) {
  const query = { _id: taskId, uid: uid };
  if (activeOnly) query.list_closed_at = null;
  const res = await db.collection('tasks')
    .where(query)
    .limit(1)
    .get();
  return res && Array.isArray(res.data) && res.data.length ? res.data[0] : null;
}

function timeValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function validateAiReview(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const reviewId = typeof raw.reviewId === 'string' ? raw.reviewId.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(reviewId)) return null;
  if (raw.source !== 'text' && raw.source !== 'voice') return null;
  const sceneId = raw.sceneId === null || raw.sceneId === undefined
    ? null
    : (SCENES.includes(raw.sceneId) ? raw.sceneId : undefined);
  if (sceneId === undefined) return null;

  const names = ['shown', 'accepted', 'rejected', 'edited', 'manualAdded'];
  const counts = {};
  for (const name of names) {
    if (!Number.isInteger(raw[name]) || raw[name] < 0) return null;
    counts[name] = raw[name];
  }
  if (counts.shown > 15 || counts.accepted > 15 || counts.rejected > 15) return null;
  if (counts.edited > counts.accepted || counts.manualAdded > 30) return null;
  if (!Array.isArray(raw.items) || raw.items.length !== counts.shown) return null;
  if (counts.accepted + counts.rejected !== counts.shown) return null;

  const seenIndexes = new Set();
  let acceptedCount = 0;
  let rejectedCount = 0;
  let editedCount = 0;
  const items = [];
  for (const item of raw.items) {
    if (!item || typeof item !== 'object') return null;
    if (
      !Number.isInteger(item.suggestionIndex)
      || item.suggestionIndex < 0
      || item.suggestionIndex > 14
      || seenIndexes.has(item.suggestionIndex)
    ) {
      return null;
    }
    seenIndexes.add(item.suggestionIndex);
    if (!['accepted', 'accepted_edited', 'rejected'].includes(item.outcome)) return null;
    const itemScene = item.sceneId === null || item.sceneId === undefined
      ? null
      : (SCENES.includes(item.sceneId) ? item.sceneId : undefined);
    if (itemScene === undefined) return null;
    const iconName = item.iconName === null || item.iconName === undefined
      ? null
      : (typeof item.iconName === 'string' && /^[a-z0-9-]{1,40}$/.test(item.iconName)
        ? item.iconName
        : undefined);
    if (iconName === undefined || typeof item.hasTime !== 'boolean') return null;
    if (item.outcome === 'rejected') {
      rejectedCount += 1;
    } else {
      acceptedCount += 1;
      if (item.outcome === 'accepted_edited') editedCount += 1;
    }
    items.push({
      suggestion_index: item.suggestionIndex,
      outcome: item.outcome,
      scene_id: itemScene,
      icon_name: iconName,
      has_time: item.hasTime
    });
  }
  if (
    acceptedCount !== counts.accepted
    || rejectedCount !== counts.rejected
    || editedCount !== counts.edited
  ) {
    return null;
  }

  return {
    reviewId,
    source: raw.source,
    sceneId,
    counts,
    items
  };
}

async function recordTaskSkip(event, uid, db, now, logger) {
  const taskId = event && event.taskId;
  if (!taskId) return { success: false, error: '缺少必填参数: taskId' };
  const task = await findOwnedTask(taskId, uid, db, false);
  if (!task) return { success: false, error: '任务不存在或无权操作' };

  const at = now();
  const written = await safeWriteBehaviorLog(db, logger, {
    task_id: taskId,
    scene_id: SCENES.includes(task.scene_id) ? task.scene_id : null,
    action: 'skip',
    source: sourceForTask(task),
    context: makeBehaviorContext(at),
    created_at: at,
    uid
  });
  if (!written) return { success: false, error: '行为记录失败', retryable: true };
  return { success: true };
}

async function recordAiReview(event, uid, db, now, logger) {
  const review = validateAiReview(event && event.review);
  if (!review) return { success: false, error: '行为记录参数无效' };

  const at = now();
  const digest = crypto.createHash('sha256')
    .update(`jott-ai-review\u0000${uid}\u0000${review.reviewId}`)
    .digest('hex')
    .slice(0, 32);
  const id = `ar_${digest}`;
  try {
    await db.collection('behavior_logs').doc(id).set({
      data: {
        kind: 'ai_review',
        review_id: review.reviewId,
        task_id: null,
        scene_id: review.sceneId,
        action: 'ai_review',
        source: 'ai_suggest',
        review_source: review.source,
        counts: {
          shown: review.counts.shown,
          accepted: review.counts.accepted,
          rejected: review.counts.rejected,
          edited: review.counts.edited,
          manual_added: review.counts.manualAdded
        },
        items: review.items,
        context: makeBehaviorContext(at),
        created_at: at,
        uid
      }
    });
    return { success: true };
  } catch (error) {
    try {
      logger.warn('[taskCrud] ai review write failed');
    } catch (logError) {}
    return { success: false, error: '行为记录失败', retryable: true };
  }
}

/**
 * 查找某场景当前进行中的清单 id
 *
 * 一个场景同时最多一个进行中的清单。这里按创建时间取最新的一条，
 * 兼容历史数据里可能出现的异常情况。
 *
 * @param {string} sceneId
 * @param {string} uid
 * @param {object} db
 * @returns {string|null}
 */
async function findActiveListId(sceneId, uid, db) {
  const res = await db.collection('tasks')
    .where({
      scene_id: sceneId,
      list_closed_at: null,
      list_id: db.command.neq(null),
      uid: uid
    })
    .orderBy('created_at', 'desc')
    .limit(1)
    .get();

  return res.data.length ? res.data[0].list_id : null;
}

/**
 * 批量添加待办事项
 *
 * 场景任务会自动挂到该场景「进行中的清单」：
 *   - 客户端带了 list_id → 直接用
 *   - 没带 → 查当前进行中清单；没有则新建一个 list_id
 * 同一批次内同场景复用同一个 list_id。
 *
 * @param {Array} tasks - 每项包含 content, icon_name, emoji, remind_at, scene_id, list_id, created_by
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success, insertedIds, count }
 */
async function batchAdd(tasks, uid, db, now, logger) {
  if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
    return { success: true, insertedIds: [], count: 0 };
  }

  // 先整体校验并归一化，任一单条超长时整批拒绝，避免部分写入后报错的半成功状态
  const cleaned = [];
  for (const raw of tasks) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }

    const content = typeof raw.content === 'string' ? raw.content.trim() : '';
    if (!content) continue;
    if (countTaskChars(content) > MAX_TASK_CONTENT_CHARS) {
      return {
        success: false,
        code: 'TASK_CONTENT_TOO_LONG',
        error: `单条待办内容不能超过 ${MAX_TASK_CONTENT_CHARS} 字`,
        insertedIds: [],
        count: 0
      };
    }

    cleaned.push({
      content,
      icon_name: boundedTaskField(raw.icon_name, MAX_TASK_ICON_CHARS),
      emoji: boundedTaskField(raw.emoji, MAX_TASK_EMOJI_CHARS),
      scene_id: SCENES.includes(raw.scene_id) ? raw.scene_id : null,
      list_id: typeof raw.list_id === 'string' && raw.list_id ? raw.list_id : null,
      remind_at: parseRemindAt(raw.remind_at),
      created_by: raw.created_by === 'ai_suggest' ? 'ai_suggest' : 'user'
    });
  }

  if (cleaned.length === 0) {
    return { success: true, insertedIds: [], count: 0 };
  }

  const at = now();
  const sceneListCache = new Map(); // sceneId → listId，同批次复用
  const insertedIds = [];

  for (const task of cleaned) {
    const sceneId = task.scene_id;

    let listId = null;
    if (sceneId) {
      listId = task.list_id
        || sceneListCache.get(sceneId)
        || await findActiveListId(sceneId, uid, db)
        || makeListId(at);

      sceneListCache.set(sceneId, listId);
    }

    const res = await db.collection('tasks').add({
      data: {
        content: task.content,
        icon_name: task.icon_name,
        emoji: task.emoji,
        scene_id: sceneId,
        list_id: listId,
        status: 'pending',
        remind_at: task.remind_at,
        created_by: task.created_by,
        created_at: at,
        completed_at: null,
        list_closed_at: null,
        uid: uid
      }
    });

    insertedIds.push(res._id);

    // 记录行为日志（只记行为，不存内容原文；失败不阻断任务入库）
    await safeWriteBehaviorLog(db, logger || console, {
      task_id: res._id,
      scene_id: sceneId,
      action: 'add',
      source: task.created_by === 'ai_suggest' ? 'ai_suggest' : 'manual',
      context: makeBehaviorContext(at),
      created_at: at,
      uid: uid
    });
  }

  return { success: true, insertedIds, count: insertedIds.length };
}

/**
 * 按场景获取进行中清单的全部任务
 *
 * 返回 pending + done。展示顺序（pending 优先、按时间/创建排序）由前端负责，
 * 这里只保证 created_at 升序，给前端一个确定的基底。
 *
 * 若数据异常出现多个进行中清单，取创建时间最新的一个并忽略其余。
 *
 * @param {string} sceneId
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success, listId, tasks, pendingCount, doneCount, totalCount, aiCount }
 */
async function getByScene(sceneId, uid, db) {
  // sceneId 可以是 null（零散待办），但不能是 undefined
  if (sceneId === undefined) {
    return { success: false, error: '缺少必填参数: sceneId' };
  }

  const res = await db.collection('tasks')
    .where({
      scene_id: sceneId,
      list_closed_at: null,
      list_id: db.command.neq(null),
      uid: uid
    })
    .orderBy('created_at', 'asc')
    .get();

  let tasks = res.data;

  // 防御：正常不应出现多个进行中清单
  const listIds = [...new Set(tasks.map(t => t.list_id).filter(Boolean))];
  let listId = null;

  if (listIds.length > 1) {
    const latest = tasks.reduce((a, b) =>
      new Date(a.created_at) >= new Date(b.created_at) ? a : b
    );
    listId = latest.list_id;
    tasks = tasks.filter(t => t.list_id === listId);
    console.warn('[taskCrud] 场景存在多个进行中清单', {
      sceneId,
      listIds,
      picked: listId
    });
  } else {
    listId = listIds[0] || null;
  }

  const pendingCount = tasks.filter(t => t.status === 'pending').length;
  const doneCount = tasks.filter(t => t.status === 'done').length;

  return {
    success: true,
    listId,
    tasks,
    pendingCount,
    doneCount,
    totalCount: tasks.length,
    aiCount: tasks.filter(t => t.created_by === 'ai_suggest').length
  };
}

/**
 * 完成 / 恢复一个待办（纯状态翻转）
 *
 * 不写删除标记：done 只是变暗并进入「已完成」折叠区，随时可恢复。
 * 已关闭的清单不允许再修改。
 *
 * @param {string} taskId
 * @param {'pending'|'done'} status
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success, status } | { success:false, error }
 */
async function toggleTask(taskId, status, uid, db, now, logger) {
  if (!taskId) {
    return { success: false, error: '缺少必填参数: taskId' };
  }

  if (status !== 'pending' && status !== 'done') {
    return { success: false, error: 'status 只能是 pending 或 done' };
  }

  const existing = await findOwnedTask(taskId, uid, db, true);
  if (!existing) {
    return { success: false, error: '任务不存在、已关闭或无权操作' };
  }

  const at = now();
  const res = await db.collection('tasks')
    .where({
      _id: taskId,
      uid: uid,
      list_closed_at: null
    })
    .update({
      data: {
        status,
        completed_at: status === 'done' ? at : null
      }
    });

  if (res.stats.updated === 0) {
    return { success: false, error: '任务不存在、已关闭或无权操作' };
  }

  // 记录行为：完成 / 恢复都是 AI 阶段二的重要信号
  await safeWriteBehaviorLog(db, logger || console, {
    task_id: taskId,
    action: status === 'done' ? 'done' : 'restore',
    source: sourceForTask(existing),
    context: makeBehaviorContext(at),
    created_at: at,
    uid: uid
  });

  return { success: true, status };
}

/**
 * 修改待办内容 / 提醒时间（F6）
 *
 * @param {{ taskId: string, content: string, remindAt?: string|null }} event
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success } | { success:false, error }
 */
async function updateTask(event, uid, db, now, logger) {
  const { taskId, content, remindAt } = event;

  if (!taskId) {
    return { success: false, error: '缺少必填参数: taskId' };
  }

  const text = typeof content === 'string' ? content.trim() : '';
  if (!text) {
    return { success: false, error: '内容不能为空' };
  }
  if (text.length > 500) {
    return { success: false, error: '内容不能超过 500 字' };
  }

  let remind = null;
  if (remindAt) {
    remind = parseRemindAt(remindAt);
    if (!remind) {
      return { success: false, error: '提醒时间非法' };
    }
  }

  const existing = await findOwnedTask(taskId, uid, db, true);
  if (!existing) {
    return { success: false, error: '任务不存在、已关闭或无权操作' };
  }

  const changedFields = [];
  if (existing.content !== text) changedFields.push('content');
  if (timeValue(existing.remind_at) !== timeValue(remind)) changedFields.push('remind_at');

  const res = await db.collection('tasks')
    .where({
      _id: taskId,
      uid: uid,
      list_closed_at: null,
    })
    .update({
      data: {
        content: text,
        remind_at: remind,
      },
    });

  if (res.stats.updated === 0) {
    return { success: false, error: '任务不存在、已关闭或无权操作' };
  }

  if (changedFields.length > 0) {
    const at = now();
    await safeWriteBehaviorLog(db, logger || console, {
      task_id: taskId,
      action: 'edit',
      source: sourceForTask(existing),
      changed_fields: changedFields,
      context: makeBehaviorContext(at),
      created_at: at,
      uid: uid,
    });
  }

  return { success: true };
}

/**
 * 硬删除待办（F6）
 *
 * 只删除进行中的任务；已关闭/无权返回错误。不做回收站。
 *
 * @param {{ taskId: string }} event
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success, removed } | { success:false, error }
 */
async function deleteTask(event, uid, db, now, logger) {
  const { taskId } = event;

  if (!taskId) {
    return { success: false, error: '缺少必填参数: taskId' };
  }

  const existing = await findOwnedTask(taskId, uid, db, true);
  if (!existing) {
    return { success: false, error: '任务不存在、已关闭或无权操作' };
  }

  const res = await db.collection('tasks')
    .where({
      _id: taskId,
      uid: uid,
      list_closed_at: null,
    })
    .remove();

  if (!res.stats.removed) {
    return { success: false, error: '任务不存在、已关闭或无权操作' };
  }

  const at = now();
  await safeWriteBehaviorLog(db, logger || console, {
    task_id: taskId,
    action: 'delete',
    source: sourceForTask(existing),
    context: makeBehaviorContext(at),
    created_at: at,
    uid: uid,
  });

  return { success: true, removed: res.stats.removed };
}

/**
 * 关闭一轮清单
 *
 * 关闭后该轮任务不再出现在场景清单里，但保留在数据库中供历史记录使用。
 * 服务端会拒绝关闭仍有未完成项的清单；关闭动作只作用于已完成任务，
 * 从而在机制上保证"已关闭清单里不可能存在未完成项"：
 * 即使 toggleTask 恰好在 count 与 update 之间把任务恢复为 pending，
 * 该任务也不会被关闭，由下一轮 closeList 收口。
 *
 * @param {string} listId
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success, closedCount } | { success:false, error, pendingCount }
 */
async function closeList(listId, uid, db, now) {
  if (!listId) {
    return { success: false, error: '缺少必填参数: listId' };
  }

  const pendingRes = await db.collection('tasks')
    .where({
      list_id: listId,
      status: 'pending',
      list_closed_at: null,
      uid: uid
    })
    .count();

  if (pendingRes.total > 0) {
    return {
      success: false,
      error: '还有未完成项',
      pendingCount: pendingRes.total
    };
  }

  const res = await db.collection('tasks')
    .where({
      list_id: listId,
      status: 'done',
      list_closed_at: null,
      uid: uid
    })
    .update({
      data: {
        list_closed_at: now()
      }
    });

  return { success: true, closedCount: res.stats.updated };
}

/**
 * 获取当前用户最近 N 条待办事项
 *
 * 只返回进行中清单里的 pending 任务，按创建时间降序。
 *
 * @param {number} limit
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success, tasks }
 */
async function getRecentTasks(limit, uid, db) {
  const safeLimit = Math.min(Math.max(1, limit), 50);

  const tasks = await db.collection('tasks')
    .where({
      status: 'pending',
      list_closed_at: null,
      uid: uid
    })
    .orderBy('created_at', 'desc')
    .limit(safeLimit)
    .get();

  return { success: true, tasks: tasks.data };
}

/**
 * 全部待办：进行中清单的 pending + 今天完成的 done（含零散待办）
 *
 * - 不按 list_id 过滤：零散任务的 list_id 为 null，也要进来
 * - todayStart 由客户端按设备本地时区传入（ISO 字符串带偏移），避免服务器时区错位
 * - 分页：skip + limit；云数据库单次 get 上限 100
 *
 * @param {{ limit?: number, skip?: number, todayStart: string }} event
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success, tasks, hasMore, todayDoneCount }
 */
async function getAllTasks(event, uid, db) {
  const { limit = 100, skip = 0, todayStart } = event;

  const today = new Date(todayStart);
  if (!todayStart || isNaN(today.getTime())) {
    return { success: false, error: '缺少或非法参数: todayStart' };
  }

  const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 100);
  const safeSkip = Math.max(0, Number(skip) || 0);

  const res = await db.collection('tasks')
    .where(db.command.or([
      {
        uid: uid,
        list_closed_at: null,
        status: 'pending',
      },
      {
        uid: uid,
        list_closed_at: null,
        status: 'done',
        completed_at: db.command.gte(today),
      },
    ]))
    .orderBy('created_at', 'desc')
    .skip(safeSkip)
    .limit(safeLimit)
    .get();

  const doneRes = await db.collection('tasks')
    .where({
      uid: uid,
      list_closed_at: null,
      status: 'done',
      completed_at: db.command.gte(today),
    })
    .count();

  return {
    success: true,
    tasks: res.data,
    hasMore: res.data.length === safeLimit,
    todayDoneCount: doneRes.total,
  };
}

/**
 * 历史记录：只返回完成满 7 个 UTC+8 自然日的任务。
 *
 * 不依赖清单是否关闭；任务撤销完成或删除后自然不再出现在查询结果。
 *
 * @param {{limit?: number, skip?: number}} event
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success, records, hasMore, nextSkip, counts }
 */
async function getHistory(event, uid, db, now) {
  const { limit, skip } = history.safePagination(event);
  const window = history.historyWindow(now());

  const res = await db.collection('tasks')
    .where({
      uid: uid,
      status: 'done',
      completed_at: db.command.lte(window.cutoff),
    })
    .orderBy('completed_at', 'desc')
    .skip(skip)
    .limit(limit)
    .get();

  const records = (res.data || [])
    .map(history.projectRecord)
    .filter(Boolean);

  const counts = skip === 0
    ? await getHistoryCounts(window, uid, db)
    : null;

  return {
    success: true,
    records,
    hasMore: records.length === limit,
    nextSkip: skip + records.length,
    counts,
  };
}

/**
 * 首屏分组计数。失败时返回 null，不影响记录本身。
 */
async function getHistoryCounts(window, uid, db) {
  try {
    const currentMonth = db.collection('tasks')
      .where({
        uid: uid,
        status: 'done',
        completed_at: db.command.gte(window.currentMonthStart).and(db.command.lte(window.cutoff)),
      })
      .count();

    const previousMonth = db.collection('tasks')
      .where({
        uid: uid,
        status: 'done',
        completed_at: db.command.gte(window.previousMonthStart).and(db.command.lt(window.currentMonthStart)),
      })
      .count();

    const earlier = db.collection('tasks')
      .where({
        uid: uid,
        status: 'done',
        completed_at: db.command.lt(window.previousMonthStart),
      })
      .count();

    const [currentRes, previousRes, earlierRes] = await Promise.all([
      currentMonth,
      previousMonth,
      earlier,
    ]);

    return {
      currentMonth: currentRes.total,
      previousMonth: previousRes.total,
      earlier: earlierRes.total,
    };
  } catch (err) {
    console.warn('[taskCrud] getHistoryCounts 失败:', err);
    return null;
  }
}

/**
 * 「我的」页资料卡统计（F7）
 *
 * 只读：总任务数 + 最早一条任务的创建时间。
 * 不做用户体系，仍按 uid 隔离。
 *
 * @param {string} uid
 * @param {object} db
 * @returns {object} { success, totalCount, firstCreatedAt }
 */
async function getProfileStats(uid, db) {
  const totalRes = await db.collection('tasks')
    .where({ uid: uid })
    .count();

  const firstRes = await db.collection('tasks')
    .where({ uid: uid })
    .orderBy('created_at', 'asc')
    .limit(1)
    .get();

  return {
    success: true,
    totalCount: totalRes.total,
    firstCreatedAt: firstRes.data.length ? firstRes.data[0].created_at : null,
  };
}

/**
 * 批量查询场景状态
 *
 * 对每个场景返回：是否存在进行中清单、未完成数、进行中任务总数。
 * 首页用它决定显示「空 / N项待确认 / ✅」以及点击跳转。
 *
 * @param {Array<string>} sceneIds
 * @param {string} uid
 * @param {object} db
 * @returns {object} {
 *   success,
 *   scenes: [{ sceneId, hasActiveList, pendingCount, totalCount }],
 *   totalPending
 * }
 */
async function getSceneStatus(sceneIds, uid, db) {
  if (!sceneIds || !Array.isArray(sceneIds) || sceneIds.length === 0) {
    return { success: true, scenes: [] };
  }

  const scenes = await Promise.all(sceneIds.map(async (sceneId) => {
    const base = {
      scene_id: sceneId,
      list_closed_at: null,
      list_id: db.command.neq(null),
      uid: uid
    };

    const [activeRes, pendingRes] = await Promise.all([
      db.collection('tasks').where(base).count(),
      db.collection('tasks').where({ ...base, status: 'pending' }).count(),
    ]);

    return {
      sceneId,
      hasActiveList: activeRes.total > 0,
      pendingCount: pendingRes.total,
      totalCount: activeRes.total
    };
  }));

  // 首页「全部」必须和全部待办页使用同一口径：包含无场景归属的零散待办。
  const pendingTotalRes = await db.collection('tasks')
    .where({
      status: 'pending',
      list_closed_at: null,
      uid: uid
    })
    .count();

  return {
    success: true,
    scenes,
    totalPending: pendingTotalRes.total
  };
}

module.exports = {
  ALLOWED_STATUSES,
  createTaskCrud
};
