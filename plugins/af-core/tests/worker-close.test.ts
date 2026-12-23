import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { closeWorker, formatCleanup, removeWorker, RELAY_RESTART_PROMPT, transcriptDir, transcriptVerdict, fromAgent, hcInner, isReviewPassed, worktreeOf } from '../lib/worker-close.ts';
import { runTool } from '../lib/shared/hook-runtime.ts';
import { unregisteredDir } from '../lib/shared/project-registry.ts';
import type { Run } from '../lib/worker.ts';

// The canonical path, as git prints it: on Windows the temp folder can be an 8.3 short path, which only `.native` expands.
const tmp = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'af-wclose-')));
after(() => rmSync(tmp, { recursive: true, force: true }));

type Line = { role: 'user' | 'assistant' | 'tool' | 'queued' | 'queue-op'; text?: string; at: string; meta?: boolean; blocks?: boolean };
const jsonl = (lines: Line[]) =>
  lines
    .map((l) =>
      JSON.stringify(
        l.role === 'queued'
          ? { type: 'attachment', timestamp: l.at, attachment: { type: 'queued_command', ...(l.meta ? { isMeta: true } : {}), prompt: l.blocks ? [{ type: 'text', text: l.text ?? '' }] : (l.text ?? '') } }
          : l.role === 'queue-op'
            ? { type: 'queue-operation', operation: 'enqueue', timestamp: l.at, content: l.text ?? '' }
            : l.role === 'tool'
          ? { type: 'user', timestamp: l.at, toolUseResult: {}, message: { content: [{ type: 'tool_result', content: 'x' }] } }
          : l.role === 'assistant'
            ? { type: 'assistant', timestamp: l.at, message: { content: [{ type: 'text', text: l.text ?? 'ok' }] } }
            : { type: 'user', timestamp: l.at, ...(l.meta ? { isMeta: true } : {}), message: { content: l.text ?? '' } },
      ),
    )
    .join('\n') + '\n';

function transcripts(files: Record<string, Line[]>): string {
  const dir = mkdtempSync(path.join(tmp, 'tr-'));
  for (const [name, lines] of Object.entries(files)) writeFileSync(path.join(dir, `${name}.jsonl`), jsonl(lines));
  return dir;
}

const T = (m: number) => new Date(Date.UTC(2026, 11, 13, 10, m)).toISOString();
const RP = '<hc from="t1m">Review passed. Commit following this repo\'s commit conventions, then report the sha.</hc>';
const pasted = (inner: string) => `<pasted_content id="ab12">\n<hc from="t1m lead-skill">${inner}</hc>\n</pasted_content id="ab12">`;
const before = (): Line[] => [{ role: 'user', text: 'Read the brief /b.md and do exactly that task.', at: T(0) }, { role: 'assistant', at: T(1) }];
const passed: Line[] = [
  { role: 'user', text: 'Read the brief /b.md and do exactly that task.', at: T(0) },
  { role: 'assistant', at: T(1) },
  { role: 'user', text: RP, at: T(5) },
  { role: 'tool', at: T(6) },
  { role: 'assistant', at: T(7) },
];

