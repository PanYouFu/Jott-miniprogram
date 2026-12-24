#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'shared', 'cloud-auth');
const TARGETS = ['userAccount', 'taskCrud', 'remind', 'parseUserInput'];
const FILES = ['auth.js', 'errors.js', 'identity.js', 'index.js', 'profile.js'];
const CHECK_ONLY = process.argv.includes('--check');

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function main() {
  const drifted = [];

  for (const target of TARGETS) {
    const destination = path.join(
      ROOT,
      'cloudfunctions',
      target,
      'vendor',
      'cloud-auth'
    );

    if (!CHECK_ONLY) {
      fs.mkdirSync(destination, { recursive: true });
    }

    for (const filename of FILES) {
      const from = path.join(SOURCE, filename);
      const to = path.join(destination, filename);
      const sourceText = read(from);

      if (CHECK_ONLY) {
        if (!fs.existsSync(to) || read(to) !== sourceText) {
          drifted.push(path.relative(ROOT, to));
        }
      } else {
        fs.writeFileSync(to, sourceText, 'utf8');
      }
    }
  }

  if (CHECK_ONLY && drifted.length) {
    console.error('cloud-auth 部署副本已过期，请运行 node scripts/sync-cloud-auth.js：');
    for (const file of drifted) console.error(`- ${file}`);
    process.exit(1);
  }

  if (!CHECK_ONLY) {
    console.log(`cloud-auth synced: ${TARGETS.join(', ')}`);
  }
}

main();
