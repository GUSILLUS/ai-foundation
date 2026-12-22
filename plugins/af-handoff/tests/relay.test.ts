import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CONTINUE_PROMPT,
  LIVE_WAIT_MS,
  addDirPrompt,
  addDirValues,
  claudeLauncher,
  claudeProgram,
  closeOld,
  closeSteps,
  decideParent,
  detectPlace,
  forkStep,
  herdrRunArgs,
  keptFlags,
  mainCheckout,
  manualLine,
  failureBody,
  paneSteps,
  parseTerminal,
  pickLead,
  relay,
  relayEnv,
  relayCwd,
  relayName,
  sessionCommand,
  type Job,
  type RelayDeps,
  type Run,
  type Terminal,
} from '../lib/relay.ts';
import { handoffPlace } from '../lib/snapshot.ts';

// Synthetic data only: terminal ids, paths and names are made up.

describe('place', () => {
  test('herdr wins, then tmux, then kitty, else other', () => {
    assert.equal(detectPlace({ HC_TERMINAL_ID: 't9', TMUX: '/tmp/x', TMUX_PANE: '%1' }), 'herdr');
    assert.equal(detectPlace({ TMUX: '/tmp/x', TMUX_PANE: '%1', KITTY_WINDOW_ID: '3' }), 'tmux');
    assert.equal(detectPlace({ TMUX: '/tmp/x' }), 'other', 'tmux without a pane id cannot be typed into');
    assert.equal(detectPlace({ KITTY_WINDOW_ID: '3' }), 'kitty');
    assert.equal(detectPlace({}), 'other');
  });
});

