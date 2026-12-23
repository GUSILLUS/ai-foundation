import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeCall, reviewGate } from '../lib/guard/rules.ts';
import { checkCommit, parseGitCommit } from '../lib/guard/review-gate.ts';
import { stagedTree } from '../lib/shared/review-git.ts';
import { emptyRecord, recordPath, writeRecord } from '../lib/shared/review-record.ts';

describe('parseGitCommit', () => {
  const p = (cmd: string) => parseGitCommit(cmd.split(' '), '/repo');
  test('only git commit', () => {
    assert.equal(p('git status'), null);
    assert.equal(p('npm commit'), null);
    assert.deepEqual(p('git commit -m msg'), { dir: undefined, unstaged: false, dryRun: false });
  });
  test('global options before the subcommand', () => {
    assert.deepEqual(p('git -C sub -c user.name=x commit -m msg'), { dir: path.resolve('/repo', 'sub'), unstaged: false, dryRun: false });
    assert.equal(p('git --no-pager log')?.dryRun, undefined);
  });
  test('a redirection is not a pathspec', () => {
    for (const c of ['git commit -m x 2>&1', 'git commit -m x >log', 'git commit -m x > log', 'git commit > log -m x', 'git commit -m x &>log', 'git commit -m x -- 2>&1']) assert.equal(p(c)?.unstaged, false, c);
    for (const c of ['git commit -m x src/a.ts 2>&1', 'git commit -m x > log src/a.ts', 'git commit -m x -- a.ts > log']) assert.equal(p(c)?.unstaged, true, c);
    // a message that starts like a redirection is still the value of -m
    assert.equal(parseGitCommit(['git', 'commit', '-m', '>', 'a.ts'], '/repo')?.unstaged, true);
  });
  test('options that take unstaged changes', () => {
    for (const c of ['git commit -a -m x', 'git commit -am x', 'git commit --all', 'git commit src/a.ts', 'git commit -m x -- a.ts', 'git commit --patch', 'git commit -o a']) {
      assert.equal(p(c)?.unstaged, true, c);
    }
  });
  test('values are not pathspecs', () => {
    for (const c of ['git commit -m all', 'git commit -F msg.txt', 'git commit --message hello', 'git commit --author me -m x', 'git commit -C HEAD', 'git commit -Ssomekey -m x', 'git commit -m --']) {
      assert.equal(p(c)?.unstaged, false, c);
    }
  });
  test('dry run', () => {
    assert.equal(p('git commit --dry-run')?.dryRun, true);
  });
});

describe('review-gate on a repository', () => {
  // The canonical path, as git prints it: on Windows the temp folder can be an 8.3 short path, which only `.native` expands.
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'af-gate-')));
  const data = mkdtempSync(path.join(tmpdir(), 'af-gate-data-'));
  after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  });
  const env = { ...process.env, AF_DATA_DIR: data };
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(root, 'README.md'), 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');

  const gate = (cmd: string) => reviewGate(makeCall('Bash', { command: cmd }, root, env));

  test('docs and comments pass (level 0–1)', () => {
    writeFileSync(path.join(root, 'README.md'), 'y\n');
    git('add', 'README.md');
    assert.equal(gate('git commit -m docs'), null);
    git('commit', '-q', '-m', 'docs');
  });

  test('a level 2 change is denied until its tree passed', () => {
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 2;\n');
    git('add', '.');
    const r = gate('git add . && git commit -m change');
    assert.ok(r && 'rule' in r && r.rule === 'review-gate', JSON.stringify(r));
    assert.match((r as { reason: string }).reason, /level 2 \(behavior change\).*\/af-core:review/);

    const record = emptyRecord('main');
    record.passed.push({ tree: stagedTree(root)!, at: new Date().toISOString(), round: 1 });
    writeRecord(recordPath(root, 'main', env), record);
    assert.equal(gate('git commit -m change'), null);
    // `-a` with nothing unstaged is the same commit
    assert.equal(gate('git commit -am change'), null);
  });

  test('docs added on top of a passed tree pass without a new review', () => {
    writeFileSync(path.join(root, 'NOTES.md'), 'x\n');
    git('add', '.');
    assert.equal(gate('git commit -m change'), null);
    git('rm', '-q', '--cached', 'NOTES.md');
    rmSync(path.join(root, 'NOTES.md'));
  });

  test('changing the staged tree after review needs review again', () => {
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 3;\n');
    git('add', '.');
    assert.ok(gate('git commit -m change'));
  });

  test('`-a` with a level 2 unstaged change is denied; a dry run passes', () => {
    git('reset', '-q');
    const r = gate('git commit -am change');
    assert.match((r as { reason: string }).reason, /not staged/);
    assert.equal(gate('git commit --dry-run'), null);
  });

  test('switched off in config', () => {
    mkdirSync(path.join(data, 'config'), { recursive: true });
    writeFileSync(path.join(data, 'config', 'harness.json'), JSON.stringify({ review: { gate: false } }));
    assert.equal(gate('git commit -am change'), null);
    rmSync(path.join(data, 'config'), { recursive: true });
  });

  test('outside a repository and for other commands', () => {
    assert.equal(checkCommit({ unstaged: false, dryRun: false }, tmpdir(), env), null);
    assert.equal(gate('git status'), null);
  });

  // The guard runs before the command: `git add x && git commit` is checked while x is still unmerged.
  test('a commit while the index has merge conflicts is denied, not skipped', () => {
    git('add', '.');
    git('commit', '-q', '-m', 'wip');
    for (const [file, level] of [['src/a.ts', 'code'], ['README.md', 'docs']] as const) {
      git('checkout', '-q', '-b', `side-${level}`);
      writeFileSync(path.join(root, file), 'export const a = 10;\n');
      git('commit', '-q', '-am', 'side');
      git('checkout', '-q', 'main');
      writeFileSync(path.join(root, file), 'export const a = 11;\n');
      git('commit', '-q', '-am', 'main');
      assert.throws(() => git('merge', '-q', `side-${level}`));
      const r = gate(`git add ${file} && git commit --no-edit`);
      assert.ok(r && 'rule' in r && r.rule === 'review-gate', `${level}: ${JSON.stringify(r)}`);
      assert.match((r as { reason: string }).reason, /merge conflicts.*separate command/);
      git('merge', '--abort');
    }
  });

  test('an unreadable record degrades', () => {
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 20;\n');
    git('add', '.');
    writeFileSync(recordPath(root, 'main', env), '{broken');
    const r = gate('git commit -m change');
    assert.ok(r && 'degrade' in r, JSON.stringify(r));
  });
});
