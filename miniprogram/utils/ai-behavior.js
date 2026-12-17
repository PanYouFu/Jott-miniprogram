/**
 * AI 成本反馈与第一层无原文行为事件。
 *
 * 这里只生成和提交匿名 ID、计数、分类与结果，绝不把原文或任务内容放进请求。
 */

const MAX_INPUT_CHARS = 1000;
const TRUNCATED_NOTICE = '内容较多，只整理了前 15 项，请拆分后继续';
const ITEM_TRUNCATED_NOTICE = '部分内容较长，已适当精简，请检查后添加';
const FIELD_WARNING_NOTICE = '部分时间或分类无法识别，请检查后添加';

function getLimitNotices(meta) {
  const info = meta && typeof meta === 'object' ? meta : {};
  const warnings = Array.isArray(info.warnings) ? info.warnings : [];
  const notices = [];

  const itemTruncated = warnings.includes('item_truncated');
  if (
    warnings.includes('output_truncated')
    || (info.truncated === true && !itemTruncated)
  ) {
    notices.push(TRUNCATED_NOTICE);
  }
  if (itemTruncated) notices.push(ITEM_TRUNCATED_NOTICE);
  if (warnings.includes('invalid_fields') || warnings.includes('invalid_time')) {
    notices.push(FIELD_WARNING_NOTICE);
  }
  return notices;
}

function createReviewId(nowValue, randomValue) {
  const time = Number.isFinite(Number(nowValue)) ? Number(nowValue) : Date.now();
  const random = typeof randomValue === 'function' ? randomValue() : Math.random();
  const safeRandom = Math.max(0, Math.min(0.999999999, Number(random) || 0));
  const suffix = Math.floor(safeRandom * 0x100000000).toString(16).padStart(8, '0');
  return `${Math.max(0, Math.floor(time)).toString(36)}_${suffix}`;
}

function buildAiReview(input) {
  const data = input && typeof input === 'object' ? input : {};
  const allItems = Array.isArray(data.items) ? data.items : [];
  const aiItems = allItems.filter((item) => item && item._isAiSuggestion === true).slice(0, 15);
  const manualAdded = allItems.filter((item) => item && item._isAiSuggestion !== true).length;
  let accepted = 0;
  let rejected = 0;
  let edited = 0;

  const items = aiItems.map((item, index) => {
    const isRejected = item.status === 'rejected';
    const contentChanged = String(item.content || '').trim()
      !== String(item._originalContent || '');
    const timeChanged = item.time !== item._originalTime;
    const isEdited = item._edited === true || contentChanged || timeChanged;
    if (isRejected) {
      rejected += 1;
    } else {
      accepted += 1;
      if (isEdited) edited += 1;
    }
    return {
      suggestionIndex: Number.isInteger(item._suggestionIndex) ? item._suggestionIndex : index,
      outcome: isRejected ? 'rejected' : (isEdited ? 'accepted_edited' : 'accepted'),
      sceneId: item._originalSceneId || null,
      iconName: item._originalIconName || null,
      hasTime: item._originalHasTime === true
    };
  });

  return {
    reviewId: String(data.reviewId || ''),
    source: data.source === 'voice' ? 'voice' : 'text',
    sceneId: data.sceneId || null,
    shown: aiItems.length,
    accepted,
    rejected,
    edited,
    manualAdded: Math.min(30, manualAdded),
    items
  };
}

function defaultCallFunction(request) {
  return wx.cloud.callFunction(request);
}

function callBestEffort(request, callFunction, label) {
  const invoke = typeof callFunction === 'function' ? callFunction : defaultCallFunction;
  return Promise.resolve()
    .then(() => invoke(request))
    .then((response) => {
      const ok = Boolean(response && response.result && response.result.success);
      if (!ok) console.warn(`[Jott] ${label} 记录失败`);
      return ok;
    })
    .catch(() => {
      console.warn(`[Jott] ${label} 记录失败`);
      return false;
    });
}

function recordTaskSkip(taskId, callFunction) {
  if (!taskId) return Promise.resolve(false);
  return callBestEffort({
    name: 'taskCrud',
    data: { action: 'recordTaskSkip', taskId }
  }, callFunction, 'taskSkip');
}

function recordAiReview(review, callFunction) {
  if (!review || !review.shown) return Promise.resolve(false);
  return callBestEffort({
    name: 'taskCrud',
    data: { action: 'recordAiReview', review }
  }, callFunction, 'aiReview');
}

module.exports = {
  FIELD_WARNING_NOTICE,
  ITEM_TRUNCATED_NOTICE,
  MAX_INPUT_CHARS,
  TRUNCATED_NOTICE,
  buildAiReview,
  createReviewId,
  getLimitNotices,
  recordAiReview,
  recordTaskSkip
};
