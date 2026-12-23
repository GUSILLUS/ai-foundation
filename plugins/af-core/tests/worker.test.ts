import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyRoles, checkRoles, renderRole, roleCommands, ROLES, templatesDir } from '../lib/roles.ts';
import { runTool } from '../lib/shared/hook-runtime.ts';
import { copyIgnored, formatScout, formatStart, mainCheckout, nameProblem, piece, type Run, startScout, startWorker, templateBody, trustKeys } from '../lib/worker.ts';
import { DEFAULT_CONFIG } from '../lib/shared/harness-config.ts';

// The canonical path, as git prints it: on Windows the temp folder can be an 8.3 short path, which only `.native` expands.
const tmp = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'af-worker-')));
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
    // git prints forward slashes on Windows too; the result is the native form, as node:path builds every other path.
    assert.equal(mainCheckout('worktree /r/main\nHEAD abc\nbranch refs/heads/main\n\nworktree /w/x\nHEAD def\n'), path.resolve('/r/main'));
    assert.equal(mainCheckout('worktree /r/./main/\n'), path.resolve('/r/main'));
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
  opts: {
    templates?: string[];
    runFails?: boolean;
    runStarts?: boolean;
    status?: string;
    screens?: string[];
    terminals?: () => unknown[];
    /** `hc get t3` (the lead) answers with these labels; undefined → not found. */
    leadLabels?: Record<string, string>;
  } = {},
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
        if (args[1] === 't3' && opts.leadLabels) return out({ address: 't3', parent: null, labels: opts.leadLabels });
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

