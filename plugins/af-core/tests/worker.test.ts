import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyRoles, checkRoles, renderRole, templatesDir } from '../lib/roles.ts';
import { runTool } from '../lib/shared/hook-runtime.ts';
import { formatStart, mainCheckout, nameProblem, piece, type Run, startWorker, templateBody, trustKeys } from '../lib/worker.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'af-worker-')));
after(() => rmSync(tmp, { recursive: true, force: true }));

// The folder-trust prompt as Claude Code v2.1 shows it in a herdr terminal (synthetic path).
const TRUST_SCREEN = [
  ' Accessing workspace:',
  ' /tmp/example/wt',
  ' Quick safety check: Is this a project you created or one you trust?',
  " Claude Code'll be able to read, edit, and execute files here.",
  ' Security guide',
  ' ❯ No, exit',
  '   Yes, I trust this folder',
  ' enter to confirm · esc to cancel',
].join('\n');

describe('names and paths', () => {
  test('names: hc charset, no id shapes', () => {
    assert.equal(nameProblem('login-redirect'), undefined);
    assert.equal(nameProblem('w1'), undefined);
    assert.match(nameProblem('t1')!, /terminal id/);
    assert.match(nameProblem('t12b')!, /terminal id/);
    assert.match(nameProblem('Login')!, /a-z/);
    assert.match(nameProblem('-x')!, /a-z/);
    assert.match(nameProblem('a'.repeat(33))!, /1–32/);
  });

  test('main checkout is the first worktree line', () => {
    assert.equal(mainCheckout('worktree /r/main\nHEAD abc\nbranch refs/heads/main\n\nworktree /w/x\nHEAD def\n'), '/r/main');
    assert.equal(mainCheckout(''), undefined);
  });

  test('piece follows the naming convention', () => {
    const p = piece('/src/shop', 'fix', 'login-redirect', '/home/u/.herdr/worktrees');
    assert.equal(p.branch, 'fix/login-redirect');
    assert.equal(p.worktree, path.join('/home/u/.herdr/worktrees', 'shop', 'fix-login-redirect'));
    assert.equal(p.space, 'wt-shop-fix-login-redirect');
    assert.equal(p.tab, 'tb-login-redirect');
  });
});

describe('trust prompt', () => {
  test('cursor on "No, exit" → down, enter', () => {
    assert.deepEqual(trustKeys(TRUST_SCREEN), ['down', 'enter']);
  });
  test('cursor already on "Yes" → enter', () => {
    assert.deepEqual(trustKeys(TRUST_SCREEN.replace(' ❯ No, exit', '   No, exit').replace('   Yes, I trust', ' ❯ Yes, I trust')), ['enter']);
  });
  test('any other screen → no keys', () => {
    assert.equal(trustKeys('❯ Try "edit <filepath> to…"'), undefined);
    assert.equal(trustKeys(TRUST_SCREEN.replace('❯', ' ')), undefined);
  });
});

/** A git repo with one commit, a brief, and a fake hc that records its calls. */
function setup(
  opts: { templates?: string[]; runFails?: boolean; runStarts?: boolean; status?: string; screens?: string[]; terminals?: () => unknown[] } = {},
) {
  const base = mkdtempSync(path.join(tmp, 'case-'));
  const root = path.join(base, 'shop');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const brief = path.join(base, 'brief.md');
  writeFileSync(brief, '# brief\n');
  const calls: string[][] = [];
  const screens = [...(opts.screens ?? [])];
  const run: Run = (cmd, args, o) => {
    if (cmd !== 'hc') return runTool(cmd, args, o);
    calls.push(args);
    const out = (v: unknown) => ({ ok: true as const, stdout: typeof v === 'string' ? v : JSON.stringify(v) });
    switch (args[0]) {
      case 'templates':
        return out({ templates: (opts.templates ?? ['worker']).map((name) => ({ name })) });
      case 'ls':
        return out({ terminals: opts.terminals?.() ?? [] });
      case 'get':
        return opts.runStarts && calls.some((c) => c[0] === 'run') ? out({ address: 't9' }) : { ok: false };
      case 'run':
        return opts.runFails ? { ok: false } : out({ address: 't9', name: args[args.indexOf('--name') + 1], state: 'live' });
      case 'wait':
        return out({ status: opts.status ?? 'working', terminal: 't9' });
      case 'read':
        return out(screens.shift() ?? '');
      case 'keys':
      case 'send':
        return out({});
      default:
        return { ok: false };
    }
  };
  return { base, root, brief, calls, run, worktreeDir: path.join(base, 'wt') };
}

