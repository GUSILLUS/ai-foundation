import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { housekeeping, leadContext, leadPaths, renderLeadRules, researchContext, sessionRole, unknownRoleContext, type Housekeeping, type Role } from '../lib/lead.ts';
import { buildSessionContext, SESSION_START_LIMIT } from '../lib/session-context.ts';
import { runTool } from '../lib/shared/hook-runtime.ts';
import type { Run } from '../lib/worker.ts';

// Synthetic repositories, terminals and paths only.
const RULES_FILE = path.join(import.meta.dirname, '..', 'context', 'lead-rules.md');
const RESEARCH_FILE = path.join(import.meta.dirname, '..', 'context', 'research-lead-rules.md');

let base: string;
beforeEach(() => {
  // The canonical path, as git prints it: on Windows the temp folder can be an 8.3 short path, which only `.native` expands.
  base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'af-lead-')));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });

function repo(): { root: string; wtDir: string; porcelain: () => string } {
  const root = path.join(base, 'shop');
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Test');
  writeFileSync(path.join(root, 'a.ts'), 'a\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  const wtDir = path.join(base, 'wt');
  return { root, wtDir, porcelain: () => execFileSync('git', ['-C', root, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }) };
}

type Term = { address: string; state?: string; parent?: string | null; template?: string | null; name?: string; cwd?: string; labels?: Record<string, string> };

function fakeHc(terms: Term[], o: { down?: boolean; rmFails?: boolean } = {}) {
  const map = new Map(terms.map((t) => [t.address, { state: 'live', ...t }]));
  const calls: string[][] = [];
  const run: Run = (cmd, args, opts) => {
    if (cmd !== 'hc') return runTool(cmd, args, opts);
    calls.push(args);
    if (o.down) return { ok: false };
    const out = (v: unknown) => ({ ok: true as const, stdout: JSON.stringify(v) });
    const t = map.get(args[1] ?? '');
    switch (args[0]) {
      case 'ls':
        return out({ terminals: [...map.values()].map((x) => ({ address: x.address, cwd: x.cwd ?? '/x', state: x.state })) });
      case 'get':
        return t
          ? out({ address: t.address, name: t.name ?? null, parent: t.parent ?? null, template: t.template ?? null, state: t.state, cwd: t.cwd ?? '/x', labels: t.labels ?? {} })
          : out({ error: { kind: 'not_found' } });
      case 'rm':
        if (o.rmFails || !t) return { ok: false };
        map.delete(t.address);
        return out({ removed: t.address });
      default:
        return out({});
    }
  };
  return { run, calls, map };
}

describe('sessionRole', () => {
  test('outside herdr nobody is a lead', () => {
    const r = repo();
    assert.deepEqual(sessionRole(r.root, undefined, fakeHc([]).run), { kind: 'none' });
  });
  test('a parentless terminal in a repository is the lead; main checkout from a linked worktree too', () => {
    const r = repo();
    const wt = path.join(r.wtDir, 'shop', 'fix-a');
    git(r.root, 'worktree', 'add', '-q', '-b', 'fix/a', wt);
    for (const cwd of [r.root, path.join(r.root, '.'), wt]) {
      const role = sessionRole(cwd, 't1', fakeHc([{ address: 't1', parent: null }]).run);
      assert.equal(role.kind, 'lead');
      assert.equal((role as Extract<Role, { kind: 'lead' }>).root, r.root);
    }
  });
  test('a terminal with a parent or the worker label is a worker', () => {
    const r = repo();
    assert.equal(sessionRole(r.root, 't2', fakeHc([{ address: 't2', parent: 't1' }]).run).kind, 'worker');
    assert.equal(sessionRole(r.root, 't2', fakeHc([{ address: 't2', labels: { 'harness.role': 'worker' } }]).run).kind, 'worker');
  });
  test('not a repository → research lead; herdr silent → unknown', () => {
    const dir = path.join(base, 'plain');
    mkdirSync(dir);
    assert.deepEqual(sessionRole(dir, 't1', fakeHc([{ address: 't1' }]).run), { kind: 'research-lead', terminal: 't1' });
    assert.equal(sessionRole(dir, 't2', fakeHc([{ address: 't2', parent: 't1' }]).run).kind, 'worker');
    assert.equal(sessionRole(dir, undefined, fakeHc([]).run).kind, 'none');
    const r = repo();
    assert.equal(sessionRole(r.root, 't1', fakeHc([], { down: true }).run).kind, 'unknown');
    assert.equal(sessionRole(r.root, 't9', fakeHc([{ address: 't1' }]).run).kind, 'unknown');
  });
});

describe('housekeeping', () => {
  test('lists herdr worktrees with uncommitted changes; ignores clean ones and worktrees elsewhere', () => {
    const r = repo();
    const dirty = path.join(r.wtDir, 'shop', 'fix-a');
    const clean = path.join(r.wtDir, 'shop', 'fix-b');
    const elsewhere = path.join(base, 'other', 'fix-c');
    git(r.root, 'worktree', 'add', '-q', '-b', 'fix/a', dirty);
    git(r.root, 'worktree', 'add', '-q', '-b', 'fix/b', clean);
    git(r.root, 'worktree', 'add', '-q', '-b', 'fix/c', elsewhere);
    writeFileSync(path.join(dirty, 'x.ts'), 'x\n');
    writeFileSync(path.join(dirty, 'a.ts'), 'changed\n');
    writeFileSync(path.join(elsewhere, 'y.ts'), 'y\n');
    const hk = housekeeping(r.porcelain(), r.wtDir, fakeHc([]).run);
    assert.deepEqual(hk.dirty, [{ worktree: dirty, branch: 'fix/a', changed: 2 }]);
    assert.deepEqual(hk.skipped, []);
  });
  test('a worktree path is reported in the native form, whatever form git printed', () => {
    const r = repo();
    const dirty = path.join(r.wtDir, 'shop', 'fix-a');
    git(r.root, 'worktree', 'add', '-q', '-b', 'fix/a', dirty);
    writeFileSync(path.join(dirty, 'x.ts'), 'x\n');
    const printed = r.porcelain().replace(/^(worktree .*fix-a)$/m, '$1/./');
    assert.deepEqual(housekeeping(printed, r.wtDir, fakeHc([]).run).dirty, [{ worktree: dirty, branch: 'fix/a', changed: 1 }]);
  });
  test('removes finished harness terminals only; hand-opened, live and remote ones stay', () => {
    const r = repo();
    const h = fakeHc([
      { address: 't1', state: 'live', parent: null }, // the lead
      { address: 't2', state: 'finished', parent: 't1', name: 'login' }, // finished worker
      { address: 't3', state: 'finished', template: 'worker' }, // from a template
      { address: 't4', state: 'finished', cwd: path.join(r.wtDir, 'shop', 'fix-a') }, // inside worktreeDir
      { address: 't5', state: 'finished', cwd: r.root }, // opened by hand
      { address: 't6', state: 'live', parent: 't1' }, // live worker
      { address: 'box/t7', state: 'finished', parent: 't1' }, // another machine
    ]);
    const hk = housekeeping(r.porcelain(), r.wtDir, h.run);
    assert.deepEqual(hk.removed, ['login (t2)', 't3', 't4']);
    assert.deepEqual([...h.map.keys()], ['t1', 't5', 't6', 'box/t7']);
    assert.ok(!h.calls.some((c) => c[0] === 'rm' && ['t1', 't5', 't6', 'box/t7'].includes(c[1] ?? '')));
  });
  test('herdr silent or rm failing → skipped, never thrown', () => {
    const r = repo();
    assert.deepEqual(housekeeping(r.porcelain(), r.wtDir, fakeHc([], { down: true }).run).skipped, ['herdr did not list terminals (`hc ls`)']);
    const hk = housekeeping(r.porcelain(), r.wtDir, fakeHc([{ address: 't2', state: 'finished', parent: 't1' }], { rmFails: true }).run);
    assert.deepEqual(hk, { dirty: [], removed: [], skipped: ['hc rm t2 failed'] });
  });
});

describe('lead context', () => {
  const role = { kind: 'lead', terminal: 't1', root: '/r/shop', porcelain: '' } as const;
  const none: Housekeeping = { dirty: [], removed: [], skipped: [] };

  test('rules get the worker script, ledger and briefs paths; no placeholder is left', () => {
    const data = path.join(base, 'data');
    const p = leadPaths('/r/shop', '/plug/scripts/worker.ts', { AF_DATA_DIR: data });
    assert.ok(p.ledger.startsWith(path.join(data, 'unregistered')) && p.ledger.endsWith(path.join('lead', 'ledger.md')));
    const text = renderLeadRules(readFileSync(RULES_FILE, 'utf8'), p);
    assert.doesNotMatch(text, /\{\{/);
    assert.match(text, /node \/plug\/scripts\/worker\.ts start --type/);
    assert.match(text, /node \/plug\/scripts\/worker\.ts close <branch>/);
    assert.ok(text.includes(p.ledger) && text.includes(p.briefs));
    assert.match(text, /must start with "Review passed"/);
  });
  test('rule 1 routes lookups: small ones to the lead, bigger ones to a scout, changes to a worker', () => {
    const p = leadPaths('/r/shop', '/plug/scripts/worker.ts', { AF_DATA_DIR: path.join(base, 'data') });
    const rule1 = /^1\. .*$/m.exec(renderLeadRules(readFileSync(RULES_FILE, 'utf8'), p))![0];
    assert.match(rule1, /Lookups: small \(~3 reads\) — yourself/);
    assert.match(rule1, /node \/plug\/scripts\/worker\.ts scout --name <name> --task "<question>"/);
    assert.match(rule1, /hc wait --children any/);
    assert.match(rule1, /verify its `path:line`/);
    assert.match(rule1, /a change — a worker/);
    assert.match(rule1, /one scout per question/);
    assert.ok(readFileSync(RULES_FILE, 'utf8').length <= 2_000, 'lead rules budget');
  });
  test('a registered project keeps its lead folder in the project data folder', () => {
    const data = path.join(base, 'data');
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'projects.json'), JSON.stringify({ version: 1, projects: [{ client: 'acme', project: 'shop', paths: [path.resolve('/r/shop')] }] }));
    assert.equal(leadPaths('/r/shop', '/w.ts', { AF_DATA_DIR: data }).ledger, path.join(data, 'projects', 'acme', 'shop', 'lead', 'ledger.md'));
  });
  test('housekeeping lines and the takeover note appear only when there is something', () => {
    const p = { workerScript: '/w.ts', ledger: path.join(base, 'lead', 'ledger.md'), briefs: path.join(base, 'lead', 'briefs') };
    const quiet = leadContext('RULES', role, p, none);
    assert.doesNotMatch(quiet, /housekeeping|Takeover/);
    assert.match(quiet, /Lead terminal: t1; main checkout: \/r\/shop/);
    mkdirSync(path.dirname(p.ledger), { recursive: true });
    writeFileSync(p.ledger, '## fix/a\n');
    const busy = leadContext('RULES', role, p, { dirty: [{ worktree: '/wt/shop/fix-a', branch: 'fix/a', changed: 2 }], removed: ['t2'], skipped: ['hc rm t3 failed'] });
    assert.match(busy, /uncommitted changes \(2\) in \/wt\/shop\/fix-a \(fix\/a\)/);
    assert.match(busy, /removed finished worker terminals: t2/);
    assert.match(busy, /skipped: hc rm t3 failed/);
    assert.match(busy, /\*\*Takeover:\*\*.*report to t1\./);
  });
  test('the lead section comes before the card, and a long card gives way to keep the limit', () => {
    const data = path.join(base, 'data');
    const work = path.join(base, 'work', 'shop');
    mkdirSync(path.join(work, '.git'), { recursive: true });
    writeFileSync(path.join(work, '.git', 'config'), '[core]\n\tbare = false\n');
    mkdirSync(path.join(data, 'projects', 'acme', 'shop'), { recursive: true });
    writeFileSync(path.join(data, 'projects.json'), JSON.stringify({ version: 1, projects: [{ client: 'acme', project: 'shop', paths: [work] }] }));
    writeFileSync(path.join(data, 'projects', 'acme', 'shop', 'context.md'), `# Card\n\n${'## Part\n\n' + 'x'.repeat(900) + '\n\n'}`.repeat(8));
    const lead = 'LEAD '.repeat(500);
    const o = buildSessionContext({ hook_event_name: 'SessionStart', cwd: work }, { rules: 'RULES '.repeat(350), lead, env: { AF_DATA_DIR: data } });
    assert.equal(o.kind, 'context');
    const text = (o as { text: string }).text;
    assert.ok(text.length <= SESSION_START_LIMIT, `${text.length}`);
    assert.ok(text.indexOf('LEAD') < text.indexOf('# Project acme/shop'));
    assert.ok(text.includes(lead.trim()), 'lead section is never cut');
    assert.match(text, /Knowledge base:/);
  });
});

describe('research lead context (outside git)', () => {
  const template = readFileSync(RESEARCH_FILE, 'utf8');
  const text = researchContext(template, { kind: 'research-lead', terminal: 't7' }, '/plug/scripts/worker.ts');

  test('names a runnable scout command and the terminal; no placeholder is left', () => {
    assert.doesNotMatch(text, /\{\{/);
    assert.match(text, /node \/plug\/scripts\/worker\.ts scout --name <name> --task "<question>"/);
    assert.match(text, /Lead terminal: t7/);
  });
  test('independent questions go to parallel scouts, plans from other skills too; small lookups stay', () => {
    assert.match(text, /in parallel/);
    assert.match(text, /hc wait --children any/);
    assert.match(text, /[Vv]erify/);
    assert.match(text, /plan from another skill/);
    assert.match(text, /~3 reads/);
    assert.match(text, /lead session in that repository/);
  });
  test('no ledger, brief, worktree or merge rules; well under the git lead rules', () => {
    assert.doesNotMatch(text, /ledger|brief|worktree|merge/i);
    assert.ok(template.length <= readFileSync(RULES_FILE, 'utf8').length * 0.7, `${template.length}`);
  });
  test('herdr silent at start: a conditional note still names the scout command', () => {
    const note = unknownRoleContext('t7', '/plug/scripts/worker.ts');
    assert.match(note, /hc get t7 --json/);
    assert.match(note, /node \/plug\/scripts\/worker\.ts scout --name <name> --task "<question>"/);
    assert.match(note, /worker/);
    assert.ok(note.length < 600);
  });
});

describe('session-start hook title', () => {
  test('a lead in herdr gets sessionTitle; hc down → no title and exit 0', () => {
    const r = repo();
    const bin = path.join(base, 'bin');
    mkdirSync(bin);
    // A fake `hc` that both Linux and Windows can start: a copy of node named `hc`, answered by a preload (Windows
    // runs no shell script, and execFile finds only an `.exe`).
    copyFileSync(process.execPath, path.join(bin, process.platform === 'win32' ? 'hc.exe' : 'hc'));
    const preload = path.join(base, 'fake-hc.cjs');
    writeFileSync(
      preload,
      `if (require('node:path').basename(process.execPath, '.exe') === 'hc') {\n  require('node:fs').writeSync(1, '{"address":"t5","parent":null,"labels":{},"state":"live"}');\n  process.exit(0);\n}\n`,
    );
    const hook = path.join(import.meta.dirname, '..', 'hooks', 'session-start.ts');
    const go = (env: NodeJS.ProcessEnv, cwd = r.root) =>
      spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd, session_id: 's' }), encoding: 'utf8', env });
    const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, NODE_OPTIONS: `--require "${preload.replaceAll('\\', '/')}"`, HOME: base, USERPROFILE: base, HC_TERMINAL_ID: 't5', AF_DATA_DIR: path.join(base, 'data') };
    const ok = go(env);
    assert.equal(ok.status, 0);
    assert.equal(JSON.parse(ok.stdout).hookSpecificOutput.sessionTitle, 'lead t5');
    const plain = path.join(base, 'plain');
    mkdirSync(plain);
    const research = JSON.parse(go(env, plain).stdout).hookSpecificOutput;
    assert.equal(research.sessionTitle, 'lead t5');
    assert.match(research.additionalContext, /Research lead rules[\s\S]*Lead terminal: t5/);
    assert.doesNotMatch(research.additionalContext, /# Lead rules/);
    const down = go({ ...env, PATH: '/nonexistent' });
    assert.match(down.stdout, /worker\.ts scout/);
    assert.equal(down.status, 0);
    assert.equal(down.stdout.includes('sessionTitle'), false);
  });
});
