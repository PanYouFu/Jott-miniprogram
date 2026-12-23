'use strict';

async function invoke(name, data) {
  const {result} = await wx.cloud.callFunction({name,data});
  if (!result || !result.success || !result.data) {
    const error = new Error(result && result.error || '暂时无法连接，请重试');
    error.code = result && result.code || 'INVALID_RESPONSE';
    error.retryable = !result || Boolean(result.retryable);
    throw error;
  }
  return result.data;
}

async function task(action, fields = {}) {
  try {
    return await invoke('taskCrud',{...fields,action});
  } catch (err) {
    if (['getHomeView','getSceneView','getScenes'].includes(action) && err?.code !== 'CONFLICT') {
      console.warn('[Jott] 首页读取失败', action, err?.code || err?.errCode || 'CALL_FAILED');
    }
    throw err;
  }
}

module.exports = {task,invoke};
