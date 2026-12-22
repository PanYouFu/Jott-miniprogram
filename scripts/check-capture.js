'use strict';
const assert = require('assert/strict');
const { setup, UID_A, UID_B, OPENID_A, OPENID_B, cloudFor } = require('./fixtures/interaction');
(async () => {
  const { db, task, item, request, advance, options, now } = setup();
  const call = task();
  const other = task(OPENID_B);
  const row = {...item,scene:{proposalId:'p',name:'出差',icon:null}};
  const e = request('commitReview',{source:'text',items:[row,{...row,clientItemId:'b',routine:true}]});
  db.failWrite = 'receipt';
  assert.equal((await call(e)).success,false);
  for (const col of ['tasks','routines','scenes','interaction_operations']) assert.equal(db.getCollection(col).length,0);
  db.failWrite = null;
  const [a,b] = await Promise.all([call(e),call(e)]);
  assert(a.success && b.success);
  assert.deepEqual(a.data.taskIds,b.data.taskIds);
  assert.equal(db.getCollection('scenes').length,1);
  assert.equal(db.getCollection('tasks').length,2);
  assert.equal(db.getCollection('routines').length,1);
  const bad = async (patch,code)=>assert.equal((await call(request('commitReview',{
    source:'text',items:[{...item,...patch}]
  }))).code,code);
  await bad({content:'字'.repeat(501)},'INVALID_CONTENT');
  await bad({planned_at:'2026-02-31T14:00:00Z'},'INVALID_PLANNED_AT');
  await bad({planned_at:'2026-12-22T14:00:00'},'INVALID_PLANNED_AT');
  await bad({scene:{id:'missing'}},'NOT_FOUND');
  const inconsistent = {...row,clientItemId:'c',scene:{...row.scene,name:'旅行'}};
  for (const second of [row,inconsistent]) {
    assert.equal((await call(request('commitReview',{source:'text',items:[row,second]}))).code,'INVALID_ARGUMENT');
  }
  advance(86400000);
  const views = await Promise.all([call({action:'getHomeView'}),call({action:'getAllView'})]);
  assert(views.every(v=>v.success));
  assert.equal(db.getCollection('tasks').length,3);
  console.log('capture passed');
})();
