import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DRIFT_TEXT, describeDrift, makeDriftHandler, statusPath, workerWorktree } from '../lib/drift.ts';
import type { Snapshot } from '../lib/drift.ts';

const HOOK = path.join(import.meta.dirname, '..', 'hooks', 'turn.ts');
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };

function tempEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const dir = mkdtempSync(path.join(tmpdir(), 'af-drift-'));
  return { ...process.env, ...GIT_ENV, AF_DATA_DIR: path.join(dir, 'data'), CLAUDE_PLUGIN_DATA: path.join(dir, 'plugin'), ...extra };
}

function repo(at?: string): string {
  const dir = at ?? mkdtempSync(path.join(tmpdir(), 'af-drift-repo-'));
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, env: { ...process.env, ...GIT_ENV }, stdio: 'ignore' });
  git('init', '-q');
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return dir;
}
const git = (dir: string, ...a: string[]) => execFileSync('git', a, { cwd: dir, env: { ...process.env, ...GIT_ENV }, stdio: 'ignore' });

describe('describeDrift', () => {
  const s = (head: string, status: string[]): Snapshot => ({ top: '/r', head, status });
  test('no change → null', () => assert.equal(describeDrift(s('a', [' M x']), s('a', [' M x'])), null));
  test('other repo → null', () => assert.equal(describeDrift(s('a', []), { top: '/other', head: 'b', status: [] }), null));
  test('HEAD moved, new and reverted paths', () => {
    const t = describeDrift(s('aaaaaaaaaaaaaaaa', [' M old.ts', ' M same.ts']), s('bbbbbbbbbbbbbbbb', [' M same.ts', '?? new.ts', 'R  a.ts -> b.ts']))!;
    assert.ok(t.startsWith(DRIFT_TEXT));
    assert.match(t, /HEAD moved: aaaaaaaaaaaa → bbbbbbbbbbbb/);
    assert.match(t, /- new\.ts/);
    assert.match(t, /- b\.ts/);
    assert.match(t, /- old\.ts \(reverted\)/);
    assert.doesNotMatch(t, /same\.ts/);
  });
  test('status code change of one path is listed once', () => {
    const t = describeDrift(s('a', [' M x.ts']), s('a', ['MM x.ts']))!;
    assert.equal(t.match(/x\.ts/g)?.length, 1);
    assert.doesNotMatch(t, /reverted/);
  });
  test('at most 20 paths', () => {
    const many = Array.from({ length: 25 }, (_, i) => `?? f${i}.ts`);
    const t = describeDrift(s('a', []), s('a', many))!;
    assert.equal(t.split('\n').filter((l) => /^- f\d+\.ts$/.test(l)).length, 20);
    assert.match(t, /… and 5 more/);
  });
  test('statusPath', () => {
    assert.equal(statusPath(' M src/x.ts'), 'src/x.ts');
    assert.equal(statusPath('R  a -> b'), 'b');
  });
});

describe('workerWorktree', () => {
  const root = path.resolve('/fixtures/wt');
  test('inside a worktree', () => assert.equal(workerWorktree(path.join(root, 'app', 'feat-x', 'src'), root), path.join(root, 'app', 'feat-x')));
  test('repo folder only or outside → null', () => {
    assert.equal(workerWorktree(path.join(root, 'app'), root), null);
    assert.equal(workerWorktree(path.resolve('/fixtures/other'), root), null);
    assert.equal(workerWorktree(root, root), null);
  });
});

describe('drift handler', () => {
  test('no snapshot yet → pass; change after Stop → context once', () => {
    const env = tempEnv();
    const dir = repo();
    const h = makeDriftHandler(env);
    const at = (hook_event_name: string) => h({ hook_event_name, session_id: 's-1', cwd: dir });
    assert.deepEqual(at('UserPromptSubmit'), { kind: 'pass' });
    assert.deepEqual(at('Stop'), { kind: 'pass' });
    assert.deepEqual(at('UserPromptSubmit'), { kind: 'pass' }, 'nothing changed');
    writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
    git(dir, 'commit', '-q', '-am', 'outside');
    writeFileSync(path.join(dir, 'b.txt'), 'new\n');
    const out = at('UserPromptSubmit');
    assert.equal(out.kind, 'context');
    assert.match((out as { text: string }).text, /HEAD moved: .*\n.*\n- b\.txt/s);
    assert.deepEqual(at('UserPromptSubmit'), { kind: 'pass' }, 'reported once per change');
  });

  test('outside a repo → pass', () => {
    const h = makeDriftHandler(tempEnv());
    assert.deepEqual(h({ hook_event_name: 'Stop', session_id: 's', cwd: mkdtempSync(path.join(tmpdir(), 'af-norepo-')) }), { kind: 'pass' });
  });

  test('stranded worktree notice once per session', () => {
    // The canonical path, as git prints it: on Windows the temp folder can be an 8.3 short path, which only `.native` expands.
    const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'af-wtroot-')));
    const dir = repo(path.join(base, 'app', 'feat-x'));
    const env = tempEnv();
    const cfgDir = path.join(env.AF_DATA_DIR!, 'config');
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(path.join(cfgDir, 'harness.json'), JSON.stringify({ worktreeDir: base }));
    const h = makeDriftHandler(env);
    assert.deepEqual(h({ hook_event_name: 'Stop', session_id: 'w', cwd: dir }), { kind: 'pass' }, 'clean tree');
    writeFileSync(path.join(dir, 'c.txt'), 'x\n');
    const out = h({ hook_event_name: 'Stop', session_id: 'w', cwd: dir });
    assert.equal(out.kind, 'context');
    assert.match((out as { notice: string }).notice, /uncommitted changes in worktree .*feat-x \(1 paths\)/);
    assert.deepEqual(h({ hook_event_name: 'Stop', session_id: 'w', cwd: dir }), { kind: 'pass' });
  });

  test('bad input degrades', () => {
    const h = makeDriftHandler(tempEnv());
    assert.equal(h({ hook_event_name: 'Stop', session_id: 's' }).kind, 'degrade');
    assert.equal(h({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/' }).kind, 'degrade');
  });
});

describe('entry point', () => {
  const run = (stdin: string, env: NodeJS.ProcessEnv) => spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', timeout: 10_000, env });
  test('Stop in a repo: exit 0, no output', () => {
    const r = run(JSON.stringify({ hook_event_name: 'Stop', session_id: 'e', cwd: repo() }), tempEnv());
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '');
  });
  test('garbage stdin degrades', () => {
    const r = run('not json{', tempEnv());
    assert.equal(r.status, 0);
    assert.match(JSON.parse(r.stdout).systemMessage, /check skipped/);
  });
});
