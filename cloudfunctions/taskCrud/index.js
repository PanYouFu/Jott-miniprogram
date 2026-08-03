const cloud = require('wx-server-sdk');

// 初始化云开发环境
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

/**
 * Jott 待办事项统一 CRUD 云函数
 *
 * 通过 action 参数区分操作类型，支持以下操作：
 *   - batchAdd       批量添加待办事项
 *   - getByScene     按场景获取待办列表
 *   - completeTask   完成（软删除）单个待办
 *   - getRecentTasks 获取最近 N 条待办
 *   - getSceneStatus 批量查询场景状态（待办数 + 是否有历史记录）
 *
 * 设计原则：
 *   1. 所有查询均使用 _openid 做数据隔离，每个用户只能操作自己的数据
 *   2. 采用软删除模式：完成时写入 status='done' 和 deleted_at 时间戳，不做物理删除
 *   3. 每次写操作（新增、完成）均记录 behavior_logs，用于后续 AI 习惯挖掘（Phase 2）
 */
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
    case 'completeTask':
      return await completeTask(event.taskId, openid, db);
    case 'getRecentTasks':
      return await getRecentTasks(event.limit || 3, openid, db);
    case 'getSceneStatus':
      return await getSceneStatus(event.sceneIds, openid, db);
    default:
      return { success: false, error: `未知的 action: ${action}` };
  }
};

/**
 * 批量添加待办事项
 *
 * @param {Array} tasks - 待办列表，每项包含 content, remind_at, scene_id, created_by
 * @param {string} openid - 当前用户的微信 openid
 * @param {object} db - 云数据库实例
 * @returns {object} { success, insertedIds, count }
 *
 * 输入示例:
 *   tasks: [
 *     {
 *       content: "取快递",
 *       remind_at: "2026-07-31T15:00:00.000Z",
 *       scene_id: null,
 *       created_by: "user"
 *     }
 *   ]
 */