describe('transcriptVerdict', () => {
  test('closes after "Review passed" with only tool results and meta entries after it', () => {
    assert.deepEqual(transcriptVerdict(transcripts({ a: [...passed, { role: 'user', text: '<x>', at: T(8), meta: true }] })), { ok: true });
  });
  test('refuses without a "Review passed" message', () => {
    const v = transcriptVerdict(transcripts({ a: passed.filter((l) => l.text !== RP) }));
    assert.equal(v.ok, false);
    assert.match((v as { reason: string }).reason, /no "Review passed"/);
  });
  test('the template text mentioning "Review passed" is not the lead\'s message', () => {
    const first: Line = { role: 'user', text: '5. Do not commit until the lead sends a message starting with "Review passed".\n\nRead the brief /b.md.', at: T(0) };
    const v = transcriptVerdict(transcripts({ a: [first, { role: 'assistant', at: T(1) }] }));
    assert.match((v as { reason: string }).reason, /no "Review passed"/);
  });
  test('(a) a "Review passed" sent with hc send closes', () => {
    assert.deepEqual(transcriptVerdict(transcripts({ a: passed })), { ok: true });
  });
  test('(b) a "Review passed" in a <pasted_content> wrapper closes', () => {
    assert.deepEqual(transcriptVerdict(transcripts({ a: [...before(), { role: 'user', text: pasted('Review passed. Commit.'), at: T(5) }] })), { ok: true });
  });
  test('(c) an agent message after it closes', () => {
    assert.deepEqual(transcriptVerdict(transcripts({ a: [...passed, { role: 'user', text: '<hc from="t1m">one more note</hc>', at: T(9) }] })), { ok: true });
  });
  test('(d) a typed message after it refuses, counting typed messages only', () => {
    const lines: Line[] = [
      ...passed,
      { role: 'user', text: 'please also fix X', at: T(9) },
      { role: 'user', text: '<hc from="t1m">one more note</hc>', at: T(10) },
      { role: 'user', text: 'and Y', at: T(11) },
    ];
    assert.match((transcriptVerdict(transcripts({ a: lines })) as { reason: string }).reason, /^2 message\(s\) went into it after "Review passed" \(typed by a person\)$/);
  });
  test('(e) a typed "Review passed" does not anchor', () => {
    const v = transcriptVerdict(transcripts({ a: [...before(), { role: 'user', text: 'Review passed. Commit.', at: T(5) }] }));
    assert.match((v as { reason: string }).reason, /no "Review passed"/);
  });
  test('(f) an hc message that does not start with "Review passed" does not anchor', () => {
    const v = transcriptVerdict(transcripts({ a: [...before(), { role: 'user', text: '<hc from="t1m">Not yet. Review passed later.</hc>', at: T(5) }] }));
    assert.match((v as { reason: string }).reason, /no "Review passed"/);
  });
  test('(g) a task notification after it closes', () => {
    const note = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>';
    assert.deepEqual(transcriptVerdict(transcripts({ a: [...passed, { role: 'user', text: note, at: T(9) }] })), { ok: true });
  });
  test('the last "Review passed" counts', () => {
    const more: Line[] = [...passed, { role: 'user', text: 'one more fix', at: T(9) }, { role: 'user', text: '<hc from="t1m">Review passed again</hc>', at: T(12) }];
    assert.deepEqual(transcriptVerdict(transcripts({ a: more })), { ok: true });
  });
  test('only the first hc message of a prompt anchors', () => {
    const two = '<hc from="t1m">also fix X</hc>\n<hc from="t1m">Review passed.</hc>';
    assert.match((transcriptVerdict(transcripts({ a: [...before(), { role: 'user', text: two, at: T(5) }] })) as { reason: string }).reason, /no "Review passed"/);
  });
  test('a wrapper not at the start does not anchor', () => {
    const v = transcriptVerdict(transcripts({ a: [...before(), { role: 'user', text: 'xx <hc from="a">Review passed</hc>', at: T(5) }] }));
    assert.match((v as { reason: string }).reason, /no "Review passed"/);
  });
  test('a "Review passed" taken in only as a queued command closes', () => {
    const lines: Line[] = [...before(), { role: 'queue-op', text: RP, at: T(4) }, { role: 'queued', text: RP, at: T(5) }, { role: 'tool', at: T(6) }, { role: 'assistant', at: T(7) }];
    assert.deepEqual(transcriptVerdict(transcripts({ a: lines })), { ok: true });
  });
  test('a queued "Review passed" as a content-block array closes', () => {
    assert.deepEqual(transcriptVerdict(transcripts({ a: [...before(), { role: 'queued', text: RP, at: T(5), blocks: true }] })), { ok: true });
  });
  test('a queued prompt a person typed after it refuses like a typed one', () => {
    const lines: Line[] = [...passed, { role: 'queue-op', text: 'also fix X', at: T(8) }, { role: 'queued', text: 'also fix X', at: T(9) }];
    assert.match((transcriptVerdict(transcripts({ a: lines })) as { reason: string }).reason, /^1 message\(s\) went into it after "Review passed" \(typed by a person\)$/);
  });
  test('a queued agent message after it closes', () => {
    assert.deepEqual(transcriptVerdict(transcripts({ a: [...passed, { role: 'queued', text: '<hc from="t1m">one more note</hc>', at: T(9) }] })), { ok: true });
  });
  test('a queued subagent hand-back marked isMeta after it closes', () => {
    const lines: Line[] = [...before(), { role: 'queued', text: RP, at: T(5) }, { role: 'queued', text: '<agent-message from="a1">done</agent-message>', at: T(6), meta: true }];
    assert.deepEqual(transcriptVerdict(transcripts({ a: lines })), { ok: true });
  });
  test('queue-operation entries alone change nothing', () => {
    assert.match((transcriptVerdict(transcripts({ a: [...before(), { role: 'queue-op', text: RP, at: T(5) }] })) as { reason: string }).reason, /no "Review passed"/);
    assert.deepEqual(transcriptVerdict(transcripts({ a: [...passed, { role: 'queue-op', text: 'also fix X', at: T(9) }] })), { ok: true });
  });
  test('a queued prompt that later also shows up as a user prompt counts once', () => {
    const lines: Line[] = [...passed, { role: 'queued', text: 'also fix X', at: T(9) }, { role: 'assistant', at: T(10) }, { role: 'user', text: 'also fix X', at: T(11) }];
    assert.match((transcriptVerdict(transcripts({ a: lines })) as { reason: string }).reason, /^1 message\(s\) went into it after "Review passed"/);
  });
  test('a queued "Review passed" that later also shows up as a user prompt closes', () => {
    const lines: Line[] = [...before(), { role: 'queued', text: RP, at: T(5) }, { role: 'assistant', at: T(6) }, { role: 'user', text: RP, at: T(7) }];
    assert.deepEqual(transcriptVerdict(transcripts({ a: lines })), { ok: true });
  });
  test('refuses when Claude was started again after it', () => {
    const v = transcriptVerdict(transcripts({ a: passed, b: [{ role: 'user', text: 'hi', at: T(20) }] }));
    assert.match((v as { reason: string }).reason, /started again/);
  });
  describe('a relay restart after it', () => {
    const CLEAR = '<command-name>/clear</command-name>\n            <command-message>clear</command-message>\n            <command-args></command-args>';
    const restart = (extra: Line[] = [], at = 20): Line[] => [
      { role: 'user', text: '<x>', at: T(at), meta: true },
      { role: 'user', text: RELAY_RESTART_PROMPT, at: T(at) },
      { role: 'assistant', at: T(at + 1) },
      ...extra,
    ];
    const moved: Line = { role: 'user', text: '<hc from="t1m">The lead moved: report to t2.</hc>', at: T(25) };
    test('with only the restart prompt and agent messages closes (herdr: a new terminal <name>-rN)', () => {
      assert.deepEqual(transcriptVerdict(transcripts({ a: passed, b: restart([moved, { role: 'tool', at: T(26) }]) })), { ok: true });
    });
    test('after /clear in the same pane closes (tmux, kitty)', () => {
      assert.deepEqual(transcriptVerdict(transcripts({ a: passed, b: [{ role: 'user', text: CLEAR, at: T(20) }, ...restart()] })), { ok: true });
    });
    test('restarted twice closes', () => {
      assert.deepEqual(transcriptVerdict(transcripts({ a: passed, b: restart([], 20), c: restart([moved], 22) })), { ok: true });
    });
    test('with a prompt typed by a person refuses and names it', () => {
      const v = transcriptVerdict(transcripts({ a: passed, b: restart([{ role: 'user', text: 'also fix X', at: T(25) }, { role: 'queued', text: 'and Y', at: T(26) }]) }));
      assert.deepEqual(v, { ok: false, reason: 'Claude was started again in it after "Review passed" and 2 message(s) went into the new session (typed by a person)' });
    });
    test('a queued prompt that later also shows up as a user prompt counts once', () => {
      const v = transcriptVerdict(transcripts({ a: passed, b: restart([{ role: 'queued', text: 'also fix X', at: T(25) }, { role: 'user', text: 'also fix X', at: T(26) }]) }));
      assert.match((v as { reason: string }).reason, /and 1 message\(s\) went into the new session/);
    });
    test('/clear with arguments is a typed prompt', () => {
      const v = transcriptVerdict(transcripts({ a: passed, b: [{ role: 'user', text: CLEAR.replace('<command-args></command-args>', '<command-args>x</command-args>'), at: T(20) }, ...restart()] }));
      assert.equal(v.ok, false);
    });
    test('a new session with no prompt at all refuses', () => {
      const v = transcriptVerdict(transcripts({ a: passed, b: [{ role: 'user', text: '<x>', at: T(20), meta: true }, { role: 'assistant', at: T(21) }] }));
      assert.deepEqual(v, { ok: false, reason: 'Claude was started again in it after "Review passed"' });
    });
    test('a fork refuses: it is another worker', () => {
      const fork = 'This is a forked session. Continue the focus named in the handoff loaded at session start: begin with its next step. The session that forked you keeps running; do not touch its work.';
      const v = transcriptVerdict(transcripts({ a: passed, b: [{ role: 'user', text: fork, at: T(20) }] }));
      assert.match((v as { reason: string }).reason, /started again/);
    });
    test('the restart prompt is relay.ts CONTINUE_PROMPT.restart', () => {
      const relay = readFileSync(path.join(import.meta.dirname, '../../af-handoff/lib/relay.ts'), 'utf8');
      assert.ok(relay.includes(`restart: '${RELAY_RESTART_PROMPT}',`));
    });
  });
  test('an older session in the same folder does not matter', () => {
    assert.deepEqual(transcriptVerdict(transcripts({ a: passed, old: [{ role: 'user', text: 'x', at: T(-30) }] })), { ok: true });
  });
  test('missing folder: refuses', () => assert.equal(transcriptVerdict(path.join(tmp, 'nope')).ok, false));
  test('transcriptDir encodes like Claude', () => {
    // The root is `/` on POSIX and a drive (`D:\\`) on Windows; Claude encodes it with the rest of the folder.
    const root = path.resolve('/').replace(/[^A-Za-z0-9]/g, '-');
    assert.equal(transcriptDir('/c', '/home/u/.herdr/wt/shop/fix-a'), path.join('/c', 'projects', `${root}home-u--herdr-wt-shop-fix-a`));
  });
});

