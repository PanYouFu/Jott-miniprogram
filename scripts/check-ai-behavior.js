'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { setup, UID_A } = require('./fixtures/interaction');
const SECRET_CONTENT = '极其机密的待办内容';
let passed = 0;
function okAsync(name, fn) {
  return Promise.resolve(fn()).then(() => {
    passed += 1;
    console.log(`  ✓ ${name}`);
  });
}

function assertNoContent(value, secret) {
  const json = JSON.stringify(value);
  assert.strictEqual(json.includes(secret), false);
  assert.strictEqual(json.includes('rawText'), false);
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    assert.strictEqual(Object.prototype.hasOwnProperty.call(node, 'content'), false);
    for (const child of Object.values(node)) walk(child);
  };
  walk(value);
}

async function main() {
  console.log('[check-ai-behavior] taskCrud');

  await okAsync('任务后续动作保留来源且所有日志都不含内容', async () => {
    const {db,task,request,item} = setup();
    const call=task();
    const items=[{...item,content:SECRET_CONTENT,created_by:'ai'},{...item,clientItemId:'b'}];
    const result=await call(request('commitReview',{source:'voice',items}));
    const [taskId,manual]=result.data.taskIds;
    const {completionId}=(await call(request('completeItem',{taskId}))).data;
    const {revision}=(await call(request('restoreItem',{taskId,completionId}))).data;
    const patch={content:SECRET_CONTENT,planned_at:null};
    await call(request('updateItem',{taskId:manual,revision,patch}));
    assert((await call(request('deleteItem',{taskId,revision:revision+1}))).success);
    const logs = db.getCollection('behavior_logs');
    const byAction = (action) => logs.filter((log) => log.action === action);
    assert.strictEqual(byAction('add').length, 2);
    assert.strictEqual(byAction('done')[0].source, 'ai_suggest');
    assert.strictEqual(byAction('restore')[0].source, 'ai_suggest');
    assert.strictEqual(byAction('delete')[0].source, 'ai_suggest');
    const editLog = byAction('edit')[0];
    assert.strictEqual(editLog.source, 'manual');
    assert.deepStrictEqual(editLog.changed_fields.sort(), ['content', 'planned_at']);
    assertNoContent(logs, SECRET_CONTENT);
  });

  await okAsync('AI review 校验、幂等且不含原文', async () => {
    const {db,task} = setup();
    const taskA={main:task()};
    for (const id of ['goout','shop']) db.setDocument('scenes',id,{uid:UID_A});
    const review = {
      reviewId: 'review_123',
      source: 'text',
      sceneId: 'goout',
      shown: 2,
      accepted: 1,
      rejected: 1,
      edited: 1,
      manualAdded: 1,
      items: [
        {
          suggestionIndex: 0,
          outcome: 'accepted_edited',
          sceneId: 'goout',
          iconName: 'package',
          hasTime: true
        },
        {
          suggestionIndex: 1,
          outcome: 'rejected',
          sceneId: 'shop',
          iconName: 'shopping-basket',
          hasTime: false
        }
      ]
    };
    const first = await taskA.main({ action: 'recordAiReview', review });
    const second = await taskA.main({ action: 'recordAiReview', review });
    assert.strictEqual(first.success, true);
    assert.strictEqual(second.success, true);
    const reviews = db.getCollection('behavior_logs').filter((log) => log.action === 'ai_review');
    assert.strictEqual(reviews.length, 1);
    assert.match(reviews[0]._id, /^ar_[0-9a-f]{32}$/);
    assert.strictEqual(reviews[0].kind, 'ai_review');
    assert.strictEqual(reviews[0].source, 'ai_suggest');
    assert.strictEqual(reviews[0].uid, UID_A);
    assert.deepStrictEqual(reviews[0].counts, {
      shown: 2,
      accepted: 1,
      rejected: 1,
      edited: 1,
      manual_added: 1
    });
    assert.strictEqual(reviews[0].items.length, 2);
    assertNoContent(reviews, SECRET_CONTENT);

    const invalid = Object.assign({}, review, { shown: 3, accepted: 1, rejected: 1 });
    const rejected = await taskA.main({ action: 'recordAiReview', review: invalid });
    assert.strictEqual(rejected.success, false);
    assert.strictEqual(
      db.getCollection('behavior_logs').filter((log) => log.action === 'ai_review').length,
      1
    );
  });

  await okAsync('行为日志写入失败不阻断任务新增/完成/删除', async () => {
    const {db,task,request,item} = setup();
    db.failWrite='behavior_logs';
    const call=task();
    const saved=await call(request('commitReview',{source:'text',items:[item]}));
    const [taskId]=saved.data.taskIds;
    const {completionId}=(await call(request('completeItem',{taskId}))).data;
    const {revision}=(await call(request('restoreItem',{taskId,completionId}))).data;
    assert((await call(request('deleteItem',{taskId,revision}))).success);
    assert.equal(db.getCollection('behavior_logs').length,0);
  });

  console.log(`[check-ai-behavior] ${passed} passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
