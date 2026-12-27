'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../cloudbase/database/rules');
const activeCollections = [
  'users',
  'user_identities',
  'tasks',
  'scenes',
  'routines',
  'checklists',
  'checklist_runs',
  'interaction_operations',
  'behavior_logs',
  'ai_usage_daily',
  'ai_parse_cache',
  'ai_quota_whitelist',
  'daily_review_settings',
  'daily_review_logs',
  'user_feedback'
];

for (const collection of activeCollections) {
  const file = path.join(root, `${collection}.json`);
  assert.ok(fs.existsSync(file), `缺少活动集合规则: ${collection}`);
  const rule = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(rule.read, false, `${collection} 必须禁止客户端直接读取`);
  assert.equal(rule.write, false, `${collection} 必须禁止客户端直接写入`);
}

console.log(`database rules passed: ${activeCollections.length} active collections deny client read/write`);