describe('start', () => {
  test('creates branch and worktree, starts the worker with parent, labels and the brief', () => {
    const s = setup();
    const r = startWorker({ type: 'fix', name: 'login-redirect', brief: s.brief, cwd: path.join(s.root, 'src'), lead: 't3', worktreeDir: s.worktreeDir }, s.run);
    assert.ok(r.ok, JSON.stringify(r));
    const wt = path.join(s.worktreeDir, 'shop', 'fix-login-redirect');
    assert.equal(r.piece.worktree, wt);
    assert.ok(existsSync(path.join(wt, 'src', 'a.ts')));
    assert.equal(execFileSync('git', ['-C', wt, 'branch', '--show-current'], { encoding: 'utf8' }).trim(), 'fix/login-redirect');
    assert.equal(r.cwd, path.join(wt, 'src'), 'same subfolder as the lead');
    const runCall = s.calls.find((c) => c[0] === 'run')!;
    for (const flag of ['--bg', '--rm', '--outlive-parent']) assert.ok(runCall.includes(flag), flag);
    assert.equal(runCall[runCall.indexOf('--parent') + 1], 't3');
    assert.ok(runCall.includes('herdr.space=wt-shop-fix-login-redirect'));
    assert.ok(runCall.includes('herdr.tab=tb-login-redirect'));
    assert.ok(runCall.includes('harness.role=worker'));
    assert.ok(!runCall.includes('--no-parent'));
    assert.equal(runCall.at(-2), 'worker');
    assert.equal(runCall.at(-1), `Read the brief ${s.brief} and do exactly that task.`);
    assert.equal(r.trust, 'not-asked');
    assert.ok(!s.calls.some((c) => c[0] === 'keys'));
  });

  test('answers the trust prompt, then sends the swallowed first message again', () => {
    const s = setup({ status: 'blocked', screens: [TRUST_SCREEN, '❯ '] });
    const r = startWorker(
      { type: 'feat', name: 'w1', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir, standingPrompt: 'You are a worker.\n' },
      s.run,
    );
    assert.ok(r.ok);
    assert.equal(r.trust, 'answered');
    assert.deepEqual(s.calls.find((c) => c[0] === 'keys'), ['keys', 'w1', 'down', 'enter']);
    assert.deepEqual(s.calls.find((c) => c[0] === 'send'), ['send', 'w1', `You are a worker.\n\nRead the brief ${s.brief} and do exactly that task.`]);
    assert.deepEqual(r.notes, []);
  });

  test('trust prompt still on screen after the keys: a note, nothing sent', () => {
    const s = setup({ status: 'blocked', screens: [TRUST_SCREEN, TRUST_SCREEN] });
    const r = startWorker({ type: 'feat', name: 'w3', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir }, s.run);
    assert.ok(r.ok);
    assert.ok(!s.calls.some((c) => c[0] === 'send'));
    assert.match(r.notes[0]!, /still on screen/);
  });

  test('template body drops the front matter', () => {
    assert.equal(templateBody('---\nname: worker\ncommand: claude\n---\n\nYou are a worker.\n'), 'You are a worker.');
    assert.equal(templateBody('no front matter'), 'no front matter');
  });

  test('blocked on something else: no keys, a note', () => {
    const s = setup({ status: 'blocked', screens: ['Allow this command? 1. Yes 2. No'] });
    const r = startWorker({ type: 'feat', name: 'w2', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir }, s.run);
    assert.ok(r.ok);
    assert.ok(!s.calls.some((c) => c[0] === 'keys'));
    assert.match(r.notes[0]!, /not the trust prompt/);
  });

  test('hc run fails → worktree and branch rolled back', () => {
    const s = setup({ runFails: true });
    const r = startWorker({ type: 'fix', name: 'x1', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir }, s.run);
    assert.equal(r.ok, false);
    assert.ok(!existsSync(path.join(s.worktreeDir, 'shop', 'fix-x1')));
    assert.equal(execFileSync('git', ['-C', s.root, 'branch', '--list', 'fix/x1'], { encoding: 'utf8' }).trim(), '');
  });

  test('hc run times out but the terminal exists → worktree kept', () => {
    const s = setup({ runFails: true, runStarts: true });
    const r = startWorker({ type: 'fix', name: 'x2', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir }, s.run);
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /was kept/);
    assert.ok(existsSync(path.join(s.worktreeDir, 'shop', 'fix-x2')));
  });

  test('refusals', () => {
    const s = setup();
    const o = { type: 'fix', name: 'ok-name', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir };
    const reason = (over: Partial<typeof o>, run = s.run) => {
      const r = startWorker({ ...o, ...over }, run);
      assert.equal(r.ok, false);
      return (r as { reason: string }).reason;
    };
    assert.match(reason({ type: 'hotfix' }), /use one of/);
    assert.match(reason({ name: 't4' }), /terminal id/);
    assert.match(reason({ lead: undefined as unknown as string }), /not an hc terminal[\s\S]*herdr-app terminal/);
    assert.match(reason({ brief: path.join(s.base, 'nope.md') }), /brief not found/);
    assert.match(reason({ cwd: s.base }), /not inside a git repository/);
    assert.match(reason({}, setup({ templates: [] }).run), /setup/);
    execFileSync('git', ['-C', s.root, 'branch', 'fix/ok-name']);
    assert.match(reason({}), /already exists/);
    assert.ok(!s.calls.some((c) => c[0] === 'run'), 'nothing started on refusal');
  });
});

