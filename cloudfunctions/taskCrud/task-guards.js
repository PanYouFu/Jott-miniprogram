'use strict';

const { ERROR_CODES, DomainError } = require('./errors');
const { utc8DateKey } = require('./utc8');

// 云函数按可信 uid 查询，领域层拒绝混合所有者的快照。
function assertOwner(uid, ...collections) {
  if (!uid || collections.some(rows => rows.some(row => !row || row.uid !== uid))) {
    throw new DomainError(ERROR_CODES.NOT_FOUND, '记录不存在');
  }
}

function checkSnapshot(input) {
  const { task, routine, scenes = [], tasks = [], routines = [] } = input;
  const rows = [task, routine].filter(Boolean);
  const first = rows[0] || scenes[0] || tasks[0] || routines[0];
  if (first) assertOwner(first.uid, rows, scenes, tasks, routines);
}

function requireCurrent(task, now) {
  if (!task || (task.kind !== 'oneoff' && !(task.kind === 'routine'
    && task.routine_id && task.occurrence_date === utc8DateKey(now)))) {
    throw new DomainError(ERROR_CODES.INVALID_STATE, '事项已失效，请刷新');
  }
}

module.exports = { assertOwner, checkSnapshot, requireCurrent };
