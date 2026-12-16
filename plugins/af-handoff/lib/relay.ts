/**
 * Handoff relay (docs/stage-3-plan.md §11, part 2): once a handoff is written, a detached process continues the
 * work in a fresh session — a restart (the old session closes) or a fork (the old session keeps running).
 *
 * | Where    | Restart                                                                                     | Fork                         |
 * | -------- | ------------------------------------------------------------------------------------------- | ---------------------------- |
 * | herdr    | `hc get` the old terminal → `hc run --bg --keep --rm --json` with its cwd, labels, parent,   | the same `hc run`, the old   |
 * |          | running `env AF_HANDOFF_FILE=<file> claude <kept flags> "<prompt>"` → wait until its Claude  | terminal stays               |
 * |          | is up → `hc keep --off`, `hc kill`, `hc rm` the old one                                      |                              |
 * | tmux     | type `/clear`, then the continue prompt, into the same pane                                 | a new window with the command|
 * | kitty    | the same through `kitty @ send-text`                                                        | a new tab with the command   |
 * | other    | one line: start a fresh session in the same folder                                         | the same line                |
 *
 * Every `hc`, `git`, `tmux` and `kitty` call goes through `Run` (in production `runTool`, which strips the session's
 * herdr identity), so tests drive the whole sequence with a fake. Nothing here reads transcript content.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Run = (cmd: string, args: string[], opts?: { cwd?: string; timeoutMs?: number }) => { ok: true; stdout: string } | { ok: false };

export type Place = 'herdr' | 'tmux' | 'kitty' | 'other';
export type Mode = 'restart' | 'fork';

export const ROLE_LABEL = 'harness.role';
/** Labels herdr sets on its own: never copied to the new terminal. */
const HERDR_OWN_LABELS = new Set(['where']);
/** How long the new herdr terminal gets to bring its Claude up before the old one is kept and the relay gives up. */
export const LIVE_WAIT_MS = 60_000;

const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Where this session runs; herdr wins over a tmux or kitty around it. */
export function detectPlace(env: NodeJS.ProcessEnv = process.env): Place {
  if (env.HC_TERMINAL_ID) return 'herdr';
  if (env.TMUX && env.TMUX_PANE) return 'tmux';
  if (env.KITTY_WINDOW_ID) return 'kitty';
  return 'other';
}

// ---------- kept flags (§11 allow-list) ----------

/** Flags that take one value (`--model x` or `--model=x`). */
const VALUE_FLAGS = new Set(['--model', '--settings', '--setting-sources', '--plugin-dir', '--permission-mode', '--agent', '--effort', '--append-system-prompt', '--fallback-model']);
/** Flags that take one or more values, up to the next flag. */
const LIST_FLAGS = new Set(['--add-dir', '--mcp-config', '--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools']);
/** Flags without a value. */
const BOOL_FLAGS = new Set(['--verbose', '--strict-mcp-config']);
/** A restart must not widen what the session may do. */
const BYPASS_MODES = new Set(['bypassPermissions']);

/**
 * The §11 allow-list taken from a Claude command line (argv without the program). Everything else — unknown flags,
 * their values, positional prompts, `--dangerously-skip-permissions`, `--permission-mode bypassPermissions` — is dropped.
 */
export function keptFlags(args: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  /** The next argument when it is a value (not a flag), consumed. */
  const value = (): string | undefined => {
    const n = args[i + 1];
    if (n === undefined || n.startsWith('-')) return undefined;
    i++;
    return n;
  };
  for (; i < args.length; i++) {
    const a = args[i] ?? '';
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    const flag = eq > 0 ? a.slice(0, eq) : a;
    const inline = eq > 0 ? a.slice(eq + 1) : undefined;
    if (BOOL_FLAGS.has(flag) && inline === undefined) {
      out.push(flag);
    } else if (VALUE_FLAGS.has(flag)) {
      const v = inline ?? value();
      if (v === undefined) continue;
      if (flag === '--permission-mode' && BYPASS_MODES.has(v)) continue;
      out.push(flag, v);
    } else if (LIST_FLAGS.has(flag)) {
      const values = inline !== undefined ? [inline] : [];
      for (let v = inline === undefined ? value() : undefined; v !== undefined; v = value()) values.push(v);
      if (values.length) out.push(flag, ...values);
    }
  }
  return out;
}

