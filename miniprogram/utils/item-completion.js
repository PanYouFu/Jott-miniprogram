'use strict';
const api = require('./interaction-api');
const {newRequestId} = require('./capture-draft');

const idle = {undoVisible:false,undoTaskId:'',undoCompletionId:'',undoText:'',undoBusy:false};
function completionData() { return {...idle,completing:{}}; }

// 每页一个实例。切换视图沿用当前实例，离页后迟到的成功响应只确认、不再弹条。
function createCompletion(page, currentUid, send = api.task) {
  const pending = new Map();
  const removed = new Map();
  let timer, target, revision = -1, generation = 0, visit = 0;
  function clear() {
    clearTimeout(timer);
    if (target) removed.delete(target.taskId);
    target = null;
    page.setData(idle);
  }
  function reset() {
    generation++;
    revision = -1;
    pending.clear();
    removed.clear();
    clear();
    page.setData({completing:{}});
  }
  function hide(taskId) {
    if (removed.has(taskId) || typeof page._removeForCompletion!=='function') return;
    const snapshot=page._removeForCompletion(taskId);
    if (snapshot) removed.set(taskId,snapshot);
  }
  function restore(taskId) {
    const snapshot=removed.get(taskId);
    if (!snapshot) return;
    removed.delete(taskId);
    if (typeof page._restoreCompletedItem==='function') page._restoreCompletedItem(snapshot);
  }
  function confirm({taskId,completionId}) {
    if (completionId) send('confirmCompletion',{taskId,completionId,requestId:newRequestId()}).catch(()=>{});
  }
  function leave() {
    visit++;
    if (target && target.owner===currentUid() && !page.data.undoBusy) confirm(target);
    if (target) clear();
  }
  function accept(result) {
    if (!result || result.revision < revision) return;
    // 重放回执没有撤销凭据，不让旧请求清空另一条刚出现的撤销条。
    if (result.idempotent && target && target.taskId!==result.taskId) return;
    if (Number.isSafeInteger(result.revision)) revision=result.revision;
    clear();
    const {taskId,completionId,undoUntil,task} = result;
    hide(taskId);
    const remaining = Math.min(3000, Date.parse(undoUntil)-Date.now());
    if (!completionId || !(remaining>0)) return;
    if (page._visible===false) return confirm(result);
    const item = task || (removed.get(taskId) && removed.get(taskId).item)
      || (page.data.items || []).find(t=>t._id===taskId);
    target={taskId,completionId,owner:currentUid()};
    page.setData({undoVisible:true,undoTaskId:taskId,undoCompletionId:completionId,
      undoText:Array.from(item?.content || '这件事').slice(0,12).join('')});
    timer=setTimeout(()=>{ if(target) removed.delete(target.taskId); clear(); },remaining);
  }
  async function complete(taskId) {
    if (!taskId || page.data.completing?.[taskId]) return;
    const owner=currentUid(),epoch=generation,start=visit;
    const valid=()=>epoch===generation && owner===currentUid();
    const requestId=pending.get(taskId) || newRequestId();
    pending.set(taskId,requestId);
    page.setData({completing:{...page.data.completing,[taskId]:true}});
    hide(taskId);
    try {
      const result=await send('completeItem',{taskId,requestId});
      if (!valid()) return;
      pending.delete(taskId);
      if (start!==visit) {
        confirm({...result,taskId});
        removed.delete(taskId);
      } else {
        accept({...result,taskId});
        if (!target || target.taskId!==taskId) removed.delete(taskId);
      }
      if (page._visible!==false) return await page.refresh();
    } catch (err) {
      if (!valid()) return;
      const known=['NOT_FOUND','INVALID_STATE','REQUEST_EXPIRED','CONFLICT'].includes(err.code);
      if (known) pending.delete(taskId);
      if (start!==visit) { if (!known) restore(taskId); return; }
      if (known) {
        if (err.code==='CONFLICT' || err.code==='REQUEST_EXPIRED') restore(taskId);
        else removed.delete(taskId);
        return page.refresh();
      }
      restore(taskId);
      wx.showToast({title:'完成结果未确认，请重试',icon:'none'});
    } finally {
      if (valid() && !page._unloaded) {
        const completing={...page.data.completing};
        delete completing[taskId];
        page.setData({completing});
      }
    }
  }
  async function undo() {
    const row=target,epoch=generation,start=visit;
    if (!row || page.data.undoBusy || row.owner!==currentUid()) return;
    const {taskId,completionId}=row;
    row.requestId=row.requestId || newRequestId();
    restore(taskId);
    page.setData({undoBusy:true});
    try {
      await send('restoreItem',{taskId,completionId,requestId:row.requestId});
    } catch (err) {
      if (target===row && !['UNDO_WINDOW_EXPIRED','INVALID_STATE','NOT_FOUND'].includes(err.code)) {
        page.setData({undoBusy:false});
        wx.showToast({title:'撤销结果未确认，请重试',icon:'none'});
        return;
      }
    }
    if (epoch!==generation || start!==visit || row.owner!==currentUid()) return;
    if (target===row) clear();
    return page.refresh();
  }
  return {complete,accept,undo,leave,reset,hasPending:id=>pending.has(id)};
}
module.exports={createCompletion,completionData};