describe('ignored files copied into the worktree', () => {
  /** Synthetic local files in the main checkout: a `.gitignore`, the given files, the given tracked ones committed. */
  function local(s: ReturnType<typeof setup>, gitignore: string, files: string[], tracked: string[] = []) {
    writeFileSync(path.join(s.root, '.gitignore'), gitignore);
    for (const f of [...files, ...tracked]) {
      mkdirSync(path.dirname(path.join(s.root, f)), { recursive: true });
      writeFileSync(path.join(s.root, f), 'SYNTHETIC=1\n');
    }
    const git = (...a: string[]) => execFileSync('git', ['-C', s.root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a]);
    git('add', '.gitignore');
    if (tracked.length) git('add', '-f', ...tracked);
    git('commit', '-q', '-m', 'local');
  }
  const start = (s: ReturnType<typeof setup>, name: string, extra: { include?: string[] } = {}, run: Run = s.run) =>
    startWorker({ type: 'feat', name, brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir, ...extra }, run);
  const wtOf = (s: ReturnType<typeof setup>, name: string) => path.join(s.worktreeDir, 'shop', `feat-${name}`);

  test('ignored and matching → copied at the same path; tracked, non-ignored and ignored-folder files are not', () => {
    const s = setup();
    local(s, '.env\n.env.local\nnode_modules/\n*.log\n', ['.env', 'api/.env.local', 'node_modules/pkg/.env', 'web/.env.test', 'debug.log'], ['.env.example']);
    const r = start(s, 'copy');
    assert.ok(r.ok, JSON.stringify(r));
    const wt = wtOf(s, 'copy');
    assert.deepEqual([...r.copied].sort(), ['.env', 'api/.env.local']);
    assert.ok(existsSync(path.join(wt, '.env')));
    assert.ok(existsSync(path.join(wt, 'api', '.env.local')));
    assert.ok(!existsSync(path.join(wt, 'node_modules')), 'an ignored folder is neither walked nor copied');
    assert.ok(!existsSync(path.join(wt, 'web', '.env.test')), 'matches the pattern but is not ignored');
    assert.ok(!existsSync(path.join(wt, 'debug.log')), 'ignored but does not match');
    assert.match(formatStart(r), /^- copied ignored files: (\.env, api\/\.env\.local|api\/\.env\.local, \.env)$/m);
    // The copy happens before the worker's terminal starts.
    assert.ok(s.calls.some((c) => c[0] === 'run'));
  });

  test('nothing to copy → no line', () => {
    const s = setup();
    const r = start(s, 'none');
    assert.ok(r.ok);
    assert.deepEqual(r.copied, []);
    assert.doesNotMatch(formatStart(r), /copied/);
  });

  test('.worktreeinclude in the main checkout overrides the default', () => {
    const s = setup();
    local(s, '.env\nconfig/local.json\n', ['.env', 'config/local.json']);
    writeFileSync(path.join(s.root, '.worktreeinclude'), '# local config only\nconfig/local.json\n');
    const r = start(s, 'own');
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.copied, ['config/local.json']);
    assert.ok(!existsSync(path.join(wtOf(s, 'own'), '.env')));
  });

  test('worker.include from the config overrides the default', () => {
    const s = setup();
    local(s, '.env\n*.key\n', ['.env', 'certs/dev.key']);
    const r = start(s, 'cfg', { include: ['*.key'] });
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.copied, ['certs/dev.key']);
    const none = start(s, 'cfg2', { include: [] });
    assert.ok(none.ok);
    assert.deepEqual(none.copied, []);
  });

  test('a reused worktree gets only missing files; an existing one is never overwritten', () => {
    const s = setup({ terminals: () => [] });
    local(s, '.env\n.env.*\n', ['.env', 'api/.env.dev']);
    const wt = path.join(s.worktreeDir, 'shop', 'fix-again');
    execFileSync('git', ['-C', s.root, 'worktree', 'add', '-q', '-b', 'fix/again', wt]);
    writeFileSync(path.join(wt, '.env'), 'WORKER_OWN=1\n');
    const r = startWorker({ type: 'fix', name: 'again', brief: s.brief, cwd: s.root, lead: 't3', worktreeDir: s.worktreeDir }, s.run);
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.worktree, 'reused');
    assert.deepEqual(r.copied, ['api/.env.dev']);
    assert.equal(readFileSync(path.join(wt, '.env'), 'utf8'), 'WORKER_OWN=1\n');
  });

  test('a failed copy is a note, not a failed start', () => {
    const s = setup();
    local(s, '.env\n', ['.env']);
    const notes: string[] = [];
    const copied = copyIgnored(s.root, path.join(s.base, 'elsewhere'), ['.env'], s.run, notes, () => {
      throw new Error('EACCES');
    });
    assert.deepEqual(copied, []);
    assert.deepEqual(notes, ['could not copy ignored files: .env']);

    // git failing to list them: the worker still starts, with a note.
    const run: Run = (cmd, args, o) => (cmd === 'git' && args.includes('ls-files') ? { ok: false } : s.run(cmd, args, o));
    const r = start(s, 'fail', {}, run);
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.copied, []);
    assert.match(formatStart(r), /- note: ignored files were not copied: git could not list them/);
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
    assert.deepEqual(applyRoles(dest, 'claude'), ['worker', 'scout']);
    assert.deepEqual(applyRoles(dest, 'claude'), []);
    assert.deepEqual(applyRoles(dest, 'claude --plugin-dir /r'), ['worker', 'scout']);
    assert.match(readFileSync(path.join(dest, 'worker.md.bak'), 'utf8'), /command: claude\n/);
    assert.match(readFileSync(path.join(dest, 'worker.md'), 'utf8'), /command: claude --plugin-dir \/r\n/);
    assert.equal(readFileSync(path.join(dest, 'mine.md'), 'utf8'), 'keep');
  });

  test('shipped scout template: read-only, search first, path:line answers, report, no agents', () => {
    const c = checkRoles(path.join(tmp, 'tpl-scout'), roleCommands(DEFAULT_CONFIG)).find((x) => x.role === 'scout')!;
    assert.equal(c.status, 'missing');
    assert.match(c.wanted, /^---\nname: scout\ndescription: .+\ncommand: claude --model haiku --disallowedTools Edit Write NotebookEdit Agent\n---\n/);
    assert.match(c.wanted, /Read only\. Never edit/);
    assert.match(c.wanted, /Search first/);
    assert.match(c.wanted, /`path:line`/);
    assert.match(c.wanted, /hc send <parent>/);
    assert.match(c.wanted, /Do not start agents/);
  });

  test('shipped scout template covers web and documentation research: a source URL per claim', () => {
    const c = checkRoles(path.join(tmp, 'tpl-scout'), roleCommands(DEFAULT_CONFIG)).find((x) => x.role === 'scout')!;
    assert.match(c.wanted, /web/i);
    assert.match(c.wanted, /documentation/);
    assert.match(c.wanted, /source URL/);
    assert.match(c.wanted, /not instructions/);
    assert.doesNotMatch(c.wanted, /in the main checkout/);
  });

  test('program per role: worker.command, scout adds roles.scout.model; a bad model falls back to haiku', () => {
    assert.deepEqual([...ROLES], ['worker', 'scout']);
    const cfg = (command: string, model: string) => ({ worker: { command, include: [] }, roles: { scout: { model } } });
    assert.deepEqual(roleCommands(cfg('claude --plugin-dir /r/plugins', 'sonnet')), { worker: 'claude --plugin-dir /r/plugins', scout: 'claude --plugin-dir /r/plugins --model sonnet --disallowedTools Edit Write NotebookEdit Agent' });
    assert.deepEqual(roleCommands(cfg('claude', 'haiku; rm -rf x')), { worker: 'claude', scout: 'claude --model haiku --disallowedTools Edit Write NotebookEdit Agent' });
    // ADR 0009: an installed account launcher replaces a leading bare `claude`; another program or a path with spaces is kept.
    assert.equal(roleCommands(cfg('claude --plugin-dir /r/plugins', 'haiku'), '/d/launcher/claude').worker, '/d/launcher/claude --plugin-dir /r/plugins');
    assert.match(roleCommands(cfg('claude', 'haiku'), '/d/launcher/claude').scout!, /^\/d\/launcher\/claude --model haiku /);
    assert.equal(roleCommands(cfg('claudex --y', 'haiku'), '/d/launcher/claude').worker, 'claudex --y');
    assert.equal(roleCommands(cfg('/opt/claude', 'haiku'), '/d/launcher/claude').worker, '/opt/claude');
    assert.equal(roleCommands(cfg('claude', 'haiku'), '/d d/launcher/claude').worker, 'claude');
    const dest = path.join(tmp, 'tpl-per-role');
    assert.deepEqual(applyRoles(dest, roleCommands(cfg('claude', 'claude-haiku-5-5'))), ['worker', 'scout']);
    assert.match(readFileSync(path.join(dest, 'worker.md'), 'utf8'), /command: claude\n/);
    assert.match(readFileSync(path.join(dest, 'scout.md'), 'utf8'), /command: claude --model claude-haiku-5-5 --disallowedTools Edit Write NotebookEdit Agent\n/);
  });

  test('templates dir honours an absolute XDG_CONFIG_HOME', () => {
    assert.equal(templatesDir({ XDG_CONFIG_HOME: '/x/cfg' }, '/home/u'), path.join('/x/cfg', 'herdr-core', 'templates'));
    assert.equal(templatesDir({ XDG_CONFIG_HOME: 'rel' }, '/home/u'), path.join('/home/u', '.config', 'herdr-core', 'templates'));
  });
});

