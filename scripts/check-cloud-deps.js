'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '../cloudfunctions');

for (const name of ['userAccount', 'taskCrud', 'remind', 'parseUserInput']) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, name, 'package.json'), 'utf8'));
  const lockFile = path.join(root, name, 'package-lock.json');
  assert.ok(fs.existsSync(lockFile), `${name} 必须提交 package-lock.json`);
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  assert.equal(lock.name, name, `${name} lockfile 名称必须一致`);
  assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies, `${name} lockfile 根依赖必须与清单一致`);
  assert.equal(lock.packages['node_modules/wx-server-sdk'].version, '4.0.2', `${name} lockfile SDK 版本不符`);
  assert.equal(lock.packages['node_modules/sax'].version, '1.6.1', `${name} lockfile sax 版本不符`);
  if (manifest.dependencies['node-fetch']) {
    assert.equal(lock.packages['node_modules/node-fetch'].version, '2.7.0', `${name} lockfile node-fetch 版本不符`);
  }
  assert.equal(manifest.dependencies['wx-server-sdk'], '4.0.2', name + ' SDK 必须精确锁定');
  // xml2js 声明 sax >=0.6.0，2026-12 的 sax 2.0 需要 Node 18 的全局 WritableStream。
  // 云端当前是 Node 16.13，因此直接在根依赖固定可由 xml2js 复用的 Node 16 兼容版本。
  assert.equal(manifest.dependencies.sax, '1.6.1', name + ' 必须固定 Node 16 兼容的 sax');
  assert.equal(manifest.overrides && manifest.overrides.sax, '1.6.1', name + ' 必须阻止嵌套安装 sax 2');
}
console.log('cloud-deps passed');