test('fromAgent follows the reference harness rule', () => {
  assert.equal(fromAgent('  <hc from="t1m">x</hc>'), true);
  assert.equal(fromAgent('<task-notification>x'), true);
  assert.equal(fromAgent('This session is being continued from a previous conversation.'), true);
  assert.equal(fromAgent(pasted('x')), true);
  assert.equal(fromAgent(`<pasted_content id="a">\n${'y'.repeat(200)}<hc from="t1m">x</hc>`), false);
  assert.equal(fromAgent('Review passed'), false);
  assert.equal(fromAgent('xx <hc from="a">x</hc>'), false);
});

test('hcInner gives the first hc message\'s inner text', () => {
  assert.equal(hcInner('  <hc from="t1m">Review passed. <b>x</b></hc>\n'), 'Review passed. <b>x</b>');
  assert.equal(hcInner(pasted('Review passed.')), 'Review passed.');
  assert.equal(hcInner('<hc from="a">one</hc>\n<hc from="a">two</hc>'), 'one');
  assert.equal(hcInner('<hc from="t1m">no closing tag'), 'no closing tag');
  assert.equal(hcInner('<hc to="a">Review passed</hc>'), undefined);
  assert.equal(hcInner('<task-notification>Review passed'), undefined);
  assert.equal(isReviewPassed('<hc to="a">Review passed</hc>'), false);
  assert.equal(isReviewPassed('<hc from="t1m">  Review passed.</hc>'), true);
});

