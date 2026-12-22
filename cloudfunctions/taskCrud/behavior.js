'use strict';
const crypto = require('crypto');
const {scan} = require('./vendor/interaction/operations');
function makeBehaviorContext(at) {
  return {
    time: at.toISOString(),
    dayOfWeek: at.getDay()
  };
}


function validateAiReview(raw, sceneIds) {
  if (!raw || typeof raw !== 'object') return null;
  const reviewId = typeof raw.reviewId === 'string' ? raw.reviewId.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(reviewId)) return null;
  if (raw.source !== 'text' && raw.source !== 'voice') return null;
  const sceneId = raw.sceneId === null || raw.sceneId === undefined
    ? null
    : (sceneIds.includes(raw.sceneId) ? raw.sceneId : undefined);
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
      : (sceneIds.includes(item.sceneId) ? item.sceneId : undefined);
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


async function recordAiReview(event, uid, db, now, logger) {
  const review = validateAiReview(event.review, (await scan(db,"scenes",{uid})).map(s=>s._id));
  if (!review) return { success:false, code:'INVALID_ARGUMENT',retryable:false,error:'行为记录参数无效' };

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
    return { success:true,data:{} };
  } catch (error) {
    try {
      logger.warn('[taskCrud] ai review write failed');
    } catch (logError) {}
    return { success:false,code:'INTERNAL',error:'行为记录失败', retryable: true };
  }
}
async function logMutation({db,now,logger},uid,event,data) {
  const action = {commitReview:'add',completeItem:'done',restoreItem:'restore',deleteItem:'delete',updateItem:'edit'}[event.action];
  if (!action) return;
  const at = now();
  const taskIds = data.taskIds || [event.taskId];
  const origin = data.deletedSource || data.task?.created_by;
  delete data.deletedSource;
  await Promise.all(taskIds.map(async (task_id,index)=>{
    const source = event.items?.[index].created_by || origin || 'manual';
    try {
      await db.collection('behavior_logs').add({data:{uid,task_id,action,
        source:source==='ai' ? 'ai_suggest' : source,
        ...(event.patch ? {changed_fields:Object.keys(event.patch)} : {}),
        context:makeBehaviorContext(at),created_at:at}});
    } catch {
      try { logger.warn('[taskCrud] behavior log write failed'); } catch {}
    }
  }));
}
module.exports = {recordAiReview,logMutation};