describe('start on a closed piece', () => {
  /** A piece whose worker was closed: branch and worktree kept, as `close` leaves them. */
  function closed(opts: Parameters<typeof setup>[0] = {}) {
    const s = setup(opts);
    const wt = path.join(s.worktreeDir, 'shop', 'fix-again');
    execFileSync('git', ['-C', s.root, 'worktree', 'add', '-q', '-b', 'fix/again', wt]);
    const o = { type: 'fix', name: 'again', brief: s.brief, cwd: path.join(s.root, 'src'), lead: 't3', worktreeDir: s.worktreeDir };
    return { ...s, wt, o };
  }
  const labels = (c: string[]) => [c[c.indexOf('--parent') + 1], ...c.filter((x) => x.startsWith('herdr.') || x.startsWith('harness.'))];

  test('(a) reuses the worktree: no git worktree add, same labels and parent as a fresh start', () => {
    const fresh = setup();
    const f = startWorker({ type: 'fix', name: 'again', brief: fresh.brief, cwd: path.join(fresh.root, 'src'), lead: 't3', worktreeDir: fresh.worktreeDir }, fresh.run);
    assert.ok(f.ok);
    assert.equal(f.worktree, 'created');

    const git: string[][] = [];
    const s = closed({ terminals: () => [{ address: 't7', name: 'again', cwd: path.join(s.wt, 'src'), state: 'finished' }] });
    writeFileSync(path.join(s.wt, 'src', 'a.ts'), 'export const a = 2;\n');
    const run: Run = (cmd, args, o) => (cmd === 'git' && git.push(args), s.run(cmd, args, o));
    const r = startWorker(s.o, run);
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.worktree, 'reused');
    assert.equal(r.piece.worktree, s.wt);
    assert.equal(r.cwd, path.join(s.wt, 'src'));
    assert.ok(!git.some((a) => a.includes('worktree') && a.includes('add')), 'no git worktree add');
    assert.deepEqual(labels(s.calls.find((c) => c[0] === 'run')!), labels(fresh.calls.find((c) => c[0] === 'run')!));
    assert.match(r.notes.join('\n'), /uncommitted changes/);
    assert.match(formatStart(r), /\(reused\)/);
    assert.match(formatStart(f), /\(created\)/);
  });

  test('(b) a live terminal inside the worktree → refused, close it first', () => {
    const s = closed({ terminals: () => [{ address: 't7', name: 'other', cwd: path.join(s.wt, 'src'), state: 'live' }] });
    const r = startWorker(s.o, s.run);
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /t7|other/);
    assert.match((r as { reason: string }).reason, /close it first/);
    assert.ok(!s.calls.some((c) => c[0] === 'run'));
  });

  test('a terminal still named like the worker → refused, close it first', () => {
    const s = closed({ runStarts: true });
    const run: Run = (cmd, args, o) => (cmd === 'hc' && args[0] === 'get' ? { ok: true, stdout: '{"address":"t7"}' } : s.run(cmd, args, o));
    const r = startWorker(s.o, run);
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /named again already exists: close it first/);
  });

  test('(c) the folder exists but is not the worktree of the branch → refused', () => {
    const s = setup();
    execFileSync('git', ['-C', s.root, 'branch', 'fix/again']);
    mkdirSync(path.join(s.worktreeDir, 'shop', 'fix-again'), { recursive: true });
    const r = startWorker({ type: 'fix', name: 'again', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir }, s.run);
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /worktree folder already exists/);
    assert.ok(!s.calls.some((c) => c[0] === 'run'));
  });

  test('(c) the branch is checked out elsewhere → refused', () => {
    const s = setup();
    execFileSync('git', ['-C', s.root, 'worktree', 'add', '-q', '-b', 'fix/again', path.join(s.base, 'elsewhere')]);
    mkdirSync(path.join(s.worktreeDir, 'shop', 'fix-again'), { recursive: true });
    const r = startWorker({ type: 'fix', name: 'again', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir }, s.run);
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /checked out at .*elsewhere/);
  });

  test('(d) the branch exists without a worktree → refused', () => {
    const s = setup();
    execFileSync('git', ['-C', s.root, 'branch', 'fix/again']);
    const r = startWorker({ type: 'fix', name: 'again', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir }, s.run);
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /branch fix\/again already exists/);
  });

  test('hc run fails on a reused worktree → worktree and branch kept', () => {
    const s = closed({ runFails: true });
    const r = startWorker(s.o, s.run);
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /were kept/);
    assert.ok(existsSync(s.wt));
    execFileSync('git', ['-C', s.root, 'rev-parse', '--verify', '--quiet', 'refs/heads/fix/again']);
  });
});