/**
 * The program part of a Claude command line: `claude(.exe)`, or `node <script with "claude" in its path>`.
 * Anything else (a wrapper, a shell, a herdr process) is not trusted: plain `claude` and no flags.
 */
export function claudeProgram(argv: string[]): { program: string[]; args: string[] } {
  const first = argv[0];
  const plain = { program: ['claude'], args: [] };
  if (first === undefined) return plain;
  const base = path.basename(first).toLowerCase();
  if (/^claude(\.exe)?$/.test(base)) return { program: [first], args: argv.slice(1) };
  const script = argv[1];
  if (/^node(\.exe)?$/.test(base) && script !== undefined && /claude/i.test(script)) return { program: [first, script], args: argv.slice(2) };
  return plain;
}

/** Command line of a process from /proc (Linux, WSL); undefined elsewhere. */
export function readCmdline(pid: number): string[] | undefined {
  try {
    const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    const argv = raw.split('\0').filter((s, i, a) => s !== '' || i < a.length - 1);
    return argv.length ? argv : undefined;
  } catch {
    return undefined;
  }
}

export const CONTINUE_PROMPT = {
  restart: 'Continue the work from the handoff loaded at session start: begin with its next step.',
  fork: 'This is a forked session. Continue the focus named in the handoff loaded at session start: begin with its next step. The session that forked you keeps running; do not touch its work.',
} as const;

/**
 * `env AF_HANDOFF_FILE=<file> <claude> "<prompt>" <kept flags>` — argv, no shell. The prompt comes before the flags:
 * list flags (`--add-dir <directories...>`) take every value after them, so a prompt after them would become a value.
 */
export function sessionCommand(file: string, argv: string[] | undefined, mode: Mode): string[] {
  const { program, args } = claudeProgram(argv ?? []);
  return ['env', `AF_HANDOFF_FILE=${file}`, ...program, CONTINUE_PROMPT[mode], ...keptFlags(args)];
}

// ---------- herdr ----------

export interface Terminal {
  address: string;
  name?: string;
  cwd?: string;
  parent?: string;
  labels: Record<string, string>;
  dieWithParent: boolean;
  state?: string;
  app?: string;
}

export function parseTerminal(v: unknown): Terminal | undefined {
  const g = obj(v);
  const address = str(g.address);
  if (!address) return undefined;
  const labels: Record<string, string> = {};
  for (const [k, val] of Object.entries(obj(g.labels))) if (typeof val === 'string') labels[k] = val;
  return {
    address,
    name: str(g.name),
    cwd: str(g.cwd),
    parent: str(g.parent),
    labels,
    dieWithParent: g.die_with_parent === true,
    state: str(g.state),
    app: str(obj(g.status).app),
  };
}

/**
 * Who the new terminal reports to:
 * - `none` — the old one had no parent (a lead or a plain session): neither has the new one;
 * - `same` — the old parent is still live;
 * - `lead` — the old parent is gone and a live lead of the same repository exists: the new one becomes its worker;
 * - `orphan` — no parent left and no lead: a parentless worker (`harness.role=worker`), so it never acts as a lead.
 */
export type ParentPlan = { kind: 'none' } | { kind: 'same'; parent: string } | { kind: 'lead'; parent: string } | { kind: 'orphan' };

export function decideParent(old: Terminal, parentLive: boolean, lead: string | undefined): ParentPlan {
  if (!old.parent) return { kind: 'none' };
  if (parentLive) return { kind: 'same', parent: old.parent };
  if (lead) return { kind: 'lead', parent: lead };
  return { kind: 'orphan' };
}

export interface LeadCandidate {
  address: string;
  parent?: string;
  role?: string;
  /** Main checkout of the candidate's cwd; undefined when it is not in a repository. */
  root?: string;
  live: boolean;
}

/** The live lead of the repository whose main checkout is `root`: no parent, not a worker or scout, same main checkout. */
export function pickLead(root: string | undefined, candidates: LeadCandidate[], exclude: string): string | undefined {
  if (!root) return undefined;
  const lead = candidates.find((c) => c.live && c.address !== exclude && !c.parent && (c.role === undefined || c.role === 'lead') && c.root === path.resolve(root));
  return lead?.address;
}

