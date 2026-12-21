/**
 * Handoff relay (docs/stage-3-plan.md §11, part 2): once a handoff is written, a detached process continues the
 * work in a fresh session — a restart (the old session closes) or a fork (the old session keeps running).
 *
 * | Where    | Restart                                                                                     | Fork                         |
 * | -------- | ------------------------------------------------------------------------------------------- | ---------------------------- |
 * | herdr    | `hc get` the old terminal → `hc run --bg --keep --rm --json` with its cwd, labels, parent,   | the same `hc run`, the old   |
 * |          | (the cwd only in the session's own checkout, else the hook's cwd, else no start: relayCwd)  |                              |
 * |          | running `env AF_HANDOFF_FILE=<file> claude <kept flags> "<prompt>"` → wait until its Claude  | terminal stays               |
 * |          | is up (answering its add-dir prompt for kept `--add-dir` directories only) → `hc keep --off`,|                              |
 * |          | `hc kill`, `hc rm` the old one (a step that fails because the terminal is gone is no failure)|                              |
 * | tmux     | type `/clear`, then the continue prompt, into the same pane                                 | a new window with the command|
 * | kitty    | the same through `kitty @ send-text`                                                        | a new tab with the command   |
 * | other    | one line: start a fresh session in the same folder                                         | the same line                |
 *
 * Every `hc`, `git`, `tmux` and `kitty` call goes through `Run` (in production `runTool`, which strips the session's
 * herdr identity), so tests drive the whole sequence with a fake. Nothing here reads transcript content.
 */
import { spawn } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir, findRepoRoot } from './shared/project-registry.ts';
import { handoffPlace } from './snapshot.ts';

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

/** Whether a path is an existing directory; relative paths resolve against the process's working folder. */
export function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The §11 allow-list taken from a Claude command line (argv without the program). Everything else — unknown flags,
 * their values, positional prompts, `--dangerously-skip-permissions`, `--permission-mode bypassPermissions` — is dropped.
 * `--add-dir` keeps only values that are existing directories (`isDir`): Claude's variadic parsing reads a prompt
 * after `--add-dir` as one more directory (`--add-dir /d "Say hi"`), and that prompt must not travel as a directory.
 */
