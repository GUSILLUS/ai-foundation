import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, test } from 'node:test';
import { versionsCheck } from '../checks/versions.ts';
import type { CheckResult } from '../lib/types.ts';
import { makeFakeRepo, type FakeRepo } from './helpers/fake-repo.ts';

let repo: FakeRepo;
const git = (...a: string[]) =>
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@fixtures.invalid', ...a], { cwd: repo.root, encoding: 'utf8' });

beforeEach(() => {
  repo = makeFakeRepo();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('tag', 'base');
});
afterEach(() => repo.cleanup());

const check = (base = 'base') => versionsCheck.run({ root: repo.root, base }) as CheckResult;
const manifest = (version: string) => ({ name: 'af-core', version, description: 'af-core plugin', author: { name: 'Test' }, license: 'MIT' });

test('no changes in plugins — clean', () => {
  repo.write('docs/notes.md', 'x\n');
  assert.deepEqual(check().errors, []);
});

test('a plugin changed without a version bump — error', () => {
  repo.write('plugins/af-core/hooks/x.ts', 'export {};\n');
  const r = check();
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0] ?? '', /^plugins\/af-core: 1 file\(s\) changed but the version is still 0\.1\.0/);
});

test('a plugin changed and the version bumped — clean (also after a commit)', () => {
  repo.write('plugins/af-core/hooks/y.ts', 'export {};\n');
  repo.write('plugins/af-core/.claude-plugin/plugin.json', manifest('0.1.1'));
  assert.deepEqual(check().errors, []);
  git('commit', '-qam', 'bump');
  assert.deepEqual(check().errors, []);
});

test('changes only in tests/, evals/ and README.md need no version', () => {
  repo.write('plugins/af-core/tests/x.test.ts', 'export {};\n');
  repo.write('plugins/af-core/evals/case/prompt.md', 'x\n');
  repo.write('plugins/af-core/README.md', '# af-core\nupdated\n');
  assert.deepEqual(check().errors, []);
});

test('a new plugin — no comparison', () => {
  repo.write('plugins/af-new/.claude-plugin/plugin.json', { ...manifest('0.1.0'), name: 'af-new' });
  assert.deepEqual(check().errors, []);
});

test('no base — a warning, not an error', () => {
  const r = check('missing-ref');
  assert.deepEqual(r.errors, []);
  assert.match(r.warnings[0] ?? '', /base missing-ref not found/);
});
