const assert = require('assert/strict');
const { setup, UID_A, UID_B } = require('./fixtures/interaction');
const { write } = require('../shared/interaction/operations');
(async () => {
  const f = setup();
  const event = f.request('test', { content: '私密内容' });
  const run = (uid = UID_A, e = event) => write(f.options, uid, e, [], () => ({ data: { affectedIds: ['id'] } }));
  await assert.rejects(write({...f.options,operationKey:' '},UID_A,event,[],()=>({})),{code:'INTERNAL'});
  const limited = setup();
  limited.db.maxWrites = 2;
  assert.equal((await limited.task()(limited.request('createScene',{name:'测试'}))).code,'TRANSACTION_TOO_LARGE');
  assert.equal(limited.db.getCollection('scenes').length,0);
  const pair = await Promise.all([run(),run()]);
  assert.equal(pair.filter(x => x.idempotent).length, 1);
  await assert.rejects(run(UID_A,{...event,action:'other'}), {code:'CONFLICT'});
  await assert.rejects(run(UID_A,{...event,content:'change'}), {code:'CONFLICT'});
  await run(UID_B);
  const rows = f.db.getCollection('interaction_operations');
  assert.equal(rows.length,4);
  assert(!JSON.stringify(rows).includes(event.content));
  assert(rows.filter(x => x.type==='head').every(x => !x.expiresAt));
  f.advance(-300001);
  await assert.rejects(run(), {code:'INVALID_ARGUMENT'});
  f.advance(300001 + 86400000 - 1);
  assert((await run()).idempotent);
  f.advance(1);
  f.db.collections.delete('interaction_operations');
  await assert.rejects(run(), {code:'REQUEST_EXPIRED'});
  for (const name of ['tasks','routines','scenes','daily_review_logs','daily_review_settings','interaction_operations']) {
    assert.deepEqual(require('../cloudbase/database/rules/'+name+'.json'), { read:false,write:false });
  }
  console.log('operations passed');
})();
