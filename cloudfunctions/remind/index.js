'use strict';

const cloud = require('wx-server-sdk');
const fetch = require('node-fetch');
const { createReminder } = require('./runtime');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const reminder = createReminder({
  cloud,
  db: cloud.database(),
  fetch
});

exports.main = reminder.main;