describe('kept flags', () => {
  test('every allow-listed flag is kept, in both spellings of a value', () => {
    const args = [
      '--model', 'opus',
      '--settings', '{"a":1}',
      '--setting-sources', 'user,project',
      '--plugin-dir', '/repo/plugins',
      '--permission-mode', 'acceptEdits',
      '--add-dir', '/a', '/b',
      '--mcp-config', 'm.json',
      '--agent', 'reviewer',
      '--effort', 'high',
      '--append-system-prompt', 'be brief',
      '--allowedTools', 'Read', 'Grep',
      '--disallowedTools', 'Agent',
      '--fallback-model', 'sonnet',
      '--verbose',
      '--strict-mcp-config',
      '--model=haiku',
      '--allowed-tools=Bash',
      '--disallowed-tools', 'Write',
    ];
    assert.deepEqual(keptFlags(args, () => true), [
      '--model', 'opus',
      '--settings', '{"a":1}',
      '--setting-sources', 'user,project',
      '--plugin-dir', '/repo/plugins',
      '--permission-mode', 'acceptEdits',
      '--add-dir', '/a', '/b',
      '--mcp-config', 'm.json',
      '--agent', 'reviewer',
      '--effort', 'high',
      '--append-system-prompt', 'be brief',
      '--allowedTools', 'Read', 'Grep',
      '--disallowedTools', 'Agent',
      '--fallback-model', 'sonnet',
      '--verbose',
      '--strict-mcp-config',
      '--model', 'haiku',
      '--allowed-tools', 'Bash',
      '--disallowed-tools', 'Write',
    ]);
  });

  test('unknown flags with their values, positional prompts and -p are dropped', () => {
    assert.deepEqual(keptFlags(['--resume', 'abc', '-p', 'do it', '--model', 'opus', 'a prompt', '--debug']), ['--model', 'opus']);
  });

  test('never a bypass: --dangerously-skip-permissions and --permission-mode bypassPermissions are dropped', () => {
    assert.deepEqual(keptFlags(['--dangerously-skip-permissions', '--permission-mode', 'bypassPermissions', '--verbose']), ['--verbose']);
    assert.deepEqual(keptFlags(['--permission-mode=bypassPermissions', '--allow-dangerously-skip-permissions']), []);
    assert.deepEqual(keptFlags(['--permission-mode', 'plan']), ['--permission-mode', 'plan']);
  });

  test('a value flag with no value is dropped, not given the next flag', () => {
    assert.deepEqual(keptFlags(['--model', '--verbose']), ['--verbose']);
    assert.deepEqual(keptFlags(['--add-dir']), []);
  });

  test('program: claude, node + a claude script, or plain claude for anything else', () => {
    assert.deepEqual(claudeProgram(['claude', '--verbose']), { program: ['claude'], args: ['--verbose'] });
    assert.deepEqual(claudeProgram(['/home/u/.local/bin/claude.exe', '--verbose']), { program: ['/home/u/.local/bin/claude.exe'], args: ['--verbose'] });
    assert.deepEqual(claudeProgram(['/usr/bin/node', '/x/@anthropic-ai/claude-code/cli.js', '--model', 'opus']), { program: ['/usr/bin/node', '/x/@anthropic-ai/claude-code/cli.js'], args: ['--model', 'opus'] });
    assert.deepEqual(claudeProgram(['/usr/bin/node', '/x/other/cli.js', '--model', 'opus']), { program: ['claude'], args: [] }, 'node running something else');
    assert.deepEqual(claudeProgram(['sh', '-c', 'claude --model opus']), { program: ['claude'], args: [] }, 'a wrapper');
    assert.deepEqual(claudeProgram(['herdr', '--model', 'opus']), { program: ['claude'], args: [] });
    assert.deepEqual(claudeProgram([]), { program: ['claude'], args: [] });
  });

  test('session command: env pins the file, the continue prompt before the kept flags', () => {
    assert.deepEqual(sessionCommand('/d/h/a-12345678.md', ['claude', '--plugin-dir', '/r/plugins', '--dangerously-skip-permissions', 'old task'], 'restart'), [
      'env', 'AF_HANDOFF_FILE=/d/h/a-12345678.md', 'claude', CONTINUE_PROMPT.restart, '--plugin-dir', '/r/plugins',
    ]);
    assert.deepEqual(sessionCommand('/d/h/f.md', undefined, 'fork'), ['env', 'AF_HANDOFF_FILE=/d/h/f.md', 'claude', CONTINUE_PROMPT.fork]);
  });

  test('account launcher (ADR 0009): a bare claude becomes the installed launcher; an explicit program is kept', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'af-relay-launcher-'));
    try {
      assert.equal(claudeLauncher({ AF_DATA_DIR: root }), undefined, 'not installed');
      mkdirSync(path.join(root, 'launcher'));
      const shim = path.join(root, 'launcher', 'claude');
      writeFileSync(shim, '#!/bin/sh\n', { mode: 0o755 });
      if (process.platform !== 'win32') assert.equal(claudeLauncher({ AF_DATA_DIR: root }), shim);
      assert.deepEqual(sessionCommand('/f.md', ['claude', '--model', 'opus'], 'restart', undefined, shim).slice(2, 4), [shim, CONTINUE_PROMPT.restart]);
      assert.deepEqual(sessionCommand('/f.md', undefined, 'fork', undefined, shim).slice(2, 3), [shim], 'an untrusted program falls back to the launcher too');
      assert.deepEqual(sessionCommand('/f.md', ['/opt/claude', '--model', 'opus'], 'restart', undefined, shim).slice(2, 3), ['/opt/claude']);
      assert.deepEqual(sessionCommand('/f.md', ['node', '/x/claude/cli.js'], 'restart', undefined, shim).slice(2, 4), ['node', '/x/claude/cli.js']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a list flag last never swallows the prompt: the prompt is no value of --add-dir', () => {
    const cmd = sessionCommand('/f.md', ['claude', '--model', 'opus', '--add-dir', '/a'], 'restart', () => true);
    assert.deepEqual(cmd.slice(2), ['claude', CONTINUE_PROMPT.restart, '--model', 'opus', '--add-dir', '/a']);
    assert.deepEqual(keptFlags(cmd.slice(3), (p) => p === '/a'), ['--model', 'opus', '--add-dir', '/a'], 'the prompt is not among the list values');
  });

  test('--add-dir keeps only existing directories: a prompt Claude read as a directory is dropped', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'af-relay-'));
    try {
      const file = path.join(root, 'notes.txt');
      const args = ['--add-dir', root, 'Say hi in one line.', file, '--add-dir=Say hi', '--model', 'opus'];
      assert.deepEqual(keptFlags(args), ['--add-dir', root, '--model', 'opus'], 'a prompt and a missing path are no directories');
      assert.deepEqual(keptFlags(['--add-dir', 'Say hi in one line.']), [], 'no directory left → no flag');
      assert.deepEqual(keptFlags(['--mcp-config', 'a.json', 'b.json']), ['--mcp-config', 'a.json', 'b.json'], 'other list flags are not checked');
      assert.deepEqual(addDirValues(['--model', 'opus', '--add-dir', '/a', '/b', '--verbose', '--mcp-config', 'm.json']), ['/a', '/b']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

const terminal = (over: Partial<Terminal> = {}): Terminal => ({
  address: 't5',
  name: 'login-redirect',
  cwd: '/wt/shop/fix-login-redirect',
  parent: 't1',
  labels: { 'herdr.space': 'wt-shop-fix-login-redirect', 'herdr.tab': 'tb-login-redirect', 'harness.role': 'worker', where: 'x / 1' },
  dieWithParent: false,
  ...over,
});

describe('herdr decisions', () => {
  test('parent: none for a lead, same while live, the repo lead when gone, else a parentless worker', () => {
    assert.deepEqual(decideParent(terminal({ parent: undefined, labels: { 'herdr.space': 's', 'herdr.tab': 't' } }), false, 't2'), { kind: 'none' });
    assert.deepEqual(decideParent(terminal(), true, 't2'), { kind: 'same', parent: 't1' });
    assert.deepEqual(decideParent(terminal(), false, 't2'), { kind: 'lead', parent: 't2' });
    assert.deepEqual(decideParent(terminal(), false, undefined), { kind: 'orphan' });
  });

  test('parent: a parentless worker (orphaned by an earlier relay) joins a live lead, else stays an orphan', () => {
    const orphaned = terminal({ parent: undefined });
    assert.deepEqual(decideParent(orphaned, false, 't2'), { kind: 'lead', parent: 't2' });
    assert.deepEqual(decideParent(orphaned, false, undefined), { kind: 'orphan' });
    const plain = terminal({ parent: undefined, labels: { 'herdr.space': 's', 'herdr.tab': 't' } });
    assert.deepEqual(decideParent(plain, false, 't2'), { kind: 'none' });
    assert.deepEqual(decideParent(terminal({ parent: undefined, labels: { 'harness.role': 'lead' } }), false, 't2'), { kind: 'none' });
    assert.deepEqual(decideParent(terminal({ parent: undefined, labels: { 'harness.role': 'scout' } }), false, 't2'), { kind: 'none' });
  });

  test('lead: live, no parent, not a worker or scout, same main checkout, not the old terminal', () => {
    // Candidate roots come from mainCheckout, which resolves them (a drive letter and backslashes on Windows).
    const repo = path.resolve('/repo');
    const cands = [
      { address: 't5', root: repo, live: true },
      { address: 't6', root: repo, live: true, parent: 't1' },
      { address: 't7', root: repo, live: true, role: 'worker' },
      { address: 't8', root: path.resolve('/other'), live: true },
      { address: 't9', root: repo, live: false },
      { address: 't10', root: repo, live: true },
    ];
    assert.equal(pickLead('/repo', cands, 't5'), 't10');
    assert.equal(pickLead('/repo', cands.slice(0, 5), 't5'), undefined);
    assert.equal(pickLead(undefined, cands, 't5'), undefined);
  });

  test('main checkout is the first worktree line', () => {
    assert.equal(mainCheckout('worktree /repo\nHEAD abc\n\nworktree /wt/x\n'), path.resolve('/repo'));
    assert.equal(mainCheckout(''), undefined);
  });

  test('name: <name>-r<N>, the generation counts up, at most 32 characters; forks get none', () => {
    assert.equal(relayName(terminal(), 'restart'), 'login-redirect-r2');
    assert.equal(relayName(terminal({ name: 'login-redirect-r2' }), 'restart'), 'login-redirect-r3');
    const long = relayName(terminal({ name: 'a'.repeat(32) }), 'restart');
    assert.equal(long, `${'a'.repeat(29)}-r2`);
    assert.equal(long?.length, 32);
    assert.equal(relayName(terminal({ name: undefined }), 'restart'), undefined);
    assert.equal(relayName(terminal(), 'fork'), undefined);
  });

  const cmd = ['env', 'AF_HANDOFF_FILE=/f.md', 'claude', 'go'];
  test('run args, normal worker: same cwd, labels (not herdr-own ones), parent, outlive-parent, then the command', () => {
    assert.deepEqual(herdrRunArgs({ old: terminal(), mode: 'restart', parent: { kind: 'same', parent: 't1' }, command: cmd }), [
      'run', '--bg', '--keep', '--rm', '--json',
      '--name', 'login-redirect-r2',
      '--cwd', '/wt/shop/fix-login-redirect',
      '--label', 'herdr.space=wt-shop-fix-login-redirect',
      '--label', 'herdr.tab=tb-login-redirect',
      '--label', 'harness.role=worker',
      '--parent', 't1', '--outlive-parent',
      '--', ...cmd,
    ]);
  });

  test('run args: set to die with its parent → no --outlive-parent; a new lead parent always outlives', () => {
    const dying = herdrRunArgs({ old: terminal({ dieWithParent: true }), mode: 'restart', parent: { kind: 'same', parent: 't1' }, command: cmd });
    assert.ok(dying.includes('--parent') && !dying.includes('--outlive-parent'));
    const adopted = herdrRunArgs({ old: terminal({ dieWithParent: true }), mode: 'restart', parent: { kind: 'lead', parent: 't2' }, command: cmd });
    assert.deepEqual(adopted.slice(adopted.indexOf('--parent'), adopted.indexOf('--')), ['--parent', 't2', '--outlive-parent']);
  });

  test('run args: a lead has no parent and no parent flags; an orphan becomes a parentless worker', () => {
    const lead = herdrRunArgs({ old: terminal({ parent: undefined, labels: { 'herdr.space': 's', 'herdr.tab': 't' } }), mode: 'restart', parent: { kind: 'none' }, command: cmd });
    assert.ok(!lead.includes('--parent') && !lead.includes('--outlive-parent') && lead.includes('--no-parent'), 'explicitly parentless');
    assert.ok(!lead.includes('harness.role=worker'));
    const orphan = herdrRunArgs({ old: terminal({ labels: { 'herdr.space': 's', 'herdr.tab': 't' } }), mode: 'restart', parent: { kind: 'orphan' }, command: cmd });
    assert.ok(orphan.includes('harness.role=worker') && !orphan.includes('--parent') && orphan.includes('--no-parent'));
    const worker = herdrRunArgs({ old: terminal(), mode: 'restart', parent: { kind: 'same', parent: 't1' }, command: cmd });
    assert.ok(!worker.includes('--no-parent'));
  });

  test('run args, fork: no name, its own tab label', () => {
    const fork = herdrRunArgs({ old: terminal(), mode: 'fork', parent: { kind: 'same', parent: 't1' }, command: cmd, focus: 'Payment retries!' });
    assert.ok(!fork.includes('--name'));
    assert.ok(fork.includes('herdr.tab=tb-fork-payment-retries'));
  });

  test('close: keep --off, kill, rm', () => {
    assert.deepEqual(closeSteps('t5').map((a) => a.slice(0, 2)), [['keep', 't5'], ['kill', 't5'], ['rm', 't5']]);
    assert.ok(closeSteps('t5')[0]?.includes('--off'));
  });

  test('closeOld: the first failing step while the terminal is still listed; nothing once hc ls proves it gone', () => {
    type Ls = 'listed' | 'fails' | 'garbage';
    const world = (fail: string[], removedBy?: string, ls: Ls = 'listed', state = 'live') => {
      let present = true;
      const calls: string[] = [];
      const run: Run = (_cmd, args) => {
        calls.push(args[0] ?? '');
        if (args[0] === 'ls') {
          assert.deepEqual(args, ['ls', '--all', '--json']);
          if (ls === 'fails') return { ok: false };
          if (ls === 'garbage') return { ok: true, stdout: 'hc: server restarting' };
          return { ok: true, stdout: JSON.stringify({ terminals: [{ address: 't6', state: 'live' }, ...(present ? [{ address: 't5', state }] : [])] }) };
        }
        if (args[0] === removedBy) present = false;
        return fail.includes(args[0] ?? '') ? { ok: false } : { ok: true, stdout: '{}' };
      };
      return { run, calls };
    };
    assert.equal(closeOld('t5', world([]).run), undefined);
    const removed = world(['kill', 'rm'], 'kill');
    assert.equal(closeOld('t5', removed.run), undefined, 'kill removed a --rm terminal: absent from the list, closed');
    assert.deepEqual(removed.calls, ['keep', 'kill', 'ls']);
    const stuck = world(['keep']);
    assert.equal(closeOld('t5', stuck.run), 'keep');
    assert.deepEqual(stuck.calls, ['keep', 'ls', 'kill', 'rm'], 'a failed step does not stop the close');
    assert.equal(closeOld('t5', world(['kill', 'rm']).run), 'kill');
    assert.equal(closeOld('t5', world(['kill', 'rm'], undefined, 'listed', 'finished').run), 'kill', 'listed in any state: not gone');
    assert.equal(closeOld('t5', world(['kill', 'rm'], 'kill', 'fails').run), 'kill', 'hc ls failed: no proof it is gone');
    assert.equal(closeOld('t5', world(['kill', 'rm'], 'kill', 'garbage').run), 'kill', 'hc ls output unreadable: no proof it is gone');
    const noList = world(['kill', 'rm'], 'kill');
    const noListRun: Run = (cmd, args) => (args[0] === 'ls' ? { ok: true, stdout: '{"error":{"kind":"internal","message":"x"}}' } : noList.run(cmd, args));
    assert.equal(closeOld('t5', noListRun), 'kill', 'JSON without a terminals list: no proof it is gone');
  });

  test('parseTerminal reads the hc get shape', () => {
    const t = parseTerminal({ address: 't5', name: 'n', cwd: '/c', parent: 't1', die_with_parent: true, labels: { a: 'b', n: 1 }, state: 'live', status: { app: 'claude-code' } });
    assert.deepEqual(t, { address: 't5', name: 'n', cwd: '/c', parent: 't1', labels: { a: 'b' }, dieWithParent: true, state: 'live', app: 'claude-code' });
    assert.equal(parseTerminal({ error: {} }), undefined);
  });
});

describe('tmux, kitty and other', () => {
  test('tmux: /clear then the prompt into the own pane, with pauses', () => {
    const s = paneSteps('tmux', { TMUX_PANE: '%3' }, 'go on');
    assert.deepEqual(s.map((x) => x.args), [
      ['send-keys', '-t', '%3', '-l', '/clear'],
      ['send-keys', '-t', '%3', 'Enter'],
      ['send-keys', '-t', '%3', '-l', 'go on'],
      ['send-keys', '-t', '%3', 'Enter'],
    ]);
    assert.ok((s[0]?.pauseMs ?? 0) >= 1000 && (s[2]?.pauseMs ?? 0) >= 3000, 'waits for the turn to end and for /clear to finish');
  });

  test('kitty: send-text to its own window, through the listen socket when known', () => {
    const s = paneSteps('kitty', { KITTY_WINDOW_ID: '4', KITTY_LISTEN_ON: 'unix:/tmp/k' }, 'go on');
    assert.deepEqual(s.map((x) => x.args), [
      ['@', '--to', 'unix:/tmp/k', 'send-text', '--match', 'id:4', '/clear\\r'],
      ['@', '--to', 'unix:/tmp/k', 'send-text', '--match', 'id:4', 'go on\\r'],
    ]);
  });

  test('fork outside herdr: a new tmux window or kitty tab in the same folder', () => {
    assert.deepEqual(forkStep('tmux', {}, '/c', ['env', 'X=1', 'claude']), { cmd: 'tmux', args: ['new-window', '-c', '/c', '--', 'env', 'X=1', 'claude'] });
    assert.deepEqual(forkStep('kitty', {}, '/c', ['claude']), { cmd: 'kitty', args: ['@', 'launch', '--type=tab', '--cwd', '/c', 'claude'] });
  });

  test('other: one line naming the folder', () => {
    assert.match(manualLine('restart', '/c', '/f.md'), /fresh Claude session in \/c/);
    assert.match(manualLine('fork', '/c', '/f.md'), /AF_HANDOFF_FILE=\/f\.md/);
  });

  test('the detached relay inherits no herdr identity or Claude markers', () => {
    const e = relayEnv({ HC_TERMINAL_ID: 't1', HC_SCOPE: 's', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', PATH: '/bin', TMUX: 'x' });
    assert.deepEqual(e, { PATH: '/bin', TMUX: 'x' });
  });
});

// ---------- the add-dir trust prompt ----------

/** Claude Code v2.1.348's add-dir prompt as `hc read` showed it (2026-12-16), with a synthetic path. */
const addDirScreen = (dir: string, cursor: 'no' | 'yes' | 'none' = 'no') => [
  '',
  '────────────────────────────────────────',
  ' Adding a new directory:',
  '',
  ` ${dir}`,
  '',
  " This session hasn't worked here before. Is this a directory you created or one you trust?",
  " Claude Code'll be able to read, edit, and execute files here. Its skills, commands, and agents load and can run commands, and so can the git settings of its repository. Your answer holds for this",
  ' session. Starting Claude Code in this directory and trusting it there lasts, and covers its whole repository or everything below it.',
  '',
  ' Security guide',
  '',
  ` ${cursor === 'no' ? '❯' : ' '} No, exit`,
  ` ${cursor === 'yes' ? '❯' : ' '} Yes, add it`,
  '',
  ' enter to confirm · esc to exit',
].join('\n');

/** Claude's folder-trust prompt (a different prompt): never answered by the relay. */
const folderTrustScreen = [
  ' Accessing workspace:',
  '',
  ' /wt/x',
  '',
  ' Quick safety check: Is this a project you created or one you trust?',
  '',
  ' ❯ No, exit',
  '   Yes, I trust this folder',
  '',
  ' enter to confirm · esc to cancel',
].join('\n');

describe('add-dir prompt', () => {
  test('a kept directory: cursor moved from "No, exit" to "Yes, add it", then enter', () => {
    assert.deepEqual(addDirPrompt(addDirScreen('/data/d'), ['/data/d'], '/wt/x'), { dir: '/data/d', allowed: true, keys: ['down', 'enter'] });
    assert.deepEqual(addDirPrompt(addDirScreen('/data/d', 'yes'), ['/data/d'], '/wt/x')?.keys, ['enter']);
    assert.deepEqual(addDirPrompt(addDirScreen('/wt/x/sub'), ['sub'], '/wt/x')?.keys, ['down', 'enter'], 'a relative value resolves against the cwd');
  });

  test('a long path wrapped over two lines is read whole', () => {
    const screen = addDirScreen('/data/very/long/path/that/wra').replace('/wra', '/wra\n ps/here');
    assert.deepEqual(addDirPrompt(screen, ['/data/very/long/path/that/wraps/here'], '/'), { dir: '/data/very/long/path/that/wraps/here', allowed: true, keys: ['down', 'enter'] });
  });

  test('no keys: another directory, no cursor yet, a different prompt or a plain screen', () => {
    assert.deepEqual(addDirPrompt(addDirScreen('/home/u/secrets'), ['/data/d'], '/wt/x'), { dir: '/home/u/secrets', allowed: false });
    assert.deepEqual(addDirPrompt(addDirScreen('/data/d', 'none'), ['/data/d'], '/wt/x'), { dir: '/data/d', allowed: true });
    assert.equal(addDirPrompt(folderTrustScreen, ['/data/d', '/wt/x'], '/wt/x'), undefined);
    assert.equal(addDirPrompt('❯ Try "how does <filepath> work?"', ['/data/d'], '/wt/x'), undefined);
  });
});

// ---------- the whole relay with a fake hc ----------

interface Fake {
  calls: string[][];
  deps: RelayDeps;
}

/** A fake world: `terminals` answers `hc get` (and `hc ls` unless `ls` is given), `run` result and failures configurable; time advances with sleep. */
function fake(o: {
  terminals: Record<string, object>;
  ls?: object[];
  started?: object;
  failRun?: boolean;
  never?: boolean;
  failKill?: boolean;
  /** Like a real `--rm` terminal: `hc kill` ends it, herdr removes it at once, and kill exits non-zero (not_found). */
  killRemoves?: boolean;
  roots?: Record<string, string>;
  /** The new terminal shows this screen and stays down until `hc keys` is sent to it. */
  screen?: string;
  cmdline?: string[];
  /** Folder → its project's handoff folder; default: `/wt/x` (and below) keeps them in `/d/h`, any other folder elsewhere. */
  handoffs?: (cwd: string) => string;
}): Fake {
  const calls: string[][] = [];
  let clock = 0;
  let gets = 0;
  let keys = 0;
  const ok = (v: unknown) => ({ ok: true as const, stdout: JSON.stringify(v) });
  const run: Run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git') {
      const root = o.roots?.[args[1] ?? ''];
      return root ? { ok: true, stdout: `worktree ${root}\nHEAD a\n` } : { ok: false };
    }
    const [verb, target] = args;
    if (verb === 'get') {
      if (target === 't99') {
        gets++;
        const blocked = o.screen !== undefined && keys === 0;
        return ok({ address: 't99', state: 'live', status: o.never || blocked || gets < 2 ? {} : { app: 'claude-code' } });
      }
      const known = target === undefined ? undefined : o.terminals[target];
      return known ? ok(known) : { ok: false };
    }
    if (verb === 'ls') return ok({ terminals: o.ls ?? Object.values(o.terminals) });
    if (verb === 'read') return { ok: true, stdout: keys === 0 ? (o.screen ?? '') : '' };
    if (verb === 'keys') keys++;
    if (verb === 'run') return o.failRun ? { ok: false } : ok(o.started ?? { address: 't99', state: 'live' });
    if (verb === 'kill' && o.failKill) return { ok: false };
    if (verb === 'kill' && o.killRemoves && target !== undefined) {
      delete o.terminals[target];
      return { ok: false };
    }
    if (verb === 'rm' && o.killRemoves && target !== undefined && !o.terminals[target]) return { ok: false };
    return ok({});
  };
  return {
    calls,
    deps: { run, sleep: async (ms) => void (clock += ms), now: () => clock, env: { AF_DATA_DIR: '/nonexistent/af-data' }, cmdline: () => o.cmdline ?? ['claude', '--model', 'opus', '--dangerously-skip-permissions'], isDir: (p) => p.startsWith('/data/'), handoffs: o.handoffs ?? projectHandoffs },
  };
}

/** Synthetic projects: `/wt/x` keeps its handoffs in `/d/h`, `/proj/other` in `/d/other`. */
const projectHandoffs = (cwd: string) => (cwd === '/wt/x' || cwd.startsWith('/wt/x/') ? '/d/h' : `/d/elsewhere${cwd}`);

const oldWorker = { address: 't5', name: 'login-redirect', cwd: '/wt/x', parent: 't1', die_with_parent: false, labels: { 'herdr.space': 's', 'herdr.tab': 'tb-x', 'harness.role': 'worker' }, state: 'live' };
const job = (over: Partial<Job> = {}): Job => ({ mode: 'restart', place: 'herdr', file: '/d/h/a-12345678.md', cwd: '/wt/x', session: 's1', owner: 42, terminal: 't5', ...over });
const hcVerbs = (f: Fake) => f.calls.filter((c) => c[0] === 'hc').map((c) => `${c[1]} ${c[2] ?? ''}`.trim());

describe('relay (herdr)', () => {
  test('restart: get old → get parent → run → wait for Claude → close old → tell the parent the new name', async () => {
    const f = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' } } });
    const r = await relay(job(), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'restarted in t99' });
    assert.deepEqual(hcVerbs(f), ['get t5', 'get t1', 'run --bg', 'get t99', 'get t99', 'keep t5', 'kill t5', 'rm t5', 'send t1']);
    const run = f.calls.find((c) => c[1] === 'run')!;
    assert.deepEqual(run.slice(run.indexOf('--')), ['--', 'env', 'AF_HANDOFF_FILE=/d/h/a-12345678.md', 'claude', CONTINUE_PROMPT.restart, '--model', 'opus']);
    assert.ok(run.includes('login-redirect-r2') && run.includes('--outlive-parent'));
    const send = f.calls.find((c) => c[1] === 'send')!;
    assert.match(send[3] ?? '', /login-redirect \(t5\).*t99/);
  });

  test('a lead (no parent): no parent lookup, no message', async () => {
    const f = fake({ terminals: { t5: { ...oldWorker, parent: undefined, labels: { 'herdr.space': 's', 'herdr.tab': 't' } } } });
    assert.equal((await relay(job(), f.deps)).ok, true);
    assert.deepEqual(hcVerbs(f), ['get t5', 'run --bg', 'get t99', 'get t99', 'keep t5', 'kill t5', 'rm t5']);
  });

  test('orphan with a live lead of the same repo: attach to it and tell it', async () => {
    const f = fake({
      terminals: { t5: oldWorker, t2: { address: 't2', cwd: '/repo', state: 'live', labels: {} }, t3: { address: 't3', cwd: '/other', state: 'live', labels: {} } },
      ls: [{ address: 't2', agent: 'claude-code', state: 'live' }, { address: 't3', agent: 'claude-code', state: 'live' }, { address: 't5', agent: 'claude-code', state: 'live', parent: 't1' }],
      roots: { '/wt/x': '/repo', '/repo': '/repo', '/other': '/other' },
    });
    const r = await relay(job(), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'restarted in t99, now a worker of lead t2' });
    const run = f.calls.find((c) => c[1] === 'run')!;
    assert.deepEqual(run.slice(run.indexOf('--parent'), run.indexOf('--parent') + 3), ['--parent', 't2', '--outlive-parent']);
    assert.equal(f.calls.find((c) => c[1] === 'send')?.[2], 't2');
  });

  test('parentless worker with a live lead of the same repo: attach to it and tell it', async () => {
    const f = fake({
      terminals: { t5: { ...oldWorker, parent: undefined }, t2: { address: 't2', cwd: '/repo', state: 'live', labels: {} }, t3: { address: 't3', cwd: '/other', state: 'live', labels: {} } },
      ls: [{ address: 't2', agent: 'claude-code', state: 'live' }, { address: 't3', agent: 'claude-code', state: 'live' }, { address: 't5', agent: 'claude-code', state: 'live' }],
      roots: { '/wt/x': '/repo', '/repo': '/repo', '/other': '/other' },
    });
    const r = await relay(job(), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'restarted in t99, now a worker of lead t2' });
    const run = f.calls.find((c) => c[1] === 'run')!;
    assert.deepEqual(run.slice(run.indexOf('--parent'), run.indexOf('--parent') + 3), ['--parent', 't2', '--outlive-parent']);
    assert.ok(!run.includes('--no-parent'));
    assert.equal(f.calls.find((c) => c[1] === 'send')?.[2], 't2');
  });

  test('parentless worker with no lead: stays a parentless worker, nobody told', async () => {
    const f = fake({ terminals: { t5: { ...oldWorker, parent: undefined } }, ls: [{ address: 't5', agent: 'claude-code', state: 'live' }], roots: { '/wt/x': '/repo' } });
    const r = await relay(job(), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'restarted in t99, a parentless worker' });
    const run = f.calls.find((c) => c[1] === 'run')!;
    assert.ok(run.includes('harness.role=worker') && !run.includes('--parent') && run.includes('--no-parent'));
    assert.ok(f.calls.some((c) => c[1] === 'ls'), 'looked for a lead');
    assert.ok(!f.calls.some((c) => c[1] === 'send'));
  });

  test('orphan with no lead: a parentless worker, nobody told', async () => {
    const f = fake({ terminals: { t5: { ...oldWorker, labels: { 'herdr.space': 's', 'herdr.tab': 't' } } }, roots: { '/wt/x': '/repo' } });
    const r = await relay(job(), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'restarted in t99, a parentless worker' });
    const run = f.calls.find((c) => c[1] === 'run')!;
    assert.ok(run.includes('harness.role=worker') && !run.includes('--parent') && run.includes('--no-parent'));
    assert.ok(!f.calls.some((c) => c[1] === 'send'));
  });

  test('fork: starts the second terminal, never closes the old one, tells the parent', async () => {
    const f = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' } } });
    const r = await relay(job({ mode: 'fork', focus: 'retries' }), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'fork started in t99' });
    assert.ok(!f.calls.some((c) => ['keep', 'kill', 'rm'].includes(c[1] ?? '')));
    const run = f.calls.find((c) => c[1] === 'run')!;
    assert.ok(run.includes(CONTINUE_PROMPT.fork));
    assert.ok(f.calls.some((c) => c[1] === 'send' && c[2] === 't1'));
  });

  test('failures degrade and keep the old terminal', async () => {
    const noOld = fake({ terminals: {} });
    assert.deepEqual(await relay(job(), noOld.deps), { ok: false, rule: 'relay-hc-get', reason: 'herdr did not describe terminal t5' });

    const runFails = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' } }, failRun: true });
    assert.equal((await relay(job(), runFails.deps)).ok, false);
    assert.ok(!runFails.calls.some((c) => c[1] === 'kill'));

    const never = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' } }, never: true });
    const r = await relay(job(), never.deps);
    assert.equal(r.ok === false && r.rule, 'relay-not-live');
    assert.ok(!never.calls.some((c) => c[1] === 'kill'), 'the old terminal is kept when the new Claude never came up');
    assert.ok(never.deps.now() >= LIVE_WAIT_MS);

    const ended = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' }, t98: { address: 't98', state: 'finished' } }, started: { address: 't98', state: 'live' } });
    const e = await relay(job(), ended.deps);
    assert.equal(e.ok === false && e.rule, 'relay-new-ended');

    const killFails = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' } }, failKill: true });
    const k = await relay(job(), killFails.deps);
    assert.equal(k.ok === false && k.rule, 'relay-close-old');
    assert.equal(k.ok === false && k.tool, 'hc kill', 'the event names the failing step');

    assert.deepEqual(await relay(job({ terminal: undefined }), noOld.deps), { ok: false, rule: 'relay-no-terminal', reason: 'no hc terminal id' });
  });

  test('a --rm old terminal: kill exits non-zero because herdr removed it — closed, not degraded', async () => {
    const f = fake({ terminals: { t5: { ...oldWorker }, t1: { address: 't1', state: 'live' } }, killRemoves: true });
    const r = await relay(job(), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'restarted in t99' });
    assert.deepEqual(hcVerbs(f).slice(-4), ['keep t5', 'kill t5', 'ls --all', 'send t1'], 'rm is skipped once hc ls --all no longer lists it');
  });

  test('add-dir prompt naming a kept directory: answered once, then the restart goes on', async () => {
    const f = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' } }, screen: addDirScreen('/data/d'), cmdline: ['claude', '--add-dir', '/data/d', 'Say hi in one line.'] });
    const r = await relay(job(), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'restarted in t99; answered the add-dir prompt for /data/d' });
    const keys = f.calls.filter((c) => c[1] === 'keys');
    assert.deepEqual(keys, [['hc', 'keys', 't99', 'down', 'enter']]);
    const run = f.calls.find((c) => c[1] === 'run')!;
    assert.deepEqual(run.slice(run.indexOf('--') + 4), [CONTINUE_PROMPT.restart, '--add-dir', '/data/d'], 'the swallowed prompt is not passed as a directory');
    assert.ok(f.calls.some((c) => c[1] === 'kill' && c[2] === 't5'));
    const send = f.calls.find((c) => c[1] === 'send')!;
    assert.equal(send[2], 't1');
    assert.match(send[3] ?? '', /The relay answered its add-dir prompt for \/data\/d\.$/, 'the parent learns the prompt was answered');
  });

  test('add-dir prompt naming another directory: no keys, the old terminal kept', async () => {
    const f = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' } }, screen: addDirScreen('/home/u/other'), cmdline: ['claude', '--add-dir', '/data/d'] });
    const r = await relay(job(), f.deps);
    assert.equal(r.ok === false && r.rule, 'relay-not-live');
    assert.match(r.ok === false ? r.reason : '', /left the add-dir prompt for \/home\/u\/other unanswered/);
    assert.ok(!f.calls.some((c) => c[1] === 'keys'));
    assert.ok(!f.calls.some((c) => c[1] === 'kill'));
  });

  test('a different blocking prompt: no keys', async () => {
    const f = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' } }, screen: folderTrustScreen, cmdline: ['claude', '--add-dir', '/data/d'] });
    const r = await relay(job(), f.deps);
    assert.equal(r.ok === false && r.rule, 'relay-not-live');
    assert.ok(!f.calls.some((c) => c[1] === 'keys'));
  });

  test('no kept --add-dir: the screen is never read', async () => {
    const f = fake({ terminals: { t5: oldWorker, t1: { address: 't1', state: 'live' } } });
    await relay(job(), f.deps);
    assert.ok(!f.calls.some((c) => c[1] === 'read'));
  });

  test('a throwing dependency is an internal error, never an exception', async () => {
    const f = fake({ terminals: {} });
    const r = await relay(job(), { ...f.deps, run: () => { throw new Error('boom'); } });
    assert.deepEqual(r, { ok: false, rule: 'relay-internal-error', reason: 'internal error (Error)' });
  });
});

