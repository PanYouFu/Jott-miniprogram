'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '../cloudfunctions');

for (const name of ['userAccount', 'taskCrud', 'remind', 'parseUserInput']) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, name, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies['wx-server-sdk'], '4.0.2', name + ' SDK 必须精确锁定');
  // xml2js 声明 sax >=0.6.0，2026-12 的 sax 2.0 需要 Node 18 的全局 WritableStream。
  // 云端当前是 Node 16.13，因此直接在根依赖固定可由 xml2js 复用的 Node 16 兼容版本。
  assert.equal(manifest.dependencies.sax, '1.6.1', name + ' 必须固定 Node 16 兼容的 sax');
  assert.equal(manifest.overrides && manifest.overrides.sax, '1.6.1', name + ' 必须阻止嵌套安装 sax 2');
}
console.log('cloud-deps passed');