test('worktreeOf', () => {
  const p = 'worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree /w/fix-a\nHEAD 2\nbranch refs/heads/fix/a\n';
  assert.equal(worktreeOf(p, 'fix/a'), '/w/fix-a');
  assert.equal(worktreeOf(p, 'fix/b'), undefined);
});

interface Term {
  address: string;
  name?: string;
  sub?: string;
  parent?: string | null;
  template?: string | null;
  rm?: boolean;
  state?: string;
  status?: unknown;
  pid?: unknown;
  foreground?: unknown;
}

/** A repo with a merged worker branch in a linked worktree, a fake hc and a Claude folder. */
function setup(o: { terms?: (wt: string) => Term[]; lines?: Line[]; merged?: boolean; dirty?: boolean; hcDown?: boolean; ps?: string | null } = {}) {
  const base = mkdtempSync(path.join(tmp, 'case-'));
  const root = path.join(base, 'shop');
  mkdirSync(root);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(root, 'a.ts'), 'a\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  const wt = path.join(base, 'wt', 'shop', 'fix-a');
  git(root, 'worktree', 'add', '-q', '-b', 'fix/a', wt);
  writeFileSync(path.join(wt, 'b.ts'), 'b\n');
  git(wt, 'add', '.');
  git(wt, 'commit', '-q', '-m', 'b');
  if (o.merged !== false) git(root, 'merge', '-q', '--ff-only', 'fix/a');
  if (o.dirty) writeFileSync(path.join(wt, 'c.ts'), 'c\n');
  const claudeDir = path.join(base, 'claude');
  const terms = new Map((o.terms ? o.terms(wt) : [{ address: 't9', name: 'a', parent: 't3', template: 'worker', rm: true }]).map((t) => [t.address, { state: 'live', ...t }]));
  for (const t of terms.values()) {
    const dir = transcriptDir(claudeDir, path.join(wt, t.sub ?? ''));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 's1.jsonl'), jsonl(o.lines ?? passed));
  }
  const calls: string[][] = [];
  const run: Run = (cmd, args, opts) => {
    // `ps -A -o pid=,ppid=,comm=`: the given table, null for a failed lookup, by default each terminal's own process.
    if (cmd === 'ps') {
      const own = () => [...terms.values()].map((t) => `${String(t.pid)} 1 ${String((t.foreground as { argv?: unknown[] } | undefined)?.argv?.[0])}`);
      return o.ps === null ? { ok: false } : { ok: true, stdout: o.ps ?? ['    1     0 systemd', ...own()].join('\n') + '\n' };
    }
    if (cmd !== 'hc') return runTool(cmd, args, opts);
    calls.push(args);
    if (o.hcDown) return { ok: false };
    const out = (v: unknown) => ({ ok: true as const, stdout: JSON.stringify(v) });
    const t = terms.get(args[1] ?? '');
    switch (args[0]) {
      case 'ls':
        return out({ terminals: [...terms.values()].map((x) => ({ address: x.address, cwd: path.join(wt, x.sub ?? ''), state: x.state })).concat([{ address: 't1', cwd: root, state: 'live' }]) });
      case 'get':
        return t ? out({ address: t.address, name: t.name, parent: t.parent ?? null, template: t.template ?? null, rm: t.rm ?? false, state: t.state, status: t.status ?? null, pid: t.pid, foreground: t.foreground }) : out({ error: { kind: 'not_found' } });
      case 'kill':
        if (t) t.state = 'finished';
        if (t?.rm) terms.delete(t.address);
        return out({});
      case 'rm':
        if (!t) return out({ error: { kind: 'not_found' } });
        terms.delete(t.address);
        return out({});
      default:
        return out({});
    }
  };
  return { root, wt, claudeDir, run, calls, terms, git };
}

