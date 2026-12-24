'use strict';

const cloud = require('wx-server-sdk');
const { createTaskCrud } = require('./runtime');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const taskCrud = createTaskCrud({
  cloud,
  db: cloud.database()
});

exports.main = taskCrud.main;
