import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { collectHooks, measureHooks, median, syntheticInput } from '../checks/latency.ts';
import { makeFakeRepo, runValidate, type FakeRepo } from './helpers/fake-repo.ts';

describe('median and inputs', () => {
  test('median', () => {
    assert.equal(median([5, 1, 3]), 3);
    assert.equal(median([4, 1, 3, 2]), 2.5);
  });
  test('synthetic input follows the matcher', () => {
    assert.deepEqual(syntheticInput('PreToolUse', 'Bash|Read', '/fixtures/r').tool_input, { command: 'git status' });
    assert.equal(syntheticInput('PreToolUse', undefined, '/fixtures/r').tool_name, 'Read');
    assert.equal(syntheticInput('SessionEnd', 'clear', '/fixtures/r').reason, 'clear');
    assert.equal(syntheticInput('Stop', undefined, '/fixtures/r').stop_hook_active, false);
  });
});

describe('measuring hooks', () => {
  let repo: FakeRepo;
  beforeEach(() => {
    repo = makeFakeRepo();
    repo.write('plugins/af-core/hooks/hooks.json', {
      hooks: {
        PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/fast.ts'], timeout: 5 }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/slow.ts'], timeout: 5 }] }],
      },
    });
    repo.write('plugins/af-core/hooks/fast.ts', 'process.exit(0);\n');
    repo.write('plugins/af-core/hooks/slow.ts', 'const end = Date.now() + 400; while (Date.now() < end) {}\n');
  });
  afterEach(() => repo.cleanup());

  test('collects node hooks with event and matcher', () => {
    assert.deepEqual(collectHooks(repo.root), [
      { plugin: 'af-core', event: 'PreToolUse', script: 'hooks/fast.ts', matcher: 'Read' },
      { plugin: 'af-core', event: 'Stop', script: 'hooks/slow.ts' },
    ]);
  });

  test('hooks run from a copy outside the repository, and the copy is removed', () => {
    repo.write('plugins/af-core/hooks/fast.ts', "import { writeFileSync } from 'node:fs';\nwriteFileSync('ran-from.txt', import.meta.dirname);\n");
    measureHooks(repo.root, 1);
    const ranFrom = readFileSync(path.join(repo.root, 'ran-from.txt'), 'utf8');
    assert.ok(path.relative(repo.root, ranFrom).startsWith('..'), ranFrom);
    assert.equal(existsSync(path.join(ranFrom, '..', '..', '..')), false, ranFrom);
  });

  test('a slow hook is over budget; validate only warns', () => {
    const m = measureHooks(repo.root, 1);
    assert.equal(m.find((x) => x.script === 'hooks/slow.ts')?.ok, false);
    const r = runValidate(repo.root, ['--only', 'latency']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /af-core Stop hooks\/slow\.ts: median \d+ ms, budget 200 ms/);
  });
});