describe('close', () => {
  test('ends a reviewed worker; worktree and branch stay; a hand-opened terminal is left', () => {
    const s = setup({ terms: () => [{ address: 't9', name: 'a', parent: 't3', template: 'worker', rm: true }, { address: 't5', name: 'mine' }] });
    const r = closeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir }, s.run);
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.closed.map((t) => t.address), ['t9']);
    assert.deepEqual(r.left.map((t) => t.address), ['t5']);
    assert.ok(s.calls.some((c) => c.join(' ') === 'keep t9 --off --json'));
    assert.ok(s.calls.some((c) => c[0] === 'kill' && c[1] === 't9'));
    assert.ok(!s.calls.some((c) => c[1] === 't5' && c[0] !== 'get'), 'hand-opened untouched');
    assert.ok(!s.calls.some((c) => c[1] === 't1' && c[0] !== 'get'), 'lead in the main checkout untouched');
    assert.ok(existsSync(s.wt));
  });
  test('refuses while the worker is working or blocked', () => {
    for (const state of ['working', 'blocked']) {
      const s = setup({ terms: () => [{ address: 't9', parent: 't3', status: { state } }] });
      const r = closeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir }, s.run);
      assert.match((r as { reason: string }).reason, new RegExp(`is ${state}`));
      assert.ok(!s.calls.some((c) => c[0] === 'kill'));
    }
  });
  test('refuses after a message following "Review passed"; checks the subfolder the worker runs in', () => {
    const s = setup({ terms: () => [{ address: 't9', parent: 't3', sub: '' }], lines: [...passed, { role: 'user', text: 'x', at: T(9) }] });
    const r = closeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir }, s.run);
    assert.match((r as { reason: string }).reason, /went into it after/);
    assert.ok(!s.calls.some((c) => c[0] === 'kill'));
  });
  describe('a terminal that is only an idle shell', () => {
    const typed: Line[] = [...passed, { role: 'user', text: 'x', at: T(9) }];
    const shell = (argv: unknown = ['/bin/bash'], pid: unknown = 627): Partial<Term> => ({ pid: 627, foreground: { argv, name: 'bash', pid } });
    const close = (...terms: Term[]) => closePs(undefined, ...terms);
    const closePs = (ps: string | null | undefined, ...terms: Term[]) => {
      const s = setup({ terms: () => terms, lines: typed, ps });
      return { s, r: closeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir }, s.run) };
    };
    const refused = ({ s, r }: ReturnType<typeof close>, re: RegExp, note?: string) => {
      assert.equal(r.ok, false, note);
      assert.match((r as { reason: string }).reason, re, note);
      assert.ok(!s.calls.some((c) => ['keep', 'kill', 'rm'].includes(c[0] ?? '')), note);
    };

    test('closes whatever the old transcripts say', () => {
      for (const argv of [['/bin/bash'], ['-bash'], ['bash', '-l'], ['zsh', '-il'], ['/usr/bin/fish'], ['sh'], ['dash'], ['nu', '--login']]) {
        const { r } = close({ address: 't9', rm: true, ...shell(argv) });
        assert.ok(r.ok, `${argv}: ${JSON.stringify(r)}`);
        assert.deepEqual(r.closed.map((t) => t.address), ['t9']);
      }
    });
    test('remove shares it', () => {
      const s = setup({ terms: () => [{ address: 't9', rm: true, ...shell() }], lines: typed });
      const r = removeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir, env: { AF_DATA_DIR: path.join(s.root, '..', 'data') } }, s.run);
      assert.ok(r.ok, JSON.stringify(r));
      assert.ok(!existsSync(s.wt));
    });
    test('Claude or another program in the foreground: the transcripts still decide', () => {
      const programs: Partial<Term>[] = [
        { pid: 627, foreground: { argv: ['claude'], name: 'claude', pid: 627 } },
        { pid: 627, foreground: { argv: ['claude'], name: 'claude', pid: 700 } },
        { pid: 627, foreground: { argv: ['sleep', '300'], name: 'sleep', pid: 700 } },
        shell(['bash'], 700), // a shell started inside the terminal's program
        shell(['bash', 'run.sh']), // a script and -c run in the shell's own process group: same pid
        shell(['bash', '-c', 'claude; true']),
      ];
      for (const p of programs) refused(close({ address: 't9', rm: true, ...p }), /went into it after/, JSON.stringify(p));
    });
    test('a missing or malformed foreground or pid is not idle', () => {
      const fg = { argv: ['bash'], name: 'bash', pid: 627 };
      const unknown: Partial<Term>[] = [
        {},
        { pid: 627 },
        { pid: 627, foreground: null },
        { pid: 627, foreground: 'bash' },
        { pid: 627, foreground: { argv: ['bash'], name: 'bash' } },
        { foreground: { argv: ['bash'], name: 'bash' } },
        { foreground: fg },
        { pid: '627', foreground: { ...fg, pid: '627' } },
        { pid: 627, foreground: { name: 'bash', pid: 627 } },
        shell([]),
        shell('bash'),
        shell(['bash', 1]),
      ];
      for (const p of unknown) refused(close({ address: 't9', rm: true, ...p }), /went into it after/, JSON.stringify(p));
    });
    test('no child processes: closes; a background or stopped job of the shell: the transcripts still decide', () => {
      const idle: Term = { address: 't9', rm: true, ...shell() };
      const { r } = closePs('  1 0 systemd\n627 1 bash\n700 6270 claude\n', idle);
      assert.ok(r.ok, JSON.stringify(r));
      refused(closePs('  1 0 systemd\n627 1 bash\n700 627 claude\n', idle), /went into it after/);
      refused(closePs('700 627 sleep\n627 1 bash\n', idle), /went into it after/);
    });
    test('a process lookup that proves nothing is not idle', () => {
      const idle: Term = { address: 't9', rm: true, ...shell() };
      const tables: [string, string | null][] = [
        ['ps failed or is missing', null],
        ['no output', ''],
        ['the pid is not a process here', '1 0 systemd\n'],
        ['the pid is another program here', '1 0 systemd\n627 1 node\n'],
        ['unreadable output', '627 1 bash\nPID PPID COMMAND\n'],
      ];
      for (const [note, ps] of tables) refused(closePs(ps, idle), /went into it after/, note);
      refused(close({ ...idle, address: 'vps/t9' }), /went into it after/, 'a terminal on another machine');
    });
    test('next to a live Claude in the same folder nothing is closed', () => {
      const idle: Term = { address: 't8', rm: true, ...shell() };
      const claude: Term = { address: 't9', parent: 't3', pid: 800, foreground: { argv: ['claude'], name: 'claude', pid: 800 } };
      refused(close(idle, claude), /went into it after/);
      refused(close(claude, idle), /went into it after/);
    });
    test('working and blocked still refuse; one opened by hand is still left', () => {
      for (const state of ['working', 'blocked']) refused(close({ address: 't9', rm: true, status: { state }, ...shell() }), new RegExp(`is ${state}`));
      const { s, r } = close({ address: 't5', name: 'mine', ...shell() });
      assert.ok(r.ok);
      assert.deepEqual(r.left.map((t) => t.address), ['t5']);
      assert.ok(!s.calls.some((c) => c[0] === 'kill'));
    });
  });
  test('refuses when herdr does not answer, for the main checkout and an unknown branch', () => {
    const gone = setup({ terms: () => [{ address: 't9', parent: 't3' }] });
    const raced: Run = (c, a, o) => (c === 'hc' && a[0] === 'get' ? { ok: true, stdout: JSON.stringify({ error: { kind: 'not_found' } }) } : gone.run(c, a, o));
    const r0 = closeWorker({ branch: 'fix/a', cwd: gone.root, claudeDir: gone.claudeDir }, raced);
    assert.ok(r0.ok && r0.closed.length === 0, 'a terminal gone since hc ls is skipped');
    const s = setup({ hcDown: true });
    assert.match((closeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir }, s.run) as { reason: string }).reason, /herdr did not answer/);
    assert.match((closeWorker({ branch: 'main', cwd: s.root, claudeDir: s.claudeDir }, s.run) as { reason: string }).reason, /main checkout/);
    assert.match((closeWorker({ branch: 'fix/z', cwd: s.root, claudeDir: s.claudeDir }, s.run) as { reason: string }).reason, /no linked worktree/);
  });
});

