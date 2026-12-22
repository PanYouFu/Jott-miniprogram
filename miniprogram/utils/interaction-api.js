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

function task(action, fields = {}) {
  return invoke('taskCrud',{...fields,action});
}

module.exports = {task,invoke};