describe('relay cwd guard (herdr)', () => {
  const lead = { ...oldWorker, parent: undefined, labels: { 'herdr.space': 's', 'herdr.tab': 't' } };
  const runCwd = (f: Fake) => {
    const run = f.calls.find((c) => c[1] === 'run')!;
    return run[run.indexOf('--cwd') + 1];
  };

  test('relayCwd: the terminal folder when its project holds the handoff, else the hook cwd, else none', () => {
    const t = terminal({ cwd: '/wt/x' });
    assert.equal(relayCwd(job(), t, projectHandoffs), '/wt/x');
    assert.equal(relayCwd(job({ cwd: '/wt/x/sub' }), terminal({ cwd: '/proj/other' }), projectHandoffs), '/wt/x/sub');
    assert.equal(relayCwd(job(), terminal({ cwd: undefined }), projectHandoffs), '/wt/x');
    assert.equal(relayCwd(job({ cwd: '/proj/other' }), terminal({ cwd: '/proj/third' }), projectHandoffs), undefined);
  });

  test('right cwd: the terminal folder is used, no warning', async () => {
    const f = fake({ terminals: { t5: lead } });
    const r = await relay(job(), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'restarted in t99' });
    assert.equal(runCwd(f), '/wt/x');
  });

  test('terminal started in another project (live case 2026-12-20): the new session starts in the hook cwd, with a warning', async () => {
    const f = fake({ terminals: { t5: { ...lead, cwd: '/proj/other' } } });
    const r = await relay(job(), f.deps);
    assert.equal(r.ok, true);
    assert.equal(r.ok && r.warn, 'relay-cwd-fallback');
    assert.match(r.ok ? r.detail : '', /started in \/wt\/x: the terminal's folder \/proj\/other belongs to another project/);
    assert.equal(runCwd(f), '/wt/x');
    assert.ok(!f.calls.some((c) => c[0] === 'hc' && c[1] === 'run' && c.includes('/proj/other')), 'never started in the other project');
  });

  test('wrong cwd: neither folder belongs to the handoff project — refused before hc run, old terminal kept, the line names the folder', async () => {
    const f = fake({ terminals: { t5: { ...lead, cwd: '/proj/other' } } });
    const r = await relay(job({ cwd: '/proj/third' }), f.deps);
    assert.equal(r.ok === false && r.rule, 'relay-cwd-mismatch');
    assert.match(r.ok ? '' : r.reason, /t5 kept\. To continue, start a fresh Claude session in \/proj\/third/);
    assert.deepEqual(hcVerbs(f), ['get t5'], 'no hc run, no close');
    const fork = await relay(job({ mode: 'fork', cwd: '/proj/third' }), fake({ terminals: { t5: { ...lead, cwd: '/proj/other' } } }).deps);
    assert.equal(fork.ok === false && fork.rule, 'relay-cwd-mismatch', 'a fork is guarded too');
  });

  test('cwd missing from hc get: falls back to the hook cwd as before, no warning', async () => {
    const f = fake({ terminals: { t5: { ...lead, cwd: undefined } } });
    const r = await relay(job(), f.deps);
    assert.deepEqual(r, { ok: true, detail: 'restarted in t99' });
    assert.equal(runCwd(f), '/wt/x');
  });

  describe('real checkouts through handoffPlace: a linked worktree shares the handoff folder with the main checkout', () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
    const withRepo = async (registered: boolean, fn: (s: { root: string; wt: string; start: (terminalCwd: string, sessionCwd: string) => Promise<{ cwd: string | undefined; r: Awaited<ReturnType<typeof relay>> }> }) => Promise<void>) => {
      // The canonical path, as git prints it: on Windows the temp folder can be an 8.3 short path, which only `.native` expands.
      const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'af-relay-cwd-')));
      try {
        const root = path.join(base, 'shop');
        const wt = path.join(base, 'wt', 'fix-a');
        const env = { AF_DATA_DIR: path.join(base, 'data') };
        mkdirSync(path.join(root, 'src'), { recursive: true });
        writeFileSync(path.join(root, 'src', 'a.ts'), 'a\n');
        git(root, 'init', '-q', '-b', 'main');
        git(root, 'add', '.');
        git(root, 'commit', '-q', '-m', 'init');
        git(root, 'worktree', 'add', '-q', '-b', 'fix/a', wt);
        if (registered) {
          mkdirSync(env.AF_DATA_DIR);
          writeFileSync(path.join(env.AF_DATA_DIR, 'projects.json'), JSON.stringify({ projects: [{ client: 'acme', project: 'shop', paths: [root] }] }));
        }
        assert.equal(handoffPlace(wt, env).dir, handoffPlace(root, env).dir, 'the handoff folder alone cannot tell the checkouts apart');
        const start = async (terminalCwd: string, sessionCwd: string) => {
          const f = fake({ terminals: { t5: { ...lead, cwd: terminalCwd } } });
          const file = path.join(handoffPlace(sessionCwd, env).dir, 'handoffs', 'a-12345678.md');
          const r = await relay(job({ cwd: sessionCwd, file }), { ...f.deps, env, handoffs: undefined });
          return { cwd: runCwd(f), r };
        };
        await fn({ root, wt, start });
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    };

    for (const registered of [false, true]) {
      const kind = registered ? 'registered project' : 'unregistered repository';
      test(`${kind}: the terminal started in the other checkout — the session's own checkout is used, both directions`, () =>
        withRepo(registered, async ({ root, wt, start }) => {
          for (const [terminalCwd, sessionCwd] of [[root, wt], [wt, root]] as const) {
            const { cwd, r } = await start(terminalCwd, sessionCwd);
            assert.equal(cwd, sessionCwd);
            assert.equal(r.ok && r.warn, 'relay-cwd-fallback');
            assert.ok(r.ok && r.detail.includes(`the terminal's folder ${terminalCwd} is outside the session's checkout`), r.ok ? r.detail : r.reason);
            assert.ok(r.ok && !r.detail.includes('another project'));
          }
        }));
      test(`${kind}: the terminal's folder is kept when the session only moved inside the same checkout`, () =>
        withRepo(registered, async ({ wt, start }) => {
          const { cwd, r } = await start(wt, path.join(wt, 'src'));
          assert.equal(cwd, wt);
          assert.deepEqual(r, { ok: true, detail: 'restarted in t99' });
        }));
    }
  });

  test('failure notification: a cwd refusal names the folder; other failures keep the /clear line', () => {
    assert.match(failureBody({ rule: 'relay-cwd-mismatch' }, job({ cwd: '/proj/right' })), /no folder of its project.*start a fresh Claude session in \/proj\/right/);
    assert.equal(failureBody({ rule: 'relay-hc-run' }, job()), 'The handoff is saved, but the fresh session did not start. Run /clear to continue.');
  });
});