describe('remove', () => {
  test('a merged, clean worker: terminals closed, worktree and branch deleted', () => {
    const s = setup();
    const r = removeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir }, s.run);
    assert.ok(r.ok, JSON.stringify(r));
    assert.ok(!existsSync(s.wt));
    assert.equal(s.git(s.root, 'branch', '--list', 'fix/a').trim(), '');
    assert.ok(s.calls.some((c) => c[0] === 'kill' && c[1] === 't9'));
  });
  test('refuses an unmerged branch and a dirty worktree before touching any terminal', () => {
    for (const [o, re] of [[{ merged: false }, /not merged/], [{ dirty: true }, /uncommitted changes/]] as const) {
      const s = setup(o);
      const r = removeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir }, s.run);
      assert.match((r as { reason: string }).reason, re);
      assert.equal(s.calls.length, 0);
      assert.ok(existsSync(s.wt));
    }
  });
  test('refuses while a hand-opened terminal runs in the worktree; nothing removed', () => {
    const s = setup({ terms: () => [{ address: 't5', name: 'mine' }] });
    const r = removeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir }, s.run);
    assert.match((r as { reason: string }).reason, /opened by hand/);
    assert.ok(existsSync(s.wt));
  });
  test('refuses a missing branch', () => {
    const s = setup();
    assert.match((removeWorker({ branch: 'fix/z', cwd: s.root, claudeDir: s.claudeDir }, s.run) as { reason: string }).reason, /does not exist/);
  });
});

