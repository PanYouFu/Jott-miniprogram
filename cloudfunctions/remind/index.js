'use strict';

const cloud = require('wx-server-sdk');
const { createReminder } = require('./runtime');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const reminder = createReminder({
  cloud,
  db: cloud.database(),
  envVersion: process.env.JOTT_REVIEW_ENV
});

exports.main = reminder.main;
