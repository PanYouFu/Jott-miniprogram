/**
 * 第一层无原文行为事件 — 无头自测
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { setup, UID_A } = require('./fixtures/interaction');
const aiBehavior = require(path.join(ROOT, 'miniprogram/utils/ai-behavior'));

const SECRET_CONTENT = '极其机密的待办内容';

let passed = 0;

function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

async function okAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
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
  console.log('[check-ai-behavior] utils');

  ok('输入计数和限制提示按已有文案输出', () => {
    assert.strictEqual(aiBehavior.MAX_INPUT_CHARS, 1000);
    assert.deepStrictEqual(aiBehavior.getLimitNotices({}), []);
    assert.deepStrictEqual(aiBehavior.getLimitNotices({ truncated: true, warnings: [] }), [
      '内容较多，只整理了前 15 项，请拆分后继续'
    ]);
    assert.deepStrictEqual(aiBehavior.getLimitNotices({
      truncated: true,
      warnings: ['item_truncated']
    }), [
      aiBehavior.ITEM_TRUNCATED_NOTICE
    ]);
    assert.deepStrictEqual(aiBehavior.getLimitNotices({
      truncated: true,
      warnings: ['output_truncated', 'invalid_fields']
    }), [
      '内容较多，只整理了前 15 项，请拆分后继续',
      '部分时间或分类无法识别，请检查后添加'
    ]);
  });

  ok('AI review 只含分类和结果，不含原文', () => {
    const reviewId = aiBehavior.createReviewId(123456, () => 0.5);
    assert.match(reviewId, /^[a-z0-9_]+$/);
    const review = aiBehavior.buildAiReview({
      reviewId,
      source: 'voice',
      sceneId: 'goout',
      items: [
        {
          content: SECRET_CONTENT,
          _originalContent: '原始 AI 内容',
          _isAiSuggestion: true,
          _suggestionIndex: 0,
          status: 'pending',
          _edited: false,
          _originalSceneId: 'goout',
          _originalIconName: 'package',
          _originalHasTime: true
        },
        {
          content: SECRET_CONTENT + '拒绝',
          _isAiSuggestion: true,
          _suggestionIndex: 1,
          status: 'rejected',
          _edited: false,
          _originalSceneId: 'shop',
          _originalIconName: 'shopping-basket',
          _originalHasTime: false
        },
        {
          content: SECRET_CONTENT + '手动',
          _isAiSuggestion: false,
          status: 'pending'
        }
      ]
    });
    assert.deepStrictEqual(review, {
      reviewId,
      source: 'voice',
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
    });
    assertNoContent(review, SECRET_CONTENT);
  });

  await okAsync('skip/review 后台调用失败时吞掉异常且不阻断', async () => {
    const calls = [];
    const okSkip = await aiBehavior.recordTaskSkip('task-1', async (request) => {
      calls.push(request);
      return { result: { success: true } };
    });
    assert.strictEqual(okSkip, true);
    assert.deepStrictEqual(calls[0], {
      name: 'taskCrud',
      data: { action: 'recordTaskSkip', taskId: 'task-1' }
    });
    const failedSkip = await aiBehavior.recordTaskSkip('task-1', async () => {
      throw new Error('network');
    });
    assert.strictEqual(failedSkip, false);
    const reviewCalls = [];
    const review = { reviewId: 'r1', shown: 1 };
    const okReview = await aiBehavior.recordAiReview(review, async (request) => {
      reviewCalls.push(request);
      return { result: { success: true } };
    });
    assert.strictEqual(okReview, true);
    assert.deepStrictEqual(reviewCalls[0], {
      name: 'taskCrud',
      data: { action: 'recordAiReview', review }
    });
    const failedReview = await aiBehavior.recordAiReview(review, async () => {
      throw new Error('network');
    });
    assert.strictEqual(failedReview, false);
  });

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

  console.log('[check-ai-behavior] page wiring');

  ok('页面接线只传 ID/匿名元数据', () => {
    const checklist = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/scene-checklist/index.js'),
      'utf8'
    );
    const result = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/ai-result/index.js'),
      'utf8'
    );
    assert.ok(checklist.includes('recordTaskSkip'));
    assert.ok(checklist.includes('e.detail.taskId'));
    assert.ok(result.includes('buildAiReview'));
    assert.ok(result.includes('recordAiReview'));
    assert.ok(result.includes('review.shown'));
  });

  console.log(`[check-ai-behavior] ${passed} passed`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
