import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { transcriptDir } from '../lib/worker-close.ts';
import type { Run } from '../lib/worker.ts';
import { runTool } from '../lib/shared/hook-runtime.ts';
import { unregisteredDir } from '../lib/shared/project-registry.ts';
import { applySweep, formatSweep, planSweep, type SweepOptions } from '../lib/worktree-sweep.ts';

// Synthetic data only. Everything, the "system temp directory" included, lives under one test folder.
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'af-sweep-')));
after(() => rmSync(tmp, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' });

function setup(o: { live?: string[]; hcDown?: boolean } = {}) {
  const base = mkdtempSync(path.join(tmp, 'case-'));
  const claudeDir = path.join(base, 'claude');
  const env: NodeJS.ProcessEnv = { AF_DATA_DIR: path.join(base, 'data') };
  const worktreeDir = path.join(base, 'wt');
  const tempDir = path.join(base, 'systmp');
  /** A repository whose branch `fix/a` was merged (a merge commit) and deleted. */
  const repo = (dir: string, branch?: string) => {
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
    if (branch) {
      git(dir, 'checkout', '-q', '-b', branch);
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'work');
      git(dir, 'checkout', '-q', 'main');
      git(dir, 'merge', '-q', '--no-ff', branch);
      git(dir, 'branch', '-q', '-d', branch);
    }
    return dir;
  };
  /** A session that ran in `cwd` (after starting elsewhere in the same file, as a `cd` would record). */
  const transcript = (cwd: string, name = 's1') => {
    const dir = transcriptDir(claudeDir, cwd);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${name}.jsonl`), [{ cwd }, { cwd: path.join(cwd, 'sub') }].map((l) => JSON.stringify(l)).join('\n') + '\n');
    return dir;
  };
  const data = (cwd: string) => {
    const dir = unregisteredDir(cwd, env);
    mkdirSync(path.join(dir, 'reviews'), { recursive: true });
    writeFileSync(path.join(dir, 'reviews', 'fix_a.json'), '{}');
    return dir;
  };
  const calls: string[][] = [];
  const run: Run = (cmd, args, opts) => {
    if (cmd === 'git') return runTool(cmd, args, opts);
    calls.push([cmd, ...args]);
    if (cmd === 'claude') {
      rmSync(transcriptDir(claudeDir, args[1]!), { recursive: true, force: true });
      return { ok: true, stdout: '' };
    }
    if (o.hcDown) return { ok: false };
    return { ok: true, stdout: JSON.stringify({ terminals: (o.live ?? []).map((cwd) => ({ address: 't1', cwd: path.join(base, cwd), state: 'live' })) }) };
  };
  const options: SweepOptions = { claudeDir, env, worktreeDir, tempDirs: [tempDir] };
  return { base, claudeDir, env, worktreeDir, tempDir, repo, transcript, data, run, calls, options };
}

const skipped = (p: ReturnType<typeof planSweep>, dir: string) => p.skip.find((x) => x.dir === dir)?.reason ?? '';

describe('planSweep', () => {
  test('a removed worktree: transcripts and data move to the main checkout, found by repository name and branch', () => {
    const s = setup();
    const main = s.repo(path.join(s.base, 'code', 'shop'), 'fix/a');
    s.transcript(main);
    const wt = path.join(s.worktreeDir, 'shop', 'fix-a');
    const t = s.transcript(wt);
    const d = s.data(wt);
    const p = planSweep(s.options, s.run);
    assert.deepEqual(
      p.move.map((m) => [m.dir, m.to]).sort(),
      [[t, transcriptDir(s.claudeDir, main)], [d, unregisteredDir(main, s.env)]].sort(),
    );
    assert.ok(p.move.every((m) => m.files > 0 && m.bytes > 0));
    assert.equal(p.remove.length, 0);
    assert.ok(existsSync(t) && existsSync(d), 'planning changes nothing');
    assert.match(formatSweep(p), /move[\s\S]*total: 2 folder\(s\)/i);
  });
  test('no main checkout, two of them, or one without the branch: skipped', () => {
    const s = setup();
    const wt = path.join(s.worktreeDir, 'shop', 'fix-a');
    const t = s.transcript(wt);
    assert.match(skipped(planSweep(s.options, s.run), t), /main checkout/);
    s.transcript(s.repo(path.join(s.base, 'one', 'shop')));
    assert.match(skipped(planSweep(s.options, s.run), t), /main checkout/);
    s.transcript(s.repo(path.join(s.base, 'two', 'shop'), 'fix/a'));
    s.transcript(s.repo(path.join(s.base, 'three', 'shop'), 'fix/a'));
    assert.match(skipped(planSweep(s.options, s.run), t), /2 repositories/);
  });
  test('a branch whose name only starts like the piece is no evidence', () => {
    const s = setup();
    s.transcript(s.repo(path.join(s.base, 'code', 'shop'), 'fix/a-2'));
    const t = s.transcript(path.join(s.worktreeDir, 'shop', 'fix-a'));
    assert.match(skipped(planSweep(s.options, s.run), t), /main checkout/);
  });
  test('an existing folder, a live terminal, herdr silent and an unknown working folder are skipped', () => {
    const s = setup({ live: ['wt/shop/fix-a'] });
    s.transcript(s.repo(path.join(s.base, 'code', 'shop'), 'fix/a'));
    const live = s.transcript(path.join(s.worktreeDir, 'shop', 'fix-a'));
    mkdirSync(path.join(s.worktreeDir, 'shop', 'fix-b'), { recursive: true });
    const here = s.transcript(path.join(s.worktreeDir, 'shop', 'fix-b'));
    const blank = path.join(s.claudeDir, 'projects', '-nowhere');
    mkdirSync(blank, { recursive: true });
    const p = planSweep(s.options, s.run);
    assert.match(skipped(p, live), /live terminal/);
    assert.match(skipped(p, here), /still exists/);
    assert.match(skipped(p, blank), /working folder unknown/);
    const down = setup({ hcDown: true });
    const t = down.transcript(path.join(down.tempDir, 'x'));
    assert.match(skipped(planSweep(down.options, down.run), t), /herdr did not answer/);
  });
  test('a vanished folder under the temp directory is a leftover to delete; elsewhere it is skipped', () => {
    const s = setup();
    const t = s.transcript(path.join(s.tempDir, 'x'));
    const d = s.data(path.join(s.tempDir, 'x'));
    const other = s.transcript(path.join(s.base, 'gone'));
    const p = planSweep(s.options, s.run);
    assert.deepEqual(p.remove.map((r) => r.dir).sort(), [t, d].sort());
    assert.match(skipped(p, other), /not under/);
  });
});

describe('applySweep', () => {
  function both() {
    const s = setup();
    const main = s.repo(path.join(s.base, 'code', 'shop'), 'fix/a');
    s.transcript(main, 'm1');
    const wt = s.transcript(path.join(s.worktreeDir, 'shop', 'fix-a'), 'w1');
    const temp = s.transcript(path.join(s.tempDir, 'x'));
    const tempData = s.data(path.join(s.tempDir, 'x'));
    return { s, main, wt, temp, tempData };
  }
  test('moves only; deleting needs its own flag', () => {
    const { s, main, wt, temp, tempData } = both();
    applySweep(planSweep(s.options, s.run), { deleteTemp: false }, s.options, s.run);
    assert.ok(!existsSync(wt));
    assert.ok(existsSync(path.join(transcriptDir(s.claudeDir, main), 'w1.jsonl')));
    assert.ok(existsSync(temp) && existsSync(tempData));
    assert.ok(!s.calls.some((c) => c[0] === 'claude'));
  });
  test('with the flag: temp transcripts through `claude purge`, temp data folders removed', () => {
    const { s, temp, tempData } = both();
    const out = applySweep(planSweep(s.options, s.run), { deleteTemp: true }, s.options, s.run);
    assert.ok(s.calls.some((c) => c.join(' ') === `claude purge ${path.join(s.tempDir, 'x')} --yes`));
    assert.ok(!existsSync(temp) && !existsSync(tempData));
    assert.match(out, /deleted 2 folder\(s\)/);
  });
  test('a failed purge leaves the folder and says so', () => {
    const { s, temp } = both();
    const failing: Run = (c, a, o) => (c === 'claude' ? { ok: false } : s.run(c, a, o));
    const out = applySweep(planSweep(s.options, failing), { deleteTemp: true }, s.options, failing);
    assert.ok(existsSync(temp));
    assert.match(out, /claude purge.*failed/);
    assert.ok(readFileSync(path.join(temp, 's1.jsonl'), 'utf8').length > 0);
  });
});

test('worker.ts sweep: refuses unknown flags and --delete-temp without --apply; lists and changes nothing by default', () => {
  const s = setup();
  const t = s.transcript(path.join(s.base, 'gone'));
  const script = path.join(import.meta.dirname, '..', 'scripts', 'worker.ts');
  const env = { ...process.env, ...s.env, CLAUDE_CONFIG_DIR: s.claudeDir };
  const cli = (...args: string[]) => spawnSync(process.execPath, [script, 'sweep', ...args], { env, encoding: 'utf8' });
  assert.equal(cli('--delete-temp').status, 2);
  assert.equal(cli('--force').status, 2);
  const r = cli();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Nothing was changed/);
  assert.ok(existsSync(t));
});
