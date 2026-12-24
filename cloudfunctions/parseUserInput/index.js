/**
 * Jott — parseUserInput 云函数
 *
 * 薄包装：注入 wx-server-sdk、node-fetch 与运行环境，实际逻辑在 runtime.js。
 */
'use strict';

const cloud = require('wx-server-sdk');
const fetch = require('node-fetch');
const { createParseRuntime } = require('./runtime');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const runtime = createParseRuntime({
  cloud,
  db: cloud.database(),
  fetchImpl: fetch,
  env: process.env,
  logger: console
});

exports.main = runtime.main;
