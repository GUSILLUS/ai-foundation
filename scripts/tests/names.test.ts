import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { namesCheck } from '../checks/names.ts';
import { normalizeName, parseNamesList, plainMatcher, words } from '../lib/private-names.ts';
import type { CheckResult } from '../lib/types.ts';
import { makeFakeRepo, type FakeRepo } from './helpers/fake-repo.ts';

// Synthetic names only.
const LIST = '# synthetic client\nZorblax Labs\nqux_portal\n';
const ENV_KEYS = ['AF_PRIVATE_NAMES_FILE', 'CI'] as const;

let repo: FakeRepo;
let tmp: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  repo = makeFakeRepo();
  tmp = mkdtempSync(path.join(tmpdir(), 'af-names-'));
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  // Never read the real list on this machine.
  process.env.AF_PRIVATE_NAMES_FILE = path.join(tmp, 'absent.txt');
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  repo.cleanup();
  rmSync(tmp, { recursive: true, force: true });
});

function useList(text = LIST): void {
  const file = path.join(tmp, 'names.txt');
  writeFileSync(file, text);
  process.env.AF_PRIVATE_NAMES_FILE = file;
}

const run = (commits?: string[]): CheckResult =>
  namesCheck.run({ root: repo.root, ...(commits ? { commits } : {}) }) as CheckResult;

describe('normalization', () => {
  test('spelling variants give one value', () => {
    for (const v of ['qux_portal', 'qux-portal', 'QuxPortal', 'QUX PORTAL', 'qux.portal']) {
      assert.equal(normalizeName(v), 'quxportal', v);
    }
  });

  test('camelCase and acronyms split into words', () => {
    assert.deepEqual(words('getQuxPortalAPIClient'), ['get', 'qux', 'portal', 'api', 'client']);
  });

  test('matches a window of adjacent words, not part of a word', () => {
    const m = plainMatcher(parseNamesList(LIST));
    assert.ok(m.matches('deploy for zorblax-labs is green'));
    assert.ok(m.matches('const quxPortalUrl = 1'));
    assert.ok(!m.matches('zorblaxian labs'));
    assert.ok(!m.matches('portal only'));
  });

  test('a too-short name is a list error', () => {
    assert.equal(parseNamesList('ab\n').errors.length, 1);
  });
});

describe('names check', () => {
  test('no local list — skipped, also in CI', () => {
    assert.match(run().skipped ?? '', /no local names list/);
    process.env.CI = 'true';
    assert.match(run().skipped ?? '', /no local names list/);
  });

  test('finds a name and does not print it', () => {
    useList();
    repo.write('docs/notes.md', 'Checked on Qux-Portal.\n');
    const r = run();
    assert.equal(r.errors.length, 1, r.errors.join('\n'));
    assert.match(r.errors[0] ?? '', /^docs\/notes\.md:1: /);
    assert.ok(!r.errors.join('\n').toLowerCase().includes('qux'));
  });

  test('name in a file path', () => {
    useList();
    repo.write('docs/zorblax-labs.md', 'text\n');
    assert.ok(run().errors.some((e) => e.includes('name in file path')));
  });

  test('a clean repository passes', () => {
    useList();
    assert.deepEqual(run().errors, []);
  });

  test('commit messages', () => {
    useList();
    const git = (...a: string[]) =>
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@fixtures.invalid', ...a], { cwd: repo.root, encoding: 'utf8' });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    git('commit', '-q', '--allow-empty', '-m', 'feat: storage for qux portal');
    const r = run(['HEAD~1..HEAD']);
    assert.equal(r.errors.length, 1, r.errors.join('\n'));
    assert.match(r.errors[0] ?? '', /^commit [0-9a-f]+, line 1: /);
  });
});