/** The main checkout: the first `worktree` line of `git worktree list --porcelain`. */
export function mainCheckout(porcelain: string): string | undefined {
  const line = porcelain.split(/\r?\n/).find((l) => l.startsWith('worktree '));
  return line ? path.resolve(line.slice('worktree '.length).trim()) : undefined;
}

/** The name the new terminal gets; undefined means none (herdr names must be unique among live terminals). */
export function relayName(old: Terminal, mode: Mode): string | undefined {
  if (mode === 'fork' || !old.name) return undefined;
  const m = /^(.*?)-r(\d+)$/.exec(old.name);
  const base = m?.[1] ?? old.name;
  const n = m ? Number(m[2]) + 1 : 2;
  const suffix = `-r${n}`;
  return `${base.slice(0, 32 - suffix.length).replace(/-+$/, '')}${suffix}`;
}

const tabSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');

/** Arguments of the `hc run` that starts the new terminal. */
export function herdrRunArgs(o: { old: Terminal; mode: Mode; parent: ParentPlan; command: string[]; focus?: string }): string[] {
  const { old, mode, parent } = o;
  const labels = { ...Object.fromEntries(Object.entries(old.labels).filter(([k]) => !HERDR_OWN_LABELS.has(k))) };
  if (parent.kind === 'orphan') labels[ROLE_LABEL] = 'worker';
  if (mode === 'fork') labels['herdr.tab'] = `tb-fork${o.focus && tabSlug(o.focus) ? `-${tabSlug(o.focus)}` : ''}`;
  const args = ['run', '--bg', '--keep', '--rm', '--json'];
  const name = relayName(old, mode);
  if (name) args.push('--name', name);
  if (old.cwd) args.push('--cwd', old.cwd);
  for (const [k, v] of Object.entries(labels)) args.push('--label', `${k}=${v}`);
  if (parent.kind === 'same' || parent.kind === 'lead') {
    args.push('--parent', parent.parent);
    if (parent.kind === 'lead' || !old.dieWithParent) args.push('--outlive-parent');
  } else {
    // Explicit: hc's default parent is "the terminal it is started from", and closing the old one must not end the new one.
    args.push('--no-parent');
  }
  return [...args, '--', ...o.command];
}

/** Closing the old terminal: no recovery, end its program, remove it. */
export function closeSteps(address: string): string[][] {
  return [
    ['keep', address, '--off', '--json'],
    ['kill', address, '--json'],
    ['rm', address, '--json'],
  ];
}

// ---------- tmux / kitty ----------

/** Typing `/clear`, then the prompt, into the session's own pane. Each entry: program, args, pause before it in ms. */
export function paneSteps(place: 'tmux' | 'kitty', env: NodeJS.ProcessEnv, prompt: string): Array<{ cmd: string; args: string[]; pauseMs: number }> {
  if (place === 'tmux') {
    const pane = env.TMUX_PANE ?? '';
    return [
      { cmd: 'tmux', args: ['send-keys', '-t', pane, '-l', '/clear'], pauseMs: 1500 },
      { cmd: 'tmux', args: ['send-keys', '-t', pane, 'Enter'], pauseMs: 200 },
      { cmd: 'tmux', args: ['send-keys', '-t', pane, '-l', prompt], pauseMs: 4000 },
      { cmd: 'tmux', args: ['send-keys', '-t', pane, 'Enter'], pauseMs: 200 },
    ];
  }
  const to = env.KITTY_LISTEN_ON ? ['--to', env.KITTY_LISTEN_ON] : [];
  const match = ['--match', `id:${env.KITTY_WINDOW_ID ?? ''}`];
  return [
    { cmd: 'kitty', args: ['@', ...to, 'send-text', ...match, '/clear\\r'], pauseMs: 1500 },
    { cmd: 'kitty', args: ['@', ...to, 'send-text', ...match, `${prompt.replace(/\\/g, '\\\\')}\\r`], pauseMs: 4000 },
  ];
}

