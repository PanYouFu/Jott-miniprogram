const cloud = require('wx-server-sdk');
const { parseRemindAt } = require('./time');
const history = require('./history');

// 初始化云开发环境
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

/**
 * Jott 待办事项统一 CRUD 云函数
 *
 * 通过 action 参数区分操作类型，支持以下操作：
 *   - batchAdd       批量添加待办事项（自动解析所属清单）
 *   - getByScene     按场景获取进行中清单的全部任务
 *   - toggleTask     完成 / 恢复单个待办（纯状态翻转）
 *   - closeList      关闭一轮清单（全部完成后）
 *   - getRecentTasks 获取最近 N 条待办
 *   - getSceneStatus 批量查询场景状态（有无进行中清单 + 待办数）
 *
 * 设计原则：
 *   1. 所有查询均使用 _openid 做数据隔离，每个用户只能操作自己的数据
 *   2. 清单（list_id）是一轮任务；关闭后写入 list_closed_at，任务保留供历史使用
 *   3. 完成 ≠ 删除：toggleTask 只改 status / completed_at，不写删除标记
 *   4. 删除是硬删除，F4 不提供入口（F6 再加 deleteTask）
 *   5. 写操作记录 behavior_logs，用于后续 AI 习惯挖掘（Phase 2）
 */

const SCENES = ['goout', 'work', 'shop'];

