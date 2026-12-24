#!/usr/bin/env node
'use strict';

const { execFileSync } = require('child_process');
const path = require('path');
const {
  planMigration,
  applyMigration
} = require(path.join(__dirname, 'business-uid-migration'));

const COLLECTIONS = ['tasks', 'behavior_logs', 'reminder_settings', 'reminder_logs'];

function parseArgs(argv) {
  const args = {
    envId: '',
    confirmEnv: '',
    apply: false,
    phase: 'all',
    help: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--apply') {
      args.apply = true;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--env') {
      args.envId = argv[i + 1] || '';
      i += 1;
    } else if (token === '--confirm-env') {
      args.confirmEnv = argv[i + 1] || '';
      i += 1;
    } else if (token === '--phase') {
      const phase = argv[i + 1] || '';
      if (!['all', 'data', 'settings'].includes(phase)) {
        throw new Error('invalid phase');
      }
      args.phase = phase;
      i += 1;
    } else {
      throw new Error(`unknown option: ${token}`);
    }
  }
  return args;
}

function usage() {
  return [
    'Usage:',
    '  Dry-run: node scripts/migrate-business-uid.js --env <envId>',
    '  Data:    node scripts/migrate-business-uid.js --env <envId> --phase data --apply --confirm-env <envId>',
    '  Settings: node scripts/migrate-business-uid.js --env <envId> --phase settings --apply --confirm-env <envId>',
    '',
    'Default mode is read-only dry-run. --apply requires --phase data|settings and --confirm-env matching --env.'
  ].join('\n');
}

function selectPlan(plan, phase) {
  if (phase === 'all') return plan;
  return Object.assign({}, plan, {
    actions: {
      setUid: phase === 'data' ? plan.actions.setUid.slice() : [],
      createSettings: phase === 'settings' ? plan.actions.createSettings.slice() : [],
      disableLegacySettings: phase === 'settings'
        ? plan.actions.disableLegacySettings.slice()
        : []
    }
  });
}

function runTcb(envId, commands) {
  const output = execFileSync('npm', [
    'exec',
    '--yes',
    '--package',
    '@cloudbase/cli@3.10.1',
    '--',
    'tcb',
    '-e',
    envId,
    'db',
    'nosql',
    'execute',
    '--json',
    '--command',
    JSON.stringify(commands)
  ], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const parsed = JSON.parse(output);
  const results = parsed && parsed.data && parsed.data.results;
  if (!Array.isArray(results)) throw new Error('invalid CloudBase response');
  return results;
}

function readSource(envId) {
  const commands = COLLECTIONS.map((collection) => ({
    TableName: collection,
    CommandType: 'QUERY',
    Command: JSON.stringify({
      find: collection,
      limit: 10000
    })
  }));
  commands.push({
    TableName: 'user_identities',
    CommandType: 'QUERY',
    Command: JSON.stringify({
      find: 'user_identities',
      filter: { provider: 'wechat_mp', status: 'active' },
      projection: { _id: 0, provider: 1, status: 1, subject: 1, uid: 1 },
      limit: 10000
    })
  });
  const results = runTcb(envId, commands);
  const source = {};
  COLLECTIONS.forEach((collection, index) => {
    source[collection] = Array.isArray(results[index]) ? results[index] : [];
  });
  return {
    source,
    identities: Array.isArray(results[4]) ? results[4] : []
  };
}

function chunk(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function createWriter(envId) {
  const queued = [];

  return {
    updateDocument(collection, id, patch) {
      queued.push({
        TableName: collection,
        CommandType: 'UPDATE',
        Command: JSON.stringify({
          update: collection,
          updates: [{ q: { _id: id }, u: { $set: patch } }]
        })
      });
    },
    setDocument(collection, id, data) {
      queued.push({
        TableName: collection,
        CommandType: 'INSERT',
        Command: JSON.stringify({
          insert: collection,
          documents: [Object.assign({ _id: id }, data)]
        })
      });
    },
    async flush() {
      for (const group of chunk(queued, 100)) {
        runTcb(envId, group);
      }
    }
  };
}

function writeFailure(error) {
  const safeCode = error && typeof error.code === 'string' ? error.code : 'MIGRATION_FAILED';
  process.stderr.write(JSON.stringify({ ok: false, error: safeCode }) + '\n');
  process.exitCode = 1;
}

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(usage() + '\n');
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    process.stdout.write(usage() + '\n');
    return;
  }
  if (!args.envId) {
    process.stderr.write(usage() + '\n');
    process.exitCode = 1;
    return;
  }
  if (args.apply && args.confirmEnv !== args.envId) {
    process.stderr.write('--apply requires --confirm-env matching --env\n');
    process.exitCode = 1;
    return;
  }
  if (args.apply && args.phase === 'all') {
    process.stderr.write('--apply requires --phase data or --phase settings\n');
    process.exitCode = 1;
    return;
  }

  try {
    if (!args.apply) {
      const snapshot = readSource(args.envId);
      const plan = planMigration(snapshot);
      process.stdout.write(JSON.stringify({
        ok: plan.ok,
        dryRun: true,
        summary: plan.summary
      }, null, 2) + '\n');
      process.exitCode = plan.ok ? 0 : 1;
      return;
    }

    const before = readSource(args.envId);
    const plan = planMigration(before);
    if (!plan.ok) {
      process.stdout.write(JSON.stringify({
        ok: false,
        dryRun: false,
        summary: plan.summary,
        applied: null
      }, null, 2) + '\n');
      process.exitCode = 1;
      return;
    }

    const selected = selectPlan(plan, args.phase);
    const result = await applyMigration({
      plan: selected,
      write: createWriter(args.envId)
    });
    const after = readSource(args.envId);
    const remaining = planMigration(after);
    const dataDone = remaining.actions.setUid.length === 0;
    const settingsDone = remaining.actions.createSettings.length === 0
      && remaining.actions.disableLegacySettings.length === 0;
    const ok = result.ok && remaining.ok
      && dataDone
      && (args.phase === 'data' || settingsDone);
    process.stdout.write(JSON.stringify({
      ok,
      dryRun: false,
      phase: args.phase,
      before: plan.summary,
      applied: result.applied,
      remaining: remaining.summary
    }, null, 2) + '\n');
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    writeFailure(error);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  parseArgs,
  selectPlan,
  usage,
  main
};