/** A fork outside herdr: the command in a new tmux window or kitty tab. */
export function forkStep(place: 'tmux' | 'kitty', env: NodeJS.ProcessEnv, cwd: string, command: string[]): { cmd: string; args: string[] } {
  if (place === 'tmux') return { cmd: 'tmux', args: ['new-window', '-c', cwd, '--', ...command] };
  const to = env.KITTY_LISTEN_ON ? ['--to', env.KITTY_LISTEN_ON] : [];
  return { cmd: 'kitty', args: ['@', ...to, 'launch', '--type=tab', '--cwd', cwd, ...command] };
}

/** The one line for a place the relay cannot drive. */
export function manualLine(mode: Mode, cwd: string, file: string): string {
  return mode === 'restart'
    ? `start a fresh Claude session in ${cwd}: it continues from the handoff automatically (or run /clear here).`
    : `start a second Claude session in ${cwd} with AF_HANDOFF_FILE=${file} set: it continues the fork from that handoff.`;
}

// ---------- the job ----------

export interface Job {
  mode: Mode;
  place: Place;
  /** The handoff file the new session restores. */
  file: string;
  cwd: string;
  session: string;
  /** The old session's Claude process: its command line gives the kept flags. */
  owner: number;
  /** The old session's hc terminal (herdr only). */
  terminal?: string;
  /** The fork's focus, for the new tab's label. */
  focus?: string;
}

export interface RelayDeps {
  run: Run;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  env: NodeJS.ProcessEnv;
  cmdline: (pid: number) => string[] | undefined;
}

export type RelayResult = { ok: true; detail: string } | { ok: false; rule: string; reason: string };

const parse = (r: ReturnType<Run>): unknown => {
  if (!r.ok) return undefined;
  try {
    return JSON.parse(r.stdout);
  } catch {
    return undefined;
  }
};

function repoRoot(cwd: string | undefined, run: Run): string | undefined {
  if (!cwd) return undefined;
  const r = run('git', ['-C', cwd, 'worktree', 'list', '--porcelain']);
  return r.ok ? mainCheckout(r.stdout) : undefined;
}

/** The live lead of the repository the old terminal works in, from `hc ls` and one `hc get` per candidate. */
export function findLead(old: Terminal, run: Run): string | undefined {
  const root = repoRoot(old.cwd, run);
  if (!root) return undefined;
  const list = obj(parse(run('hc', ['ls', '--json']))).terminals;
  if (!Array.isArray(list)) return undefined;
  const candidates: LeadCandidate[] = [];
  for (const item of list) {
    const t = obj(item);
    const address = str(t.address);
    if (!address || address === old.address || str(t.parent) || str(t.state) !== 'live' || str(t.agent) !== 'claude-code') continue;
    const full = parseTerminal(parse(run('hc', ['get', address, '--json'])));
    if (!full) continue;
    candidates.push({ address, parent: full.parent, role: full.labels[ROLE_LABEL], root: repoRoot(full.cwd, run), live: full.state === 'live' });
  }
  return pickLead(root, candidates, old.address);
}