/** 生成一轮清单的 id */
const makeListId = () => `l_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

exports.main = async (event) => {
  const { action } = event;
  const wxContext = cloud.getWXContext();
  const openid = wxContext.OPENID;

  // 校验 action 是否存在
  if (!action) {
    return { success: false, error: '缺少必填参数: action' };
  }

  switch (action) {
    case 'batchAdd':
      return await batchAdd(event.tasks, openid, db);
    case 'getByScene':
      return await getByScene(event.sceneId, openid, db);
    case 'toggleTask':
      return await toggleTask(event.taskId, event.status, openid, db);
    case 'updateTask':
      return await updateTask(event, openid, db);
    case 'deleteTask':
      return await deleteTask(event, openid, db);
    case 'closeList':
      return await closeList(event.listId, openid, db);
    case 'getRecentTasks':
      return await getRecentTasks(event.limit || 3, openid, db);
    case 'getAllTasks':
      return await getAllTasks(event, openid, db);
    case 'getHistory':
      return await getHistory(event, openid, db);
    case 'getProfileStats':
      return await getProfileStats(openid, db);
    case 'getSceneStatus':
      return await getSceneStatus(event.sceneIds, openid, db);
    default:
      return { success: false, error: `未知的 action: ${action}` };
  }
};

/**
 * 查找某场景当前进行中的清单 id
 *
 * 一个场景同时最多一个进行中的清单。这里按创建时间取最新的一条，
 * 兼容历史数据里可能出现的异常情况。
 *
 * @param {string} sceneId
 * @param {string} openid
 * @param {object} db
 * @returns {string|null}
 */
async function findActiveListId(sceneId, openid, db) {
  const res = await db.collection('tasks')
    .where({
      scene_id: sceneId,
      list_closed_at: null,
      list_id: _.neq(null),
      _openid: openid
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
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success, insertedIds, count }
 */
async function batchAdd(tasks, openid, db) {
  if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
    return { success: true, insertedIds: [], count: 0 };
  }

  const sceneListCache = new Map(); // sceneId → listId，同批次复用
  const insertedIds = [];

  for (const task of tasks) {
    // 跳过空内容
    if (!task.content) {
      continue;
    }

    // 只接受预设场景 id；其余一律视为零散待办
    const sceneId = SCENES.includes(task.scene_id) ? task.scene_id : null;

    let listId = null;
    if (sceneId) {
      listId = task.list_id
        || sceneListCache.get(sceneId)
        || await findActiveListId(sceneId, openid, db)
        || makeListId();

      sceneListCache.set(sceneId, listId);
    }

    const res = await db.collection('tasks').add({
      data: {
        content: task.content,
        icon_name: task.icon_name || null,
        emoji: task.emoji || null,
        scene_id: sceneId,
        list_id: listId,
        status: 'pending',
        remind_at: parseRemindAt(task.remind_at),
        created_by: task.created_by || 'user',
        created_at: new Date(),
        completed_at: null,
        list_closed_at: null,
        _openid: openid
      }
    });

    insertedIds.push(res._id);

    // 记录行为日志（只记行为，不存内容原文）
    await db.collection('behavior_logs').add({
      data: {
        task_id: res._id,
        scene_id: sceneId,
        action: 'add',
        source: task.created_by === 'ai_suggest' ? 'ai_suggest' : 'manual',
        context: {
          time: new Date().toISOString(),
          dayOfWeek: new Date().getDay()
        },
        created_at: new Date(),
        _openid: openid
      }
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
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success, listId, tasks, pendingCount, doneCount, totalCount, aiCount }
 */
async function getByScene(sceneId, openid, db) {
  // sceneId 可以是 null（零散待办），但不能是 undefined
  if (sceneId === undefined) {
    return { success: false, error: '缺少必填参数: sceneId' };
  }

  const res = await db.collection('tasks')
    .where({
      scene_id: sceneId,
      list_closed_at: null,
      list_id: _.neq(null),
      _openid: openid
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
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success, status } | { success:false, error }
 */
async function toggleTask(taskId, status, openid, db) {
  if (!taskId) {
    return { success: false, error: '缺少必填参数: taskId' };
  }

  if (status !== 'pending' && status !== 'done') {
    return { success: false, error: 'status 只能是 pending 或 done' };
  }

  const res = await db.collection('tasks')
    .where({
      _id: taskId,
      _openid: openid,
      list_closed_at: null
    })
    .update({
      data: {
        status,
        completed_at: status === 'done' ? new Date() : null
      }
    });

  if (res.stats.updated === 0) {
    return { success: false, error: '任务不存在、已关闭或无权操作' };
  }

  // 记录行为：完成 / 恢复都是 AI 阶段二的重要信号
  await db.collection('behavior_logs').add({
    data: {
      task_id: taskId,
      action: status === 'done' ? 'done' : 'restore',
      source: 'manual',
      context: {
        time: new Date().toISOString(),
        dayOfWeek: new Date().getDay()
      },
      created_at: new Date(),
      _openid: openid
    }
  });

  return { success: true, status };
}

/**
 * 修改待办内容 / 提醒时间（F6）
 *
 * @param {{ taskId: string, content: string, remindAt?: string|null }} event
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success } | { success:false, error }
 */
async function updateTask(event, openid, db) {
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

  const res = await db.collection('tasks')
    .where({
      _id: taskId,
      _openid: openid,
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

  await db.collection('behavior_logs').add({
    data: {
      task_id: taskId,
      action: 'edit',
      source: 'manual',
      context: {
        time: new Date().toISOString(),
        dayOfWeek: new Date().getDay(),
      },
      created_at: new Date(),
      _openid: openid,
    },
  });

  return { success: true };
}

/**
 * 硬删除待办（F6）
 *
 * 只删除进行中的任务；已关闭/无权返回错误。不做回收站。
 *
 * @param {{ taskId: string }} event
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success, removed } | { success:false, error }
 */
async function deleteTask(event, openid, db) {
  const { taskId } = event;

  if (!taskId) {
    return { success: false, error: '缺少必填参数: taskId' };
  }

  const res = await db.collection('tasks')
    .where({
      _id: taskId,
      _openid: openid,
      list_closed_at: null,
    })
    .remove();

  if (!res.stats.removed) {
    return { success: false, error: '任务不存在、已关闭或无权操作' };
  }

  await db.collection('behavior_logs').add({
    data: {
      task_id: taskId,
      action: 'delete',
      source: 'manual',
      context: {
        time: new Date().toISOString(),
        dayOfWeek: new Date().getDay(),
      },
      created_at: new Date(),
      _openid: openid,
    },
  });

  return { success: true, removed: res.stats.removed };
}

/**
 * 关闭一轮清单
 *
 * 关闭后该轮任务不再出现在场景清单里，但保留在数据库中供历史记录使用。
 * 服务端会拒绝关闭仍有未完成项的清单，避免与最后一次 toggleTask 竞态。
 *
 * @param {string} listId
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success, closedCount } | { success:false, error, pendingCount }
 */
async function closeList(listId, openid, db) {
  if (!listId) {
    return { success: false, error: '缺少必填参数: listId' };
  }

  const pendingRes = await db.collection('tasks')
    .where({
      list_id: listId,
      status: 'pending',
      list_closed_at: null,
      _openid: openid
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
      list_closed_at: null,
      _openid: openid
    })
    .update({
      data: {
        list_closed_at: new Date()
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
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success, tasks }
 */
async function getRecentTasks(limit, openid, db) {
  const safeLimit = Math.min(Math.max(1, limit), 50);

  const tasks = await db.collection('tasks')
    .where({
      status: 'pending',
      list_closed_at: null,
      _openid: openid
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
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success, tasks, hasMore, todayDoneCount }
 */
async function getAllTasks(event, openid, db) {
  const { limit = 100, skip = 0, todayStart } = event;

  const today = new Date(todayStart);
  if (!todayStart || isNaN(today.getTime())) {
    return { success: false, error: '缺少或非法参数: todayStart' };
  }

  const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 100);
  const safeSkip = Math.max(0, Number(skip) || 0);

  const res = await db.collection('tasks')
    .where(_.or([
      {
        _openid: openid,
        list_closed_at: null,
        status: 'pending',
      },
      {
        _openid: openid,
        list_closed_at: null,
        status: 'done',
        completed_at: _.gte(today),
      },
    ]))
    .orderBy('created_at', 'desc')
    .skip(safeSkip)
    .limit(safeLimit)
    .get();

  const doneRes = await db.collection('tasks')
    .where({
      _openid: openid,
      list_closed_at: null,
      status: 'done',
      completed_at: _.gte(today),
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
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success, records, hasMore, nextSkip, counts }
 */
async function getHistory(event, openid, db) {
  const { limit, skip } = history.safePagination(event);
  const window = history.historyWindow();

  const res = await db.collection('tasks')
    .where({
      _openid: openid,
      status: 'done',
      completed_at: _.lte(window.cutoff),
    })
    .orderBy('completed_at', 'desc')
    .skip(skip)
    .limit(limit)
    .get();

  const records = (res.data || [])
    .map(history.projectRecord)
    .filter(Boolean);

  const counts = skip === 0
    ? await getHistoryCounts(window, openid, db)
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
async function getHistoryCounts(window, openid, db) {
  try {
    const currentMonth = db.collection('tasks')
      .where({
        _openid: openid,
        status: 'done',
        completed_at: _.gte(window.currentMonthStart).and(_.lte(window.cutoff)),
      })
      .count();

    const previousMonth = db.collection('tasks')
      .where({
        _openid: openid,
        status: 'done',
        completed_at: _.gte(window.previousMonthStart).and(_.lt(window.currentMonthStart)),
      })
      .count();

    const earlier = db.collection('tasks')
      .where({
        _openid: openid,
        status: 'done',
        completed_at: _.lt(window.previousMonthStart),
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
 * 不做用户体系，仍按 _openid 隔离。
 *
 * @param {string} openid
 * @param {object} db
 * @returns {object} { success, totalCount, firstCreatedAt }
 */
async function getProfileStats(openid, db) {
  const totalRes = await db.collection('tasks')
    .where({ _openid: openid })
    .count();

  const firstRes = await db.collection('tasks')
    .where({ _openid: openid })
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
 * @param {string} openid
 * @param {object} db
 * @returns {object} {
 *   success,
 *   scenes: [{ sceneId, hasActiveList, pendingCount, totalCount }],
 *   totalPending
 * }
 */
async function getSceneStatus(sceneIds, openid, db) {
  if (!sceneIds || !Array.isArray(sceneIds) || sceneIds.length === 0) {
    return { success: true, scenes: [] };
  }

  const scenes = [];

  for (const sceneId of sceneIds) {
    const base = {
      scene_id: sceneId,
      list_closed_at: null,
      list_id: _.neq(null),
      _openid: openid
    };

    const activeRes = await db.collection('tasks')
      .where(base)
      .count();

    const pendingRes = await db.collection('tasks')
      .where({ ...base, status: 'pending' })
      .count();

    scenes.push({
      sceneId,
      hasActiveList: activeRes.total > 0,
      pendingCount: pendingRes.total,
      totalCount: activeRes.total
    });
  }

  // 首页「全部」必须和全部待办页使用同一口径：包含无场景归属的零散待办。
  const pendingTotalRes = await db.collection('tasks')
    .where({
      status: 'pending',
      list_closed_at: null,
      _openid: openid
    })
    .count();

  return {
    success: true,
    scenes,
    totalPending: pendingTotalRes.total
  };
}