describe('relay (tmux, kitty, other)', () => {
  test('tmux restart types into the pane; a failed tmux degrades', async () => {
    const f = fake({ terminals: {} });
    const calls: string[][] = [];
    const ok = await relay(job({ place: 'tmux', terminal: undefined }), { ...f.deps, env: { AF_DATA_DIR: '/nonexistent/af-data', TMUX_PANE: '%1' }, run: (c, a) => (calls.push([c, ...a]), { ok: true, stdout: '' }) });
    assert.deepEqual(ok, { ok: true, detail: '/clear typed into the tmux pane' });
    assert.equal(calls.length, 4);
    const bad = await relay(job({ place: 'kitty', terminal: undefined }), { ...f.deps, run: () => ({ ok: false }) });
    assert.equal(bad.ok === false && bad.rule, 'relay-pane');
  });

  test('tmux fork opens a window with the pinned command', async () => {
    const f = fake({ terminals: {} });
    const calls: string[][] = [];
    const r = await relay(job({ place: 'tmux', mode: 'fork' }), { ...f.deps, run: (c, a) => (calls.push([c, ...a]), { ok: true, stdout: '' }) });
    assert.equal(r.ok, true);
    assert.deepEqual(calls[0]?.slice(0, 5), ['tmux', 'new-window', '-c', '/wt/x', '--']);
    assert.ok(calls[0]?.includes('AF_HANDOFF_FILE=/d/h/a-12345678.md'));
  });

  test('other: unsupported, with the manual line', async () => {
    const f = fake({ terminals: {} });
    const r = await relay(job({ place: 'other' }), f.deps);
    assert.equal(r.ok === false && r.rule, 'relay-unsupported');
  });
});