async function batchAdd(tasks, openid, db) {
  // 边界处理：空数组直接返回成功
  if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
    return { success: true, insertedIds: [], count: 0 };
  }

  const insertedIds = [];

  for (const task of tasks) {
    // 跳过 content 为空的任务
    if (!task.content) {
      continue;
    }

    // 写入 tasks 集合
    const res = await db.collection('tasks').add({
      data: {
        content: task.content,
        scene_id: task.scene_id || null,
        status: 'pending',
        remind_at: task.remind_at ? new Date(task.remind_at) : null,
        created_by: task.created_by || 'user',
        deleted_at: null,
        created_at: new Date(),
        _openid: openid
      }
    });

    insertedIds.push(res._id);

    // 记录行为日志，用于后续 AI 习惯挖掘（Phase 2）
    // behavior_logs 记录操作类型、来源（手动/AI 建议）、上下文信息
    await db.collection('behavior_logs').add({
      data: {
        task_id: res._id,
        scene_id: task.scene_id || null,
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
 * 按场景获取待办列表
 *
 * 仅返回当前场景下 status='pending' 且未软删除的任务，
 * 按创建时间升序排列（最早创建的排前面）。
 *
 * @param {string|null} sceneId - 场景 ID，可为 null 表示无场景归属
 * @param {string} openid - 当前用户的微信 openid
 * @param {object} db - 云数据库实例
 * @returns {object} { success, tasks, pendingCount, hasHistory }
 */
async function getByScene(sceneId, openid, db) {
  // 参数校验：sceneId 可以是 null，但不能是 undefined（显式传入 null 表示查询无场景任务）
  if (sceneId === undefined) {
    return { success: false, error: '缺少必填参数: sceneId' };
  }

  // 查询当前场景的待办任务
  const tasks = await db.collection('tasks')
    .where({
      scene_id: sceneId,
      status: 'pending',
      deleted_at: null,
      _openid: openid
    })
    .orderBy('created_at', 'asc')
    .get();

  const pendingCount = tasks.data.length;

  // 检查该场景是否有历史记录（包括已完成和未完成的任务）
  const historyRes = await db.collection('tasks')
    .where({ scene_id: sceneId, _openid: openid })
    .count();

  return {
    success: true,
    tasks: tasks.data,
    pendingCount,
    hasHistory: historyRes.total > 0
  };
}

/**
 * 完成一个待办事项（软删除）
 *
 * 将任务的 status 更新为 'done'，同时写入 deleted_at 时间戳。
 * 采用软删除设计，保留 10 天恢复窗口期，到期后由定时清理函数物理删除。
 *
 * @param {string} taskId - 待办事项 ID
 * @param {string} openid - 当前用户的微信 openid
 * @param {object} db - 云数据库实例
 * @returns {object} { success }
 */
async function completeTask(taskId, openid, db) {
  // 参数校验
  if (!taskId) {
    return { success: false, error: '缺少必填参数: taskId' };
  }

  // 软删除：更新 status 和 deleted_at，同时通过 _openid 确保只能操作自己的数据
  const updateRes = await db.collection('tasks')
    .where({ _id: taskId, _openid: openid })
    .update({
      data: {
        status: 'done',
        deleted_at: new Date() // 软删除时间戳，10 天恢复窗口
      }
    });

  // 若未匹配到任何记录，说明 taskId 不存在或不属于当前用户
  if (updateRes.stats.updated === 0) {
    return { success: false, error: '未找到该任务或无权操作' };
  }

  // 记录完成操作的行为日志
  await db.collection('behavior_logs').add({
    data: {
      task_id: taskId,
      action: 'done',
      source: 'manual',
      context: {
        time: new Date().toISOString(),
        dayOfWeek: new Date().getDay()
      },
      created_at: new Date(),
      _openid: openid
    }
  });

  return { success: true };
}

/**
 * 获取当前用户最近 N 条待办事项
 *
 * 按创建时间降序，仅返回 pending 状态、未软删除的任务。
 *
 * @param {number} limit - 返回数量上限，默认 3
 * @param {string} openid - 当前用户的微信 openid
 * @param {object} db - 云数据库实例
 * @returns {object} { success, tasks }
 */
async function getRecentTasks(limit, openid, db) {
  // 参数处理：限制最大返回条数，防止一次拉取过多数据
  const safeLimit = Math.min(Math.max(1, limit), 50);

  const tasks = await db.collection('tasks')
    .where({
      status: 'pending',
      deleted_at: null,
      _openid: openid
    })
    .orderBy('created_at', 'desc')
    .limit(safeLimit)
    .get();

  return { success: true, tasks: tasks.data };
}

/**
 * 批量查询场景状态
 *
 * 对每个传入的场景 ID，返回该场景的待办数量和是否有历史记录。
 * 用于首页场景 Tab 的状态展示（如红点提示）。
 *
 * @param {Array<string>} sceneIds - 场景 ID 列表
 * @param {string} openid - 当前用户的微信 openid
 * @param {object} db - 云数据库实例
 * @returns {object} { success, scenes: [{ sceneId, pendingCount, hasHistory }] }
 *
 * 输出示例:
 *   scenes: [
 *     { sceneId: "goout", pendingCount: 0, hasHistory: true },
 *     { sceneId: "work", pendingCount: 5, hasHistory: true },
 *     { sceneId: "shop", pendingCount: 0, hasHistory: false }
 *   ]
 */
async function getSceneStatus(sceneIds, openid, db) {
  // 边界处理：空数组直接返回
  if (!sceneIds || !Array.isArray(sceneIds) || sceneIds.length === 0) {
    return { success: true, scenes: [] };
  }

  const scenes = [];

  for (const sceneId of sceneIds) {
    // 查询当前场景的待办任务数量
    const pendingRes = await db.collection('tasks')
      .where({
        scene_id: sceneId,
        status: 'pending',
        deleted_at: null,
        _openid: openid
      })
      .count();

    // 查询当前场景的任务总数（包括已完成和未完成的）
    const totalRes = await db.collection('tasks')
      .where({ scene_id: sceneId, _openid: openid })
      .count();

    scenes.push({
      sceneId,
      pendingCount: pendingRes.total,
      hasHistory: totalRes.total > 0
    });
  }

  return { success: true, scenes };
}
