'use strict';
const fs = require('fs');
const path = require('path');
const source = path.resolve(__dirname, '../shared/interaction');
for (const fn of ['taskCrud','remind','parseUserInput']) {
  const target = path.resolve(__dirname, '../cloudfunctions', fn, 'vendor/interaction');
  const common = ['utc8.js','errors.js','task-guards.js'];
  for (const name of [...fs.readdirSync(source).filter(n => n.endsWith('.js')), ...common]) {
    if (fn === "parseUserInput" && name !== "operations.js") continue;
    const src = path.join(common.includes(name) ? path.resolve(__dirname,'../cloudfunctions/taskCrud') : source,name), dst = path.join(target,name);
    if (process.argv.includes('--check')) {
      if (!fs.existsSync(dst) || !fs.readFileSync(src).equals(fs.readFileSync(dst))) throw Error(dst);
    } else {
      fs.mkdirSync(target,{ recursive:true });
      fs.copyFileSync(src,dst);
    }
  }
}
