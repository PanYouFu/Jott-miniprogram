/**
 * AI 客户端限制反馈 — 无头自测
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const parseInput = require(path.join(ROOT, 'miniprogram/utils/parse-input'));
const aiBehavior = require(path.join(ROOT, 'miniprogram/utils/ai-behavior'));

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

async function main() {
  console.log('[check-ai-client] parse-input');

  ok('规范化、Unicode 计数和 1000 字截断同口径', () => {
    assert.strictEqual(parseInput.normalizeInputText('  a\n\tb　  '), 'a b');
    assert.strictEqual(parseInput.countUnicodeChars('买牛奶😀'), 4);
    assert.strictEqual(parseInput.limitInputText('😀一二', 2), '😀一');
    assert.strictEqual(parseInput.MAX_INPUT_CHARS, 1000);
    assert.strictEqual(aiBehavior.MAX_INPUT_CHARS, 1000);
  });

  await okAsync('成功响应透传元数据，空白规范化后命中客户端缓存', async () => {
    parseInput.clearParseCache();
    const calls = [];
    global.wx = {
      cloud: {
        callFunction: async (request) => {
          calls.push(request);
          return {
            result: {
              success: true,
              items: [{ content: '买牛奶', scene: '购物' }],
              rawText: '买牛奶',
              truncated: true,
              warnings: ['output_truncated', 'invalid_fields'],
              cacheHit: false,
              promptVersion: 'p1'
            }
          };
        }
      }
    };
    const first = await parseInput.parseText('  买牛奶  ', { source: 'text' });
    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0], {
      name: 'parseUserInput',
      data: { text: '买牛奶', source: 'text' }
    });
    assert.deepStrictEqual(first.meta, {
      cached: false,
      truncated: true,
      warnings: ['output_truncated', 'invalid_fields'],
      cacheHit: false,
      promptVersion: 'p1'
    });

    const second = await parseInput.parseText('买牛奶', { source: 'voice' });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(second.source, 'voice');
    assert.strictEqual(second.meta.cached, true);
    assert.strictEqual(second.meta.truncated, true);
    assert.deepStrictEqual(second.meta.warnings, ['output_truncated', 'invalid_fields']);
    assert.deepStrictEqual(
      aiBehavior.getLimitNotices(second.meta),
      [aiBehavior.TRUNCATED_NOTICE, aiBehavior.FIELD_WARNING_NOTICE]
    );
  });

  await okAsync('服务端错误带 code/retryable 且不进入缓存', async () => {
    parseInput.clearParseCache();
    let calls = 0;
    global.wx = {
      cloud: {
        callFunction: async () => {
          calls += 1;
          return {
            result: {
              success: false,
              code: 'AI_RATE_LIMITED',
              error: '操作有点频繁，请稍后再试',
              retryable: true,
              items: []
            }
          };
        }
      }
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await assert.rejects(
        () => parseInput.parseText('买牛奶', { source: 'text' }),
        (error) => {
          assert.strictEqual(error.message, '操作有点频繁，请稍后再试');
          assert.strictEqual(error.code, 'AI_RATE_LIMITED');
          assert.strictEqual(error.retryable, true);
          assert.strictEqual(error.rawText, '买牛奶');
          return true;
        }
      );
    }
    assert.strictEqual(calls, 2);
  });

  await okAsync('旧服务端无新增字段时走安全默认值', async () => {
    parseInput.clearParseCache();
    global.wx = {
      cloud: {
        callFunction: async () => ({
          result: {
            success: true,
            items: [{ content: '带钥匙' }],
            rawText: '出门带钥匙'
          }
        })
      }
    };
    const parsed = await parseInput.parseText('出门带钥匙', { source: 'text' });
    assert.deepStrictEqual(parsed.meta, {
      cached: false,
      truncated: false,
      warnings: [],
      cacheHit: false,
      promptVersion: null
    });
    assert.deepStrictEqual(aiBehavior.getLimitNotices(parsed.meta), []);
  });

  await okAsync('空结果不缓存，旧响应错误文案仍可用', async () => {
    parseInput.clearParseCache();
    let calls = 0;
    global.wx = {
      cloud: {
        callFunction: async () => {
          calls += 1;
          return { result: { success: true, items: [], rawText: '不知道' } };
        }
      }
    };
    await parseInput.parseText('不知道', { source: 'text' });
    await parseInput.parseText('不知道', { source: 'text' });
    assert.strictEqual(calls, 2);

    parseInput.clearParseCache();
    global.wx = {
      cloud: {
        callFunction: async () => ({
          result: { success: false, error: '旧版错误', items: [] }
        })
      }
    };
    await assert.rejects(
      () => parseInput.parseText('测试', { source: 'text' }),
      (error) => error.message === '旧版错误'
        && error.code === 'AI_UNAVAILABLE'
        && error.retryable === false
    );
  });

  console.log('[check-ai-client] page wiring');

  ok('输入页显示 1000 字上限与计数，结果页展示提示条', () => {
    const textJs = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/text-input/index.js'),
      'utf8'
    );
    const textWxml = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/text-input/index.wxml'),
      'utf8'
    );
    const emptyJs = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/scene-empty/index.js'),
      'utf8'
    );
    const emptyWxml = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/scene-empty/index.wxml'),
      'utf8'
    );
    const resultJs = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/ai-result/index.js'),
      'utf8'
    );
    const resultWxml = fs.readFileSync(
      path.join(ROOT, 'miniprogram/pages/ai-result/index.wxml'),
      'utf8'
    );

    assert.ok(textWxml.includes('maxlength="{{maxInputLength}}"'));
    assert.ok(textWxml.includes('{{inputLength}}/{{maxInputLength}}'));
    assert.ok(textJs.includes('MAX_INPUT_CHARS'));
    assert.ok(textJs.includes('meta,'));
    assert.ok(emptyWxml.includes('maxlength="{{maxInputLength}}"'));
    assert.ok(emptyWxml.includes('{{inputLength}}/{{maxInputLength}}'));
    assert.ok(emptyJs.includes('meta: parsed.meta'));
    assert.ok(resultWxml.includes('limitNotices'));
    assert.ok(resultJs.includes('getLimitNotices'));
  });

  console.log(`[check-ai-client] ${passed} passed`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
