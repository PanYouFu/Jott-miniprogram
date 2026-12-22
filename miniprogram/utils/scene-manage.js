'use strict';

const ICONS=['package','plane','home','shopping-basket','utensils','heart','book-open','music','car','dumbbell','coffee','gift'];

function validName(value) {
  if (typeof value!=='string' || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)) return false;
  const length=Array.from(value.trim()).length;
  return length>=1 && length<=10;
}

function movedIds(scenes,id,delta) {
  const ids=scenes.map(scene=>scene._id);
  const from=ids.indexOf(id), to=from+delta;
  if (from<0 || to<0 || to>=ids.length || Math.abs(delta)!==1) return null;
  [ids[from],ids[to]]=[ids[to],ids[from]];
  return ids;
}

function otherScenes(scenes,sourceId) {
  return scenes.filter(scene=>scene._id!==sourceId);
}

function mergeCopy(source,target) {
  return `将「${source.name}」合并到「${target.name}」。合并后「${source.name}」将消失，事项和已记下的语境会归入「${target.name}」。
`;
}

function impactLines(counts) {
  if (!counts) return [];
  return [
    `当前事项 ${counts.current} 条`,
    `历史记录 ${counts.history} 条`,
    `启用中的日常 ${counts.activeRoutines} 个`
  ];
}

module.exports={ICONS,validName,movedIds,otherScenes,mergeCopy,impactLines};
