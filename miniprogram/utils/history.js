'use strict';
const {dayKey}=require('./scene-layout');

function normalizeHistoryRecord(raw) {
  if (!raw?._id || raw.kind!=='oneoff' || raw.status!=='done' || !raw.completed_at) return null;
  const completedAt=Date.parse(raw.completed_at);
  if (!Number.isFinite(completedAt)) return null;
  const day=dayKey(completedAt);
  return {_id:raw._id,content:raw.content,sceneLabel:raw.sceneLabel || '',completedAt,
    month:day.slice(0,7),dateLabel:Number(day.slice(5,7))+'月'+Number(day.slice(8))+'日'};
}

// 服务端已经按完成时间和同毫秒 ID 倒序排列，保留跨页的原始顺序。
function mergeHistoryPage(existing,incoming) {
  const rows=new Map();
  for (const record of existing.concat(incoming)) rows.set(record._id,record);
  return Array.from(rows.values());
}

function groupHistory(records,now=Date.now()) {
  const current=dayKey(+now).slice(0,7);
  const previous=dayKey(Date.parse(current+'-01T00:00:00+08:00')-1).slice(0,7);
  const groups=new Map();
  for (const row of records) {
    const key=row.month;
    if (!groups.has(key)) {
      const label=key===current?'本月':key===previous?'上月':key.slice(0,4)+' 年 '+Number(key.slice(5))+' 月';
      groups.set(key,{key,label,items:[]});
    }
    groups.get(key).items.push(row);
  }
  return Array.from(groups.values());
}
module.exports={normalizeHistoryRecord,mergeHistoryPage,groupHistory};
