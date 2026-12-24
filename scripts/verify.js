'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const manifest = require(path.join(root, '.claude/workflow/manifest.json'));

for (const name of ['typecheck', 'unit']) {
  const command = manifest.commands[name];
  if (!command) throw new Error(`缺少门禁命令: ${name}`);
  console.log(`[verify] ${name}`);
  const result = spawnSync(command, { cwd: root, shell: true, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

console.log('[verify] all repository gates passed');
