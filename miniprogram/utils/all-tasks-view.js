'use strict';
const {plannedLabel} = require('./scene-layout');

// 游标跨越全部时间组。只把正在查看的组传给渲染层。
function createView() {
  const groups = new Map();
  const cursors = new Set();
  const seen = new Set();
  let cursor, revision, total = 0;
  function append(page) {
    if (revision!=null && revision!==page.revision) {
      throw Object.assign(new Error('数据已变化'),{code:'CONFLICT'});
    }
    if (!page.groups?.length || (page.nextCursor && cursors.has(page.nextCursor))) {
      throw new Error('无效分页');
    }
    const previous=seen.size;
    total=0;
    for (const {key,label,stats,items} of page.groups) {
      const rows=groups.get(key)?.items || [];
      const pending=stats.total-stats.done;
      total+=pending;
      for (const row of items) {
        if (seen.has(row._id)) continue;
        seen.add(row._id);
        rows.push(row);
      }
      groups.set(key,{key,label,pending,count:stats.text,items:rows});
    }
    if ((previous===seen.size && page.nextCursor) || (!page.nextCursor && seen.size<total)) {
      throw Object.assign(new Error('分页不完整'),{code:'CONFLICT'});
    }
    revision=page.revision;
    cursor=page.nextCursor;
    if (cursor) cursors.add(cursor);
  }
  function select(key) {
    if (groups.has(key)) return groups.get(key);
    if (groups.get('today')?.pending || !total) return groups.get('today');
    return Array.from(groups.values()).find(g=>g.pending);
  }
  return {
    append,select,
    get tabs() { return Array.from(groups.values(),({key,label})=>({key,label})); },
    get total() { return total; },
    get cursor() { return cursor; }
  };
}

function decorate(row, group) {
  let timeText=plannedLabel(row.planned_at);
  if (group==='today' || group==='tomorrow') timeText=timeText.replace(/^(今天|明天) /,'');
  return {...row,timeText};
}
module.exports={createView,decorate};