describe('remove moves what the worker left', () => {
  const remove = (s: ReturnType<typeof setup>, dataDir?: string) => removeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir, env: { AF_DATA_DIR: dataDir ?? path.join(s.root, '..', 'data') } }, s.run);
  const old = new Date('2026-11-01T00:00:00Z');

  test('transcripts and session subfolders go to the main checkout folder, times kept, the emptied folder is gone', () => {
    const s = setup();
    const from = transcriptDir(s.claudeDir, s.wt);
    const to = transcriptDir(s.claudeDir, s.root);
    mkdirSync(path.join(from, 's1', 'subagents'), { recursive: true });
    writeFileSync(path.join(from, 's1', 'subagents', 'x.jsonl'), 'x\n');
    utimesSync(path.join(from, 's1.jsonl'), old, old);
    const r = remove(s);
    assert.ok(r.ok, JSON.stringify(r));
    assert.ok(!existsSync(from));
    assert.ok(existsSync(path.join(to, 's1', 'subagents', 'x.jsonl')));
    assert.equal(statSync(path.join(to, 's1.jsonl')).mtime.getTime(), old.getTime());
    assert.match(formatCleanup('remove', 'fix/a', r), /moved 2 file\(s\)/);
  });
  test('an existing target is never overwritten: the item stays and is reported', () => {
    const s = setup();
    const from = transcriptDir(s.claudeDir, s.wt);
    const to = transcriptDir(s.claudeDir, s.root);
    mkdirSync(to, { recursive: true });
    writeFileSync(path.join(to, 's1.jsonl'), 'mine\n');
    const r = remove(s);
    assert.ok(r.ok);
    assert.equal(readFileSync(path.join(to, 's1.jsonl'), 'utf8'), 'mine\n');
    assert.ok(existsSync(path.join(from, 's1.jsonl')));
    assert.match(formatCleanup('remove', 'fix/a', r), /already exists.*s1\.jsonl/);
  });
  test('a failed move does not fail the removal', () => {
    const s = setup();
    writeFileSync(transcriptDir(s.claudeDir, s.root), 'a file where the folder should be\n');
    const r = remove(s);
    assert.ok(r.ok, JSON.stringify(r));
    assert.ok(!existsSync(s.wt));
    assert.ok(existsSync(path.join(transcriptDir(s.claudeDir, s.wt), 's1.jsonl')));
    assert.match(formatCleanup('remove', 'fix/a', r), /not moved/);
  });
  test("only that worktree's folder moves; close moves nothing", () => {
    const s = setup();
    const near = transcriptDir(s.claudeDir, `${s.wt}-2`);
    mkdirSync(near, { recursive: true });
    writeFileSync(path.join(near, 'n.jsonl'), 'n\n');
    assert.ok(closeWorker({ branch: 'fix/a', cwd: s.root, claudeDir: s.claudeDir }, s.run).ok);
    assert.ok(existsSync(path.join(transcriptDir(s.claudeDir, s.wt), 's1.jsonl')));
    assert.ok(remove(s).ok);
    assert.ok(existsSync(path.join(near, 'n.jsonl')));
  });
  test('an old per-worktree data folder moves into the main one; its unclaimed handoff is marked done', () => {
    const s = setup();
    const dataDir = path.join(s.root, '..', 'data');
    const env = { AF_DATA_DIR: dataDir };
    const from = unregisteredDir(s.wt, env);
    mkdirSync(path.join(from, 'handoff', 'handoffs'), { recursive: true });
    writeFileSync(path.join(from, 'handoff', 'handoffs', 'h-abcd1234.md'), 'h\n');
    assert.ok(remove(s, dataDir).ok);
    assert.ok(!existsSync(from));
    assert.ok(existsSync(path.join(unregisteredDir(s.root, env), 'handoff', 'handoffs', 'h-abcd1234.md.done')));
  });
});
