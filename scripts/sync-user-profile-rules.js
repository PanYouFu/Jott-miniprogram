#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'shared', 'user-profile', 'rules.js');
const TARGETS = [
  path.join(ROOT, 'cloudfunctions', 'userAccount', 'vendor', 'user-profile-rules.js'),
  path.join(ROOT, 'miniprogram', 'utils', 'user-profile-rules.js')
];
const CHECK_ONLY = process.argv.includes('--check');

function main() {
  const sourceText = fs.readFileSync(SOURCE, 'utf8');
  const drifted = [];

  for (const target of TARGETS) {
    if (!CHECK_ONLY) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, sourceText, 'utf8');
      continue;
    }

    if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== sourceText) {
      drifted.push(path.relative(ROOT, target));
    }
  }

  if (CHECK_ONLY && drifted.length) {
    console.error('user-profile rules 副本已过期，请运行 node scripts/sync-user-profile-rules.js：');
    for (const file of drifted) console.error(`- ${file}`);
    process.exit(1);
  }

  if (!CHECK_ONLY) {
    console.log('user-profile rules synced');
  }
}

main();