describe('role templates', () => {
  test('render fills the program line; a multi-line command falls back to claude', () => {
    assert.equal(renderRole('command: {{command}}', 'claude --plugin-dir /r/plugins'), 'command: claude --plugin-dir /r/plugins');
    assert.equal(renderRole('command: {{command}}', 'claude\nrm -rf x'), 'command: claude');
  });

  test('shipped worker template: front matter, report and commit rules', () => {
    const dest = path.join(tmp, 'tpl-check');
    const [c] = checkRoles(dest, 'claude');
    assert.equal(c!.status, 'missing');
    assert.match(c!.wanted, /^---\nname: worker\ndescription: .+\ncommand: claude\n---\n/);
    assert.match(c!.wanted, /Review passed/);
    assert.match(c!.wanted, /commit exactly what is staged/);
    assert.match(c!.wanted, /hc send <parent>/);
    assert.match(c!.wanted, /Do not start agents/);
  });

  test('apply writes missing, backs up a changed one, leaves others', () => {
    const dest = path.join(tmp, 'tpl-apply');
    mkdirSync(dest, { recursive: true });
    writeFileSync(path.join(dest, 'mine.md'), 'keep');
    assert.deepEqual(applyRoles(dest, 'claude'), ['worker']);
    assert.deepEqual(applyRoles(dest, 'claude'), []);
    assert.deepEqual(applyRoles(dest, 'claude --plugin-dir /r'), ['worker']);
    assert.match(readFileSync(path.join(dest, 'worker.md.bak'), 'utf8'), /command: claude\n/);
    assert.match(readFileSync(path.join(dest, 'worker.md'), 'utf8'), /command: claude --plugin-dir \/r\n/);
    assert.equal(readFileSync(path.join(dest, 'mine.md'), 'utf8'), 'keep');
  });

  test('templates dir honours an absolute XDG_CONFIG_HOME', () => {
    assert.equal(templatesDir({ XDG_CONFIG_HOME: '/x/cfg' }, '/home/u'), path.join('/x/cfg', 'herdr-core', 'templates'));
    assert.equal(templatesDir({ XDG_CONFIG_HOME: 'rel' }, '/home/u'), path.join('/home/u', '.config', 'herdr-core', 'templates'));
  });
});