async function herdr(job: Job, d: RelayDeps): Promise<RelayResult> {
  if (!job.terminal) return { ok: false, rule: 'relay-no-terminal', reason: 'no hc terminal id' };
  const old = parseTerminal(parse(d.run('hc', ['get', job.terminal, '--json'])));
  if (!old) return { ok: false, rule: 'relay-hc-get', reason: `herdr did not describe terminal ${job.terminal}` };
  const parentLive = old.parent ? parseTerminal(parse(d.run('hc', ['get', old.parent, '--json'])))?.state === 'live' : false;
  const plan = decideParent(old, parentLive, old.parent && !parentLive ? findLead(old, d.run) : undefined);
  const command = sessionCommand(job.file, d.cmdline(job.owner), job.mode);
  const started = parseTerminal(parse(d.run('hc', herdrRunArgs({ old: { ...old, cwd: old.cwd ?? job.cwd }, mode: job.mode, parent: plan, command, focus: job.focus }), { timeoutMs: 30_000 })));
  if (!started) return { ok: false, rule: 'relay-hc-run', reason: 'hc run did not start the new terminal' };

  // The new terminal is live at once; wait until its Claude reports itself.
  const deadline = d.now() + LIVE_WAIT_MS;
  let up = false;
  while (d.now() < deadline) {
    const t = parseTerminal(parse(d.run('hc', ['get', started.address, '--json'])));
    if (t && t.state !== 'live') return { ok: false, rule: 'relay-new-ended', reason: `new terminal ${started.address} ended before its Claude came up; ${old.address} kept` };
    if (t?.app === 'claude-code') {
      up = true;
      break;
    }
    await d.sleep(1000);
  }
  if (!up) return { ok: false, rule: 'relay-not-live', reason: `new terminal ${started.address} did not bring Claude up in ${LIVE_WAIT_MS / 1000}s; ${old.address} kept` };
  const parentNote = plan.kind === 'lead' ? `, now a worker of lead ${plan.parent}` : plan.kind === 'orphan' ? ', a parentless worker' : '';
  const tell = (text: string) => {
    if (plan.kind === 'same' || plan.kind === 'lead') d.run('hc', parentMessageArgs(plan.parent, text));
  };
  if (job.mode === 'fork') {
    tell(forkMessage(old, started));
    return { ok: true, detail: `fork started in ${started.address}${parentNote}` };
  }

  const failed = closeSteps(old.address).filter((a) => !d.run('hc', a).ok && a[0] !== 'rm'); // --rm may have removed it already
  tell(restartMessage(old, started));
  if (failed.length) return { ok: false, rule: 'relay-close-old', reason: `new session in ${started.address}, but closing ${old.address} failed at hc ${failed[0]?.[0] ?? '?'}` };
  return { ok: true, detail: `restarted in ${started.address}${parentNote}` };
}

const label = (t: Terminal) => (t.name ? `${t.name} (${t.address})` : t.address);

/** The one line a parent lead gets, so it can update its ledger. */
export function restartMessage(old: Terminal, started: Terminal): string {
  return `af-handoff relay: worker ${label(old)} restarted from its handoff as ${label(started)}; address it by the new name.`;
}

export function forkMessage(old: Terminal, started: Terminal): string {
  return `af-handoff relay: worker ${label(old)} forked a second session ${label(started)} from a handoff; the first keeps running.`;
}

export function parentMessageArgs(parent: string, text: string): string[] {
  return ['send', parent, text, '--json'];
}

/** Runs the relay; never throws. */
export async function relay(job: Job, d: RelayDeps): Promise<RelayResult> {
  try {
    if (job.place === 'herdr') return await herdr(job, d);
    if (job.place === 'tmux' || job.place === 'kitty') {
      if (job.mode === 'fork') {
        const s = forkStep(job.place, d.env, job.cwd, sessionCommand(job.file, d.cmdline(job.owner), 'fork'));
        return d.run(s.cmd, s.args).ok ? { ok: true, detail: `fork started in a new ${job.place} ${job.place === 'tmux' ? 'window' : 'tab'}` } : { ok: false, rule: 'relay-fork', reason: `${s.cmd} could not open the fork` };
      }
      for (const s of paneSteps(job.place, d.env, CONTINUE_PROMPT.restart)) {
        await d.sleep(s.pauseMs);
        if (!d.run(s.cmd, s.args).ok) return { ok: false, rule: 'relay-pane', reason: `${s.cmd} could not type into the pane` };
      }
      return { ok: true, detail: `/clear typed into the ${job.place} pane` };
    }
    return { ok: false, rule: 'relay-unsupported', reason: manualLine(job.mode, job.cwd, job.file) };
  } catch (e) {
    return { ok: false, rule: 'relay-internal-error', reason: `internal error (${e instanceof Error ? e.name : 'unknown'})` };
  }
}

// ---------- detached start ----------

/** Environment of the detached relay: without the session's herdr identity and Claude markers, so nothing inherits them. */
export function relayEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const k of ['HC_TERMINAL_ID', 'HC_SCOPE', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_PROJECT_DIR']) delete out[k];
  return out;
}

export const RELAY_SCRIPT = fileURLToPath(new URL('../scripts/relay.ts', import.meta.url));

/** Starts the relay as a detached process that outlives the hook; returns false when it could not start. Never throws. */
export function startRelay(job: Job, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const child = spawn(process.execPath, [RELAY_SCRIPT, JSON.stringify(job)], { detached: true, stdio: 'ignore', env: relayEnv(env), windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
    return typeof child.pid === 'number';
  } catch {
    return false;
  }
}
