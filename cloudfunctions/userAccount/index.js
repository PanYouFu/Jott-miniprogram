'use strict';

const cloud = require('wx-server-sdk');
const { createUserAccount } = require('./runtime');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const account = createUserAccount({
  cloud,
  db: cloud.database()
});

exports.main = account.main;
