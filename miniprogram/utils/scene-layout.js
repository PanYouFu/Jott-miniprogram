'use strict';

const DAY = 86400000;
const OFFSET = 8 * 3600000;
const dayKey = ms => new Date(ms + OFFSET).toISOString().slice(0,10);

function untilTomorrow(ms) {
  return DAY - (ms + OFFSET) % DAY;
}

function plannedLabel(value, now = Date.now()) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return '';
  const date = dayKey(time);
  const prefix = date === dayKey(now) ? '今天' : date === dayKey(now+DAY) ? '明天'
    : Number(date.slice(5,7))+'月'+Number(date.slice(8))+'日';
  return prefix+' '+new Date(time+OFFSET).toISOString().slice(11,16);
}

function dateOnlyLabel(value, now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return '';
  const today = dayKey(now);
  const tomorrow = dayKey(now + DAY);
  if (value === today) return '今天';
  if (value === tomorrow) return '明天';
  return Number(value.slice(5, 7)) + '月' + Number(value.slice(8, 10)) + '日';
}

// 仅用于展示；日历资格始终以服务端 calendar 描述为准。
function timeLabel(item, now = Date.now()) {
  if (!item) return '';
  if (item.planned_at) return plannedLabel(item.planned_at, now);
  if (item.planned_date) return dateOnlyLabel(item.planned_date, now);
  return item.time_text || '';
}

function displayMode(total, choice) {
  if (choice === 'list' || choice === 'bubble') return choice;
  return total <= 5 ? 'bubble' : 'list';
}

// 坐标按实际可用区域的 px 计算。五条用四角和中心，六条以上按两列滚动。
function bubbleLayout(count, width, available) {
  const height = Math.max(0, Math.floor(available));
  const w = Math.floor(width);
  if (!count || w <= 0 || height <= 0) return {height,slots:[]};
  const scrolling = count > 5;
  const size = Math.floor(count === 5
    ? Math.min(140, Math.min(w,height) * 0.39)
    : Math.min(148, (w-12)/2, scrolling ? 148 : (height-12)/2));
  const spanX = Math.min(w-size, size+64);
  const spanY = scrolling ? size+16 : Math.min(height-size,size+90);
  const left = Math.floor((w-size-spanX)/2);
  const top = scrolling ? 0 : Math.floor((height-size-spanY)/2);
  const patterns = [
    [], [[.5,.5]], [[0,.28],[1,.72]], [[0,0],[1,0],[.5,1]],
    [[0,0],[1,0],[0,1],[1,1]], [[0,0],[1,0],[.5,.5],[0,1],[1,1]]
  ];
  const slots = Array.from({length:count},(_,i)=>{
    const [col,row] = scrolling ? [i%2,Math.floor(i/2)] : patterns[count][i];
    return {x:left+Math.round(spanX*col),y:top+Math.round(spanY*row),size};
  });
  return {slots,height:Math.max(height,slots[count-1].y+size)};
}

module.exports = {bubbleLayout,displayMode,dayKey,untilTomorrow,plannedLabel,dateOnlyLabel,timeLabel};
