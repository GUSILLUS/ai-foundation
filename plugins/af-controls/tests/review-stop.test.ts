import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeReviewStop } from '../lib/review-stop.ts';
import { stagedTree, worktreeTree } from '../lib/shared/review-git.ts';
import { emptyRecord, recordPath, writeRecord } from '../lib/shared/review-record.ts';

const HOOK = path.join(import.meta.dirname, '..', 'hooks', 'turn.ts');

function setup() {
  // The canonical path, as git prints it: on Windows the temp folder can be an 8.3 short path, which only `.native` expands.
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'af-rstop-')));
  const data = mkdtempSync(path.join(tmpdir(), 'af-rstop-data-'));
  const env: NodeJS.ProcessEnv = { ...process.env, AF_DATA_DIR: data, CLAUDE_PLUGIN_DATA: path.join(data, 'plugin') };
  delete env.HC_TERMINAL_ID; // tests never ask the real herdr
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(root, 'README.md'), 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const h = makeReviewStop(env);
  const at = (hook_event_name: string, extra: Record<string, unknown> = {}) => h({ hook_event_name, session_id: 's-1', cwd: root, ...extra });
  return { root, data, env, git, at, h };
}

describe('worktreeTree', () => {
  const { root, data, git } = setup();
  after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  });
  test('covers untracked files, leaves the index alone, equals the staged tree once all is staged', () => {
    writeFileSync(path.join(root, 'src', 'b.ts'), 'export const b = 1;\n');
    const t = worktreeTree(root);
    assert.ok(t);
    assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'real index untouched');
    git('add', '-A');
    assert.equal(stagedTree(root), t);
    git('reset', '-q');
  });
  test('from a subfolder too', () => assert.equal(worktreeTree(path.join(root, 'src')), worktreeTree(root)));
  test('sees a same-size rewrite made in the same clock tick as the last index write (racy git)', () => {
    // The race, made deterministic: the file and the index share one timestamp, the rewrite keeps size, inode
    // and mtime; ctime is ignored so only git's racy-git check can catch it.
    git('config', 'core.trustctime', 'false');
    const file = path.join(root, 'src', 'a.ts');
    const index = path.join(root, '.git', 'index');
    const tick = Math.floor(Date.now() / 1000) - 60; // whole seconds: no sub-second rounding in utimes
    utimesSync(file, tick, tick);
    git('update-index', '--refresh'); // index entry now records mtime = tick
    const before = worktreeTree(root);
    writeFileSync(file, 'export const a = 2;\n'); // same size, same inode
    utimesSync(file, tick, tick);
    utimesSync(index, tick, tick); // the index was written in the same tick
    const after = worktreeTree(root);
    assert.ok(before && after);
    assert.notEqual(after, before, 'the rewrite must change the tree');
    git('checkout', '--', 'src/a.ts');
    git('config', '--unset', 'core.trustctime');
  });
});

describe('review trigger on Stop', () => {
  const { root, data, env, git, at, h } = setup();
  after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  });

  test('a turn that changed nothing passes', () => {
    assert.deepEqual(at('UserPromptSubmit'), { kind: 'pass' });
    assert.deepEqual(at('Stop'), { kind: 'pass' });
  });

  test('docs only (level 0–1) pass', () => {
    at('UserPromptSubmit');
    writeFileSync(path.join(root, 'README.md'), 'y\n');
    assert.deepEqual(at('Stop'), { kind: 'pass' });
  });

  test('a level 2 change blocks once, then a level 0–1 delta on top passes', () => {
    at('UserPromptSubmit');
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 2;\n');
    const r = at('Stop');
    assert.equal(r.kind, 'block');
    assert.match((r as { reason: string }).reason, /level 2 changes \(behavior change; src\/a\.ts\).*\/af-core:review/s);
    assert.deepEqual(at('Stop'), { kind: 'pass' }, 'same tree');
    at('UserPromptSubmit');
    writeFileSync(path.join(root, 'NOTES.md'), 'n\n');
    assert.deepEqual(at('Stop'), { kind: 'pass' }, 'docs on top of an asked tree');
  });

  test('a further level 2 change asks again; stop_hook_active passes', () => {
    at('UserPromptSubmit');
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 3;\n');
    assert.deepEqual(at('Stop', { stop_hook_active: true }), { kind: 'pass' });
    assert.equal(at('Stop').kind, 'block');
  });

  test('a tree that passed review passes', () => {
    at('UserPromptSubmit');
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 4;\n');
    git('add', '-A');
    const record = emptyRecord('main');
    record.passed.push({ tree: stagedTree(root)!, at: new Date().toISOString(), round: 1 });
    writeRecord(recordPath(root, 'main', env), record);
    assert.deepEqual(at('Stop'), { kind: 'pass' });
  });

  test('another session asks on its own', () => {
    h({ hook_event_name: 'UserPromptSubmit', session_id: 's-2', cwd: root });
    writeFileSync(path.join(root, 'src', 'c.ts'), 'export const c = 1;\n');
    assert.equal(h({ hook_event_name: 'Stop', session_id: 's-2', cwd: root }).kind, 'block');
  });

  test('a worker session passes; the lookup runs only when it would block', () => {
    let asked = 0;
    const w = makeReviewStop(env, () => (asked++, true));
    w({ hook_event_name: 'UserPromptSubmit', session_id: 's-w', cwd: root });
    assert.deepEqual(w({ hook_event_name: 'Stop', session_id: 's-w', cwd: root }), { kind: 'pass' }, 'nothing changed');
    assert.equal(asked, 0);
    writeFileSync(path.join(root, 'src', 'w.ts'), 'export const w = 1;\n');
    assert.deepEqual(w({ hook_event_name: 'Stop', session_id: 's-w', cwd: root }), { kind: 'pass' });
    assert.equal(asked, 1);
    rmSync(path.join(root, 'src', 'w.ts'));
  });

  test('switched off in config', () => {
    const cfg = path.join(data, 'config');
    mkdirSync(cfg, { recursive: true });
    writeFileSync(path.join(cfg, 'harness.json'), JSON.stringify({ review: { gate: false } }));
    const off = makeReviewStop(env);
    off({ hook_event_name: 'UserPromptSubmit', session_id: 's-3', cwd: root });
    writeFileSync(path.join(root, 'src', 'd.ts'), 'export const d = 1;\n');
    assert.deepEqual(off({ hook_event_name: 'Stop', session_id: 's-3', cwd: root }), { kind: 'pass' });
    rmSync(path.join(cfg, 'harness.json'));
  });

  test('outside a repo and bad input pass', () => {
    const plain = mkdtempSync(path.join(tmpdir(), 'af-norepo-'));
    assert.deepEqual(h({ hook_event_name: 'Stop', session_id: 's', cwd: plain }), { kind: 'pass' });
    assert.deepEqual(h({ hook_event_name: 'Stop' }), { kind: 'pass' });
  });

  test('entry point: Stop block is printed as a decision', () => {
    const sess = 'e-1';
    const run = (event: string) =>
      spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: event, session_id: sess, cwd: root }), encoding: 'utf8', timeout: 10_000, env });
    assert.equal(run('UserPromptSubmit').status, 0);
    writeFileSync(path.join(root, 'src', 'e.ts'), 'export const e = 1;\n');
    const r = run('Stop');
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, 'block');
    assert.match(out.reason, /\/af-core:review/);
  });
});