export function keptFlags(args: string[], isDir: (p: string) => boolean = isDirectory): string[] {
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
      const kept = flag === '--add-dir' ? values.filter((v) => isDir(v)) : values;
      if (kept.length) out.push(flag, ...kept);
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
export function sessionCommand(file: string, argv: string[] | undefined, mode: Mode, isDir?: (p: string) => boolean, launcher?: string): string[] {
  const found = claudeProgram(argv ?? []);
  // A bare `claude` is looked up on the PATH of the herdr server or tmux, which lacks the shell profile's launcher folder.
  const program = launcher && found.program.length === 1 && found.program[0] === 'claude' ? [launcher] : found.program;
  return ['env', `AF_HANDOFF_FILE=${file}`, ...program, CONTINUE_PROMPT[mode], ...keptFlags(found.args, isDir)];
}

/**
 * The af-core account launcher (ADR 0009), `<data>/launcher/claude`, when it is installed and executable. A Claude
 * started through it shows `claude` as its program, so a restart has to name the launcher to pick the account again.
 */
export function claudeLauncher(env: NodeJS.ProcessEnv): string | undefined {
  const file = path.join(dataDir(env), 'launcher', 'claude');
  try {
    if (!statSync(file).isFile()) return undefined;
    accessSync(file, constants.X_OK);
    return file;
  } catch {
    return undefined;
  }
}

/** The `--add-dir` values of kept flags (as `keptFlags` writes them: a flag, then its values up to the next flag). */
export function addDirValues(flags: string[]): string[] {
  const out: string[] = [];
  let inside = false;
  for (const a of flags) {
    if (a.startsWith('--')) inside = a === '--add-dir';
    else if (inside) out.push(a);
  }
  return out;
}

export const ADD_DIR_HEADER = 'Adding a new directory:';
export const ADD_DIR_YES = 'Yes, add it';

/**
 * Claude's per-session `--add-dir` trust prompt on this screen: the directory it names and, when that directory is one
 * of `allowed` (relative ones resolve against `cwd`), the keys that answer "Yes, add it". The cursor (`❯`) starts on
 * "No, exit"; the keys move it to the "Yes" option by position, then press enter. Undefined when the screen does not
 * show the prompt; no keys when the directory is not allowed or the options are not recognised (no cursor yet).
 * Claude asks once per directory, so the relay answers one screen at a time.
 */
export function addDirPrompt(screen: string, allowed: string[], cwd: string): { dir: string; allowed: boolean; keys?: string[] } | undefined {
  const lines = screen.split(/\r?\n/);
  const head = lines.findIndex((l) => l.trim() === ADD_DIR_HEADER);
  if (head < 0) return undefined;
  // The directory: the first block of non-empty lines after the header (a long path may wrap over several lines).
  let i = head + 1;
  while (i < lines.length && lines[i]?.trim() === '') i++;
  const parts: string[] = [];
  for (; i < lines.length && lines[i]?.trim() !== ''; i++) parts.push(lines[i]?.trim() ?? '');
  const dir = parts.join('');
  if (!dir) return undefined;
  if (!allowed.some((a) => path.resolve(cwd, a) === path.resolve(cwd, dir))) return { dir, allowed: false };
  const yes = lines.findIndex((l, n) => n > head && l.includes(ADD_DIR_YES));
  if (yes < 0) return { dir, allowed: true };
  const from = Math.max(head + 1, yes - 3);
  const cur = lines.slice(from, yes + 4).findIndex((l) => /^\s*❯/.test(l));
  if (cur < 0) return { dir, allowed: true };
  const offset = from + cur - yes;
  const move = offset < 0 ? Array<string>(-offset).fill('down') : Array<string>(offset).fill('up');
  return { dir, allowed: true, keys: [...move, 'enter'] };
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
 * - `none` — the old one had no parent and is no worker (a lead or a plain session): neither has the new one;
 * - `same` — the old parent is still live;
 * - `lead` — the old parent is gone, or the old one is a parentless worker (orphaned by an earlier relay), and a live lead
 *   of the same repository exists: the new one becomes its worker;
 * - `orphan` — no parent left and no lead: a parentless worker (`harness.role=worker`), so it never acts as a lead.
 */
export type ParentPlan = { kind: 'none' } | { kind: 'same'; parent: string } | { kind: 'lead'; parent: string } | { kind: 'orphan' };

/** A parentless worker: an earlier relay found no lead for it. It looks for one again on every restart. */
export const orphanedWorker = (t: Terminal): boolean => !t.parent && t.labels[ROLE_LABEL] === 'worker';

export function decideParent(old: Terminal, parentLive: boolean, lead: string | undefined): ParentPlan {
  if (!old.parent && !orphanedWorker(old)) return { kind: 'none' };
  if (old.parent && parentLive) return { kind: 'same', parent: old.parent };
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

/**
 * Runs the close steps; returns the first step that failed while the terminal still exists, undefined once it is gone.
 * A terminal started with `--rm` (every relayed one) is removed the moment its program ends, so `hc kill` itself exits
 * non-zero (`not_found`, "tN was removed") although it did its job, and `hc rm` finds nothing: after a failed step
 * `hc ls --all` decides — a terminal missing from a list herdr did return is closed, and the remaining steps are skipped.
 * Only that proof counts: a failed or unreadable `hc ls` (a herdr hiccup) keeps the step failed, so it is logged.
 * `hc ls`, not `hc get`: `Run` drops the output of a non-zero exit, so `hc get`'s `not_found` error cannot be read.
 */
export function closeOld(address: string, run: Run): string | undefined {
  let failed: string | undefined;
  for (const a of closeSteps(address)) {
    if (run('hc', a).ok) continue;
    if (listedGone(address, run)) return undefined;
    failed ??= a[0];
  }
  return failed;
}

/** True only when `hc ls --all` answered with a terminals list that has no entry for the address. */
function listedGone(address: string, run: Run): boolean {
  const terminals = obj(parse(run('hc', ['ls', '--all', '--json']))).terminals;
  return Array.isArray(terminals) && !terminals.some((t) => obj(t).address === address);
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
  /** Whether a kept `--add-dir` value is an existing directory; default: the file system, relative to the old cwd. */
  isDir?: (p: string) => boolean;
  /** The handoff folder of the project a folder belongs to; default: the af-handoff place (registry, else the repository). */
  handoffs?: (cwd: string) => string;
}

/**
 * `tool` names the failing step (`hc kill`) when the rule alone does not. `warn` on a success: a rule worth a `degraded`
 * event although the new session started (the old terminal's folder was not usable).
 */
export type RelayResult = { ok: true; detail: string; warn?: string } | { ok: false; rule: string; reason: string; tool?: string };

/** Both folders are in one checkout (or both outside git); a linked worktree and its main checkout are two. */
const sameCheckout = (a: string, b: string) => findRepoRoot(a) === findRepoRoot(b);

/**
 * The folder the new herdr terminal starts in: the old terminal's folder when it is in the same checkout as the hook's
 * `cwd`, else the hook's `cwd`. Either must belong to a project that keeps its handoffs where the handoff is — the folder
 * the new session's SessionStart accepts `AF_HANDOFF_FILE` from. That test alone is not enough: a linked worktree shares
 * the handoff folder with the main checkout, and a session working in one must not continue in the other.
 * `hc get`'s top-level `cwd` is the folder the terminal was *started* in, not where its program runs now (checked on a
 * scratch terminal 2026-12-20: `--cwd a` then `cd b` still reports `a`; only `foreground.cwd` follows): a shell opened in
 * one project where the user then ran `cd <other project> && claude` reports the first project. Undefined when neither
 * will do: the relay must not start the session in another project.
 */
export function relayCwd(job: Job, old: Terminal, handoffs: (cwd: string) => string): string | undefined {
  const want = path.resolve(path.dirname(job.file));
  const candidates = old.cwd && sameCheckout(old.cwd, job.cwd) ? [old.cwd, job.cwd] : [job.cwd];
  return candidates.find((c) => path.resolve(handoffs(c)) === want);
}

/** The rule of a herdr relay that found no folder of the handoff's project to start the new session in. */
export const CWD_MISMATCH = 'relay-cwd-mismatch';
/** The rule of a herdr relay that started in the hook's folder because the old terminal's folder is another project's or another checkout. */
export const CWD_FALLBACK = 'relay-cwd-fallback';

/** The desktop notification body after a failed relay: a cwd refusal names the folder to start in. Never transcript content. */
export function failureBody(r: { rule: string }, job: Job): string {
  if (r.rule === CWD_MISMATCH) return `The handoff is saved, but the relay found no folder of its project to start in. To continue, ${manualLine(job.mode, job.cwd, job.file)}`;
  return 'The handoff is saved, but the fresh session did not start. Run /clear to continue.';
}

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
  const base = relayCwd(job, old, d.handoffs ?? ((c) => path.join(handoffPlace(c, d.env).dir, 'handoffs')));
  if (!base) {
    return { ok: false, rule: CWD_MISMATCH, reason: `no folder of the handoff's project to start in: the terminal's folder is ${old.cwd ?? '(none)'}, the session's ${job.cwd}, the handoff in ${path.dirname(job.file)}; ${old.address} kept. To continue, ${manualLine(job.mode, job.cwd, job.file)}` };
  }
  const moved = old.cwd !== undefined && old.cwd !== base;
  const warn = moved ? { warn: CWD_FALLBACK } : {};
  const why = moved && sameCheckout(old.cwd ?? '', job.cwd) ? 'belongs to another project' : "is outside the session's checkout";
  const cwdNote = moved ? `; started in ${base}: the terminal's folder ${old.cwd} ${why}` : '';
  const plan = decideParent(old, parentLive, (old.parent && !parentLive) || orphanedWorker(old) ? findLead({ ...old, cwd: base }, d.run) : undefined);
  const command = sessionCommand(job.file, d.cmdline(job.owner), job.mode, d.isDir ?? ((p) => isDirectory(path.resolve(base, p))), claudeLauncher(d.env));
  // The old session already accepted these directories: only they may be answered "yes" on the new one.
  const dirs = addDirValues(command);
  const started = parseTerminal(parse(d.run('hc', herdrRunArgs({ old: { ...old, cwd: base }, mode: job.mode, parent: plan, command, focus: job.focus }), { timeoutMs: 30_000 })));
  if (!started) return { ok: false, rule: 'relay-hc-run', reason: 'hc run did not start the new terminal' };

  // The new terminal is live at once; wait until its Claude reports itself.
  // Claude asks once per --add-dir directory before it comes up; a prompt naming a kept directory is answered once.
  const deadline = d.now() + LIVE_WAIT_MS;
  let up = false;
  const answered: string[] = [];
  let refused: string | undefined;
  while (d.now() < deadline) {
    const t = parseTerminal(parse(d.run('hc', ['get', started.address, '--json'])));
    if (t && t.state !== 'live') return { ok: false, rule: 'relay-new-ended', reason: `new terminal ${started.address} ended before its Claude came up; ${old.address} kept` };
    if (t?.app === 'claude-code') {
      up = true;
      break;
    }
    if (dirs.length) {
      const screen = d.run('hc', ['read', started.address], { timeoutMs: 10_000 });
      const prompt = screen.ok ? addDirPrompt(screen.stdout, dirs, base) : undefined;
      if (prompt && !prompt.allowed) refused = prompt.dir;
      if (prompt?.keys && !answered.includes(prompt.dir) && d.run('hc', ['keys', started.address, ...prompt.keys], { timeoutMs: 10_000 }).ok) answered.push(prompt.dir);
    }
    await d.sleep(1000);
  }
  const note = `${cwdNote}${answered.length ? `; answered the add-dir prompt for ${answered.join(', ')}` : ''}${refused ? `; left the add-dir prompt for ${refused} unanswered: not a kept --add-dir` : ''}`;
  if (!up) return { ok: false, rule: 'relay-not-live', reason: `new terminal ${started.address} did not bring Claude up in ${LIVE_WAIT_MS / 1000}s; ${old.address} kept${note}` };
  const parentNote = plan.kind === 'lead' ? `, now a worker of lead ${plan.parent}` : plan.kind === 'orphan' ? ', a parentless worker' : '';
  const tell = (text: string) => {
    if (plan.kind === 'same' || plan.kind === 'lead') d.run('hc', parentMessageArgs(plan.parent, text));
  };
  if (job.mode === 'fork') {
    tell(forkMessage(old, started, answered));
    return { ok: true, detail: `fork started in ${started.address}${parentNote}${note}`, ...warn };
  }

  const failed = closeOld(old.address, d.run);
  tell(restartMessage(old, started, answered));
  if (failed) return { ok: false, rule: 'relay-close-old', tool: `hc ${failed}`, reason: `new session in ${started.address}, but closing ${old.address} failed at hc ${failed}` };
  return { ok: true, detail: `restarted in ${started.address}${parentNote}${note}`, ...warn };
}

const label = (t: Terminal) => (t.name ? `${t.name} (${t.address})` : t.address);

/** The one line a parent lead gets, so it can update its ledger. */
/** The add-dir prompts the relay answered, for the parent's line: the only trace of them after a success. */
const answeredNote = (answered: string[]) => (answered.length ? ` The relay answered its add-dir prompt for ${answered.join(', ')}.` : '');

export function restartMessage(old: Terminal, started: Terminal, answered: string[] = []): string {
  return `af-handoff relay: worker ${label(old)} restarted from its handoff as ${label(started)}; address it by the new name.${answeredNote(answered)}`;
}

export function forkMessage(old: Terminal, started: Terminal, answered: string[] = []): string {
  return `af-handoff relay: worker ${label(old)} forked a second session ${label(started)} from a handoff; the first keeps running.${answeredNote(answered)}`;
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
        const s = forkStep(job.place, d.env, job.cwd, sessionCommand(job.file, d.cmdline(job.owner), 'fork', undefined, claudeLauncher(d.env)));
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
