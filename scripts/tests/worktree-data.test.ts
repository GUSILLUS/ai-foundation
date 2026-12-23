import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { findMainCheckout, projectData, unregisteredDir } from '../../shared/project-registry.ts';
import { projectDataDir, recordPath } from '../../shared/review-record.ts';

// Synthetic data only.
// The canonical path, as git prints it: on Windows the temp folder can be an 8.3 short path, which only `.native` expands.
const tmp = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'af-wtdata-')));
after(() => rmSync(tmp, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' });

function setup() {
  const base = mkdtempSync(path.join(tmp, 'case-'));
  const root = path.join(base, 'shop');
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(root, 'a.ts'), 'a\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  const wt = path.join(base, 'wt', 'shop', 'fix-a');
  git(root, 'worktree', 'add', '-q', '-b', 'fix/a', wt);
  return { base, root, wt, env: { AF_DATA_DIR: path.join(base, 'data') } as NodeJS.ProcessEnv };
}

describe('findMainCheckout', () => {
  test('a linked worktree (and a folder inside it) gives the main checkout; the main checkout gives itself', () => {
    const s = setup();
    mkdirSync(path.join(s.wt, 'src'));
    assert.equal(findMainCheckout(path.join(s.wt, 'src')), s.root);
    assert.equal(findMainCheckout(s.root), s.root);
  });
  test('a submodule keeps its own root; a folder outside git gives undefined', () => {
    const s = setup();
    const other = setup();
    git(s.root, 'submodule', 'add', '-q', other.root, 'lib');
    assert.equal(findMainCheckout(path.join(s.root, 'lib')), path.join(s.root, 'lib'));
    assert.equal(findMainCheckout(s.base), undefined);
  });
});

describe('projectData', () => {
  test('review records of the lead and a worker share the folder, one file per branch', () => {
    const s = setup();
    const lead = recordPath(s.root, 'main', s.env);
    const worker = recordPath(s.wt, 'fix/a', s.env);
    assert.equal(path.dirname(lead), path.dirname(worker));
    assert.notEqual(lead, worker);
  });
  test('detached HEAD: each linked worktree has its own record, also with equal folder names; the main checkout keeps detached.json', () => {
    const s = setup();
    const one = path.join(s.base, 'one', 'probe');
    const two = path.join(s.base, 'two', 'probe');
    git(s.root, 'worktree', 'add', '-q', '--detach', one);
    git(s.root, 'worktree', 'add', '-q', '--detach', two);
    const files = [s.root, one, two].map((d) => recordPath(d, 'detached', s.env));
    assert.equal(new Set(files).size, 3);
    assert.equal(new Set(files.map((f) => path.dirname(f))).size, 1);
    assert.equal(path.basename(files[0]!), 'detached.json');
    assert.equal(path.basename(files[1]!), 'detached@probe.json');
    assert.equal(recordPath(path.join(one, '.'), 'detached', s.env), files[1], 'stable for the same worktree');
    assert.notEqual(recordPath(s.root, 'detached@probe', s.env), files[1], 'no branch name gives the same file');
  });
  test('detached HEAD in a worktree with its own old folder: the record written there before is still used', () => {
    const s = setup();
    const old = path.join(unregisteredDir(s.wt, s.env), 'reviews');
    mkdirSync(old, { recursive: true });
    assert.equal(recordPath(s.wt, 'detached', s.env), path.join(old, 'detached.json'));
  });
  test('unregistered: a worktree uses the main checkout folder', () => {
    const s = setup();
    assert.equal(projectData(s.wt, s.env).dir, unregisteredDir(s.root, s.env));
    assert.equal(projectData(s.wt, s.env).entry, undefined);
    assert.equal(projectDataDir(s.wt, s.env), unregisteredDir(s.root, s.env));
  });
  test('registered by path: a worktree outside the registered path uses the project folder', () => {
    const s = setup();
    mkdirSync(s.env.AF_DATA_DIR!, { recursive: true });
    writeFileSync(path.join(s.env.AF_DATA_DIR!, 'projects.json'), JSON.stringify({ projects: [{ client: 'acme', project: 'shop', paths: [s.root] }] }));
    assert.equal(projectData(s.wt, s.env).dir, path.join(s.env.AF_DATA_DIR!, 'projects', 'acme', 'shop'));
    assert.equal(projectData(s.wt, s.env).entry?.project, 'shop');
  });
  test('an old per-worktree folder that already holds the area is still used', () => {
    const s = setup();
    const old = unregisteredDir(s.wt, s.env);
    mkdirSync(path.join(old, 'reviews'), { recursive: true });
    assert.equal(projectData(s.wt, s.env, 'reviews').dir, old);
    assert.equal(projectData(s.wt, s.env, 'handoff').dir, unregisteredDir(s.root, s.env));
    assert.equal(projectDataDir(s.wt, s.env), old);
  });
});