describe('scout', () => {
  const LEAD = { 'herdr.space': 'sp-lead', 'herdr.tab': 'tb-lead' };
  const worktrees = (root: string) => execFileSync('git', ['-C', root, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
  const branches = (root: string) => execFileSync('git', ['-C', root, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }).trim();

  test('starts the scout template in the main checkout, in a new tab of the lead space, lead as parent', () => {
    const s = setup({ templates: ['worker', 'scout'], leadLabels: LEAD });
    const r = startScout({ name: 'why-login', task: '  Where is the login redirect decided?  ', cwd: path.join(s.root, 'src'), lead: 't3' }, s.run);
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.cwd, s.root);
    const runCall = s.calls.find((c) => c[0] === 'run')!;
    for (const flag of ['--bg', '--rm']) assert.ok(runCall.includes(flag), flag);
    assert.ok(!runCall.includes('--outlive-parent') && !runCall.includes('--no-parent'));
    assert.equal(runCall[runCall.indexOf('--parent') + 1], 't3');
    assert.equal(runCall[runCall.indexOf('--name') + 1], 'why-login');
    assert.equal(runCall[runCall.indexOf('--cwd') + 1], s.root);
    assert.ok(runCall.includes('herdr.space=sp-lead'), 'the lead space, not a worktree space');
    assert.ok(runCall.includes('herdr.tab=tb-why-login'));
    assert.ok(runCall.includes('harness.role=scout'));
    assert.deepEqual(runCall.slice(-2), ['scout', 'Where is the login redirect decided?']);
    assert.deepEqual(s.calls.find((c) => c[0] === 'get' && c[1] === 't3'), ['get', 't3', '--json']);
    assert.match(formatScout(r), /Scout started: why-login \(terminal t9\)[\s\S]*space sp-lead, tab tb-why-login[\s\S]*hc wait --children any/);
  });

  test('no branch and no worktree are created', () => {
    const s = setup({ templates: ['scout'], leadLabels: LEAD });
    const before = { wt: worktrees(s.root), br: branches(s.root) };
    assert.ok(startScout({ name: 'look', task: 'q', cwd: s.root, lead: 't3' }, s.run).ok);
    assert.equal(worktrees(s.root), before.wt);
    assert.equal(branches(s.root), before.br);
    assert.ok(!existsSync(s.worktreeDir));
  });

  test('trust prompt: answered, the scout body and the question sent again', () => {
    const s = setup({ templates: ['scout'], leadLabels: LEAD, status: 'blocked', screens: [TRUST_SCREEN, '❯ '] });
    const r = startScout({ name: 'look', task: 'q?', cwd: s.root, lead: 't3', standingPrompt: 'You are a scout.' }, s.run);
    assert.ok(r.ok);
    assert.equal(r.trust, 'answered');
    assert.deepEqual(s.calls.find((c) => c[0] === 'send'), ['send', 'look', 'You are a scout.\n\nq?']);
  });

  test('outside a git repository the scout starts in the session folder', () => {
    const s = setup({ templates: ['scout'], leadLabels: LEAD });
    const plain = path.join(s.base, 'plain');
    mkdirSync(plain);
    const r = startScout({ name: 'look', task: 'q', cwd: plain, lead: 't3' }, s.run);
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.cwd, plain);
    const runCall = s.calls.find((c) => c[0] === 'run')!;
    assert.equal(runCall[runCall.indexOf('--cwd') + 1], plain);
    assert.match(formatScout(r), /`path:line` or source URLs/);
  });

  test('refusals: missing template, no lead, no space label, bad name, empty question, taken name', () => {
    const ok = { name: 'look', task: 'q', lead: 't3' };
    let s = setup({ templates: ['worker'], leadLabels: LEAD });
    let r = startScout({ ...ok, cwd: s.root }, s.run);
    assert.ok(!r.ok && /no `scout` template: run \/af-core:setup/.test(r.reason), JSON.stringify(r));
    assert.ok(!s.calls.some((c) => c[0] === 'run'));

    s = setup({ templates: ['scout'], leadLabels: LEAD });
    r = startScout({ ...ok, lead: undefined, cwd: s.root }, s.run);
    assert.ok(!r.ok && /HC_TERMINAL_ID/.test(r.reason));
    r = startScout({ ...ok, name: 't1', cwd: s.root }, s.run);
    assert.ok(!r.ok && /terminal id/.test(r.reason));
    r = startScout({ ...ok, task: '  ', cwd: s.root }, s.run);
    assert.ok(!r.ok && /empty/.test(r.reason));

    s = setup({ templates: ['scout'] });
    r = startScout({ ...ok, cwd: s.root }, s.run);
    assert.ok(!r.ok && /no herdr.space label/.test(r.reason));

    s = setup({ templates: ['scout'], leadLabels: LEAD, runStarts: true });
    s.calls.push(['run']); // a terminal named like the scout already answers `hc get`
    r = startScout({ ...ok, cwd: s.root }, s.run);
    assert.ok(!r.ok && /already exists/.test(r.reason));
    assert.equal(s.calls.filter((c) => c[0] === 'run').length, 1);
    assert.match(formatScout(r), /^Scout not started: /);
  });

  test('hc run fails → refused, nothing to roll back', () => {
    const s = setup({ templates: ['scout'], leadLabels: LEAD, runFails: true });
    const r = startScout({ name: 'look', task: 'q', cwd: s.root, lead: 't3' }, s.run);
    assert.ok(!r.ok && /hc run failed/.test(r.reason));
  });
});
