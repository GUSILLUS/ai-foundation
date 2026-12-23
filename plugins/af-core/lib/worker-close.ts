import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { projectData, unregisteredDir } from './shared/project-registry.ts';
import { mainCheckout, type Run } from './worker.ts';
import { formatMove, moveInto, type Move } from './worktree-data.ts';

/**
 * Cleanup of a worker's piece (docs/stage-3-plan.md §9): `close` ends the herdr terminals working in the branch's
 * worktree; `remove` also removes the worktree and the branch once the branch is merged, and then moves the
 * worktree's transcripts (and old data folder) into the main checkout's. Every refusal names its
 * reason; the lead tells the user instead of forcing.
 *
 * A Claude transcript records a message sent with `hc send` like one a person typed, so the sender is read from the
 * text, as the reference harness's `wt-done` does: an agent message starts with `<hc `, `<task-notification`,
 * `This session is being continued`, or with `<pasted_content` holding `<hc from=` in its first 200 characters. Only
 * an agent message whose first hc message starts with "Review passed" anchors (the worker template's own first
 * message mentions the words); a prompt that is not an agent message after the anchor means a person typed into it.
 * A prompt sent while Claude was busy may reach the transcript only as a queued command; it counts the same way.
 *
 * The af-handoff relay may restart the worker after "Review passed": a new session in the same folder that opens with
 * its fixed restart prompt (after `/clear` in tmux and kitty). Such a session with no other prompt typed by a person
 * does not block the close; any other newer session does.
 *
 * A terminal that is only an idle shell with no jobs (what herdr leaves after recovering a kept terminal) holds no
 * Claude to protect, so the transcripts of its folder are not consulted for it.
 */

export const REVIEW_PASSED = 'Review passed';

const json = (r: ReturnType<Run>): unknown => {
  if (!r.ok) return undefined;
  try {
    return JSON.parse(r.stdout);
  } catch {
    return undefined;
  }
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** The linked worktree that has `branch` checked out, from `git worktree list --porcelain`. */
export function worktreeOf(porcelain: string, branch: string): string | undefined {
  for (const block of porcelain.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const wt = lines.find((l) => l.startsWith('worktree '));
    if (wt && lines.includes(`branch refs/heads/${branch}`)) return wt.slice('worktree '.length).trim();
  }
  return undefined;
}

const inside = (dir: string, p: string) => {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** Claude's transcript folder for a working folder: every character other than a letter or digit becomes `-`. */
export const transcriptDir = (claudeDir: string, cwd: string) => path.join(claudeDir, 'projects', path.resolve(cwd).replace(/[^A-Za-z0-9]/g, '-'));

export const defaultClaudeDir = (env: NodeJS.ProcessEnv = process.env) => env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude');

interface Entry {
  type?: unknown;
  isMeta?: unknown;
  isSidechain?: unknown;
  toolUseResult?: unknown;
  timestamp?: unknown;
  message?: { content?: unknown };
  attachment?: unknown;
}

const AGENT_PREFIXES = ['<hc ', '<task-notification', 'This session is being continued'];
const HC_OPEN = /^<hc from="[^"]*">/;
const PASTED_HC_OPEN = /^<pasted_content[^>]*>\s*<hc from="[^"]*">/;

/** Whether a user prompt was sent by an agent (`hc send`, a task notification, a compaction summary), not typed. */
export function fromAgent(text: string): boolean {
  const t = text.trimStart();
  return AGENT_PREFIXES.some((p) => t.startsWith(p)) || (t.startsWith('<pasted_content') && t.slice(0, 200).includes('<hc from='));
}

/**
 * The inner text of the first hc message of an agent prompt — after a leading `<hc from="…">`, or after
 * `<pasted_content …>` and the `<hc from="…">` right behind it — up to its `</hc>`; else undefined.
 */
export function hcInner(text: string): string | undefined {
  const t = text.trimStart();
  const m = HC_OPEN.exec(t) ?? PASTED_HC_OPEN.exec(t);
  if (!m) return undefined;
  const rest = t.slice(m[0].length);
  const end = rest.indexOf('</hc>');
  return end < 0 ? rest : rest.slice(0, end);
}

/** Whether a prompt is the lead's "Review passed": an agent message whose first hc message starts with the words. */
export const isReviewPassed = (text: string) => fromAgent(text) && (hcInner(text)?.trimStart().startsWith(REVIEW_PASSED) ?? false);

/** Text of message content: a string, or the text blocks of a block array (none holding a tool result); else undefined. */
function contentText(c: unknown): string | undefined {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c) || c.some((b) => obj(b).type === 'tool_result')) return undefined;
  const text = c.map((b) => obj(b).text).filter((t): t is string => typeof t === 'string');
  return text.length ? text.join('\n') : undefined;
}

/** Text of a user prompt (not a tool result, not meta, not a subagent's), else undefined. */
function promptText(e: Entry): string | undefined {
  if (e.type !== 'user' || e.isMeta === true || e.isSidechain === true || e.toolUseResult !== undefined) return undefined;
  return contentText(e.message?.content);
}

/**
 * Text of a prompt that arrived while Claude was busy: Claude records it as a `queued_command` attachment and, when it
 * is taken in mid-turn, never as a user entry. `queue-operation` entries only track the queue and are not read; a
 * queued command marked `isMeta` inside the attachment is a subagent's hand-back and is skipped.
 */
function queuedText(e: Entry): string | undefined {
  if (e.type !== 'attachment' || e.isMeta === true || e.isSidechain === true) return undefined;
  const a = obj(e.attachment);
  // isMeta inside the attachment: a hand-back from a subagent (`<agent-message …>`), not a prompt.
  return a.type === 'queued_command' && a.isMeta !== true ? contentText(a.prompt) : undefined;
}

/**
 * The relay's restart prompt — a copy of `CONTINUE_PROMPT.restart` in plugins/af-handoff/lib/relay.ts (core depends on
 * nothing, so it cannot import it); a test reads relay.ts to keep the two in step. The fork prompt is not accepted: a
 * fork is another worker.
 */
export const RELAY_RESTART_PROMPT = 'Continue the work from the handoff loaded at session start: begin with its next step.';
/** The `/clear` without arguments the relay types before its restart prompt in tmux and kitty. */
const CLEAR_COMMAND = /^<command-name>\/clear<\/command-name>\s*<command-message>clear<\/command-message>\s*<command-args><\/command-args>\s*$/;

/**
 * Prompts typed by a person among `list`: neither an agent message nor one that `skip` accepts. A queued prompt that
 * later also shows up as a user entry is one prompt, not two.
 */
function typedPrompts(list: Entry[], skip: (text: string) => boolean = () => false): number {
  const queued: string[] = [];
  let typed = 0;
  for (const e of list) {
    const q = queuedText(e);
    if (q !== undefined) {
      if (!fromAgent(q) && !skip(q)) {
        typed++;
        queued.push(q);
      }
      continue;
    }
    const t = promptText(e);
    if (t === undefined || fromAgent(t) || skip(t)) continue;
    const i = queued.indexOf(t);
    if (i >= 0) queued.splice(i, 1);
    else typed++;
  }
  return typed;
}

function entries(file: string): Entry[] {
  const out: Entry[] = [];
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Entry);
    } catch {
      // a torn last line while Claude writes: skip it
    }
  }
  return out;
}

export type TranscriptVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Whether the Claude that worked in `cwd` may be closed: its last "Review passed" from an agent is followed by no
 * prompt a person typed, and no newer session started there after it other than a relay restart with no prompt typed
 * by a person. Only counts, timestamps and the relay's fixed prompts are compared; no text is printed or kept.
 */
export function transcriptVerdict(dir: string): TranscriptVerdict {
  let files: { file: string; first: number; list: Entry[] }[];
  try {
    files = existsSync(dir)
      ? readdirSync(dir)
          .filter((f) => f.endsWith('.jsonl'))
          .map((f) => path.join(dir, f))
          .filter((f) => statSync(f).isFile())
          .map((file) => {
            const list = entries(file);
            const t = list.map((e) => Date.parse(String(e.timestamp))).find((n) => Number.isFinite(n));
            return { file, first: t ?? 0, list };
          })
      : [];
  } catch {
    return { ok: false, reason: `its Claude transcripts could not be read (${dir})` };
  }
  let anchor: { file: string; index: number; at: number } | undefined;
  for (const f of files)
    f.list.forEach((e, index) => {
      const t = promptText(e) ?? queuedText(e);
      const parsed = Date.parse(String(e.timestamp));
      const at = Number.isFinite(parsed) ? parsed : 0;
      if (t !== undefined && isReviewPassed(t) && (!anchor || at >= anchor.at)) anchor = { file: f.file, index, at };
    });
  if (!anchor) return { ok: false, reason: `no "${REVIEW_PASSED}" message reached it; close it by hand (\`hc kill\`) if it is abandoned` };
  const a = anchor;
  const own = files.find((f) => f.file === a.file)!;
  const later = typedPrompts(own.list.slice(a.index + 1));
  if (later > 0) return { ok: false, reason: `${later} message(s) went into it after "${REVIEW_PASSED}" (typed by a person)` };
  const restarted = `Claude was started again in it after "${REVIEW_PASSED}"`;
  const relay = (t: string) => t.trim() === RELAY_RESTART_PROMPT || CLEAR_COMMAND.test(t);
  for (const f of files.filter((f) => f.file !== a.file && f.first > a.at)) {
    if (!f.list.some((e) => (promptText(e) ?? queuedText(e))?.trim() === RELAY_RESTART_PROMPT)) return { ok: false, reason: restarted };
    const typed = typedPrompts(f.list, relay);
    if (typed > 0) return { ok: false, reason: `${restarted} and ${typed} message(s) went into the new session (typed by a person)` };
  }
  return { ok: true };
}

export interface CloseOptions {
  branch: string;
  /** Any folder of the repository; the main checkout is found from it. */
  cwd: string;
  claudeDir: string;
  env?: NodeJS.ProcessEnv;
}

export interface Closed {
  address: string;
  name?: string;
}

export type CloseResult = { ok: true; worktree: string | undefined; closed: Closed[]; left: Closed[]; moves?: Move[] } | { ok: false; reason: string; moves?: Move[] };

interface Found {
  address: string;
  name?: string;
  cwd: string;
  live: boolean;
  managed: boolean;
  state?: string;
  idle: boolean;
}

const SHELLS = new Set(['bash', 'zsh', 'fish', 'sh', 'dash', 'nu']);
const SHELL_FLAGS = /^(-[il]+|--login|--interactive)$/;

/**
 * Whether a terminal holds only a shell at its prompt: in `hc get` the foreground program is the terminal's own process
 * and a known shell, and that process has no children. A script or `-c` command runs in the shell's process group, so
 * herdr reports the shell itself with the same pid; only login and interactive flags are accepted as arguments. A
 * background or stopped job (a Claude suspended with ctrl+z) is not in `foreground` at all, hence the look at the
 * children. Anything missing, malformed or not verifiable on this machine is not idle.
 */
function idleShell(g: Record<string, unknown>, run: Run): boolean {
  if (typeof g.address !== 'string' || g.address.includes('/')) return false; // `machine/t7`: its pid is not ours
  const { pid, argv } = obj(g.foreground);
  if (typeof pid !== 'number' || pid !== g.pid || !Array.isArray(argv)) return false;
  const [cmd, ...args] = argv as unknown[];
  if (typeof cmd !== 'string' || !SHELLS.has(programName(cmd))) return false;
  return args.every((a) => typeof a === 'string' && SHELL_FLAGS.test(a)) && childless(pid, programName(cmd), run);
}

const programName = (cmd: string) => path.basename(cmd).replace(/^-/, '');

/**
 * Whether `pid` is a live process `name` on this machine without children. The whole table is listed because
 * `ps --ppid` exits 1 both for "no children" and for an error. No `ps`, a failure or an unreadable line: false.
 */
function childless(pid: number, name: string, run: Run): boolean {
  const ps = run('ps', ['-A', '-o', 'pid=,ppid=,comm=']);
  if (!ps.ok) return false;
  let found = false;
  for (const line of ps.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m || Number(m[2]) === pid) return false;
    if (Number(m[1]) === pid) found = programName(m[3]!) === name;
  }
  return found;
}

function terminalsIn(worktree: string, run: Run): Found[] | undefined {
  const list = obj(json(run('hc', ['ls', '--all', '--json']))).terminals;
  if (!Array.isArray(list)) return undefined;
  const out: Found[] = [];
  for (const t of list.map(obj)) {
    if (typeof t.address !== 'string' || typeof t.cwd !== 'string' || !inside(worktree, t.cwd)) continue;
    const g = obj(json(run('hc', ['get', t.address, '--json'])));
    if (obj(g.error).kind === 'not_found') continue; // finished and removed since `hc ls`
    if (g.error !== undefined || typeof g.address !== 'string') return undefined;
    const status = g.status;
    const state = typeof status === 'string' ? status : typeof obj(status).state === 'string' ? (obj(status).state as string) : undefined;
    out.push({
      address: t.address,
      name: typeof g.name === 'string' ? g.name : undefined,
      cwd: t.cwd,
      live: g.state === 'live',
      // Started by a session (a parent), from a template or with --rm: ours to close. Opened by hand: never.
      managed: (typeof g.parent === 'string' && g.parent !== '') || (typeof g.template === 'string' && g.template !== '') || g.rm === true,
      state,
      idle: idleShell(g, run),
    });
  }
  return out;
}

function repo(cwd: string, run: Run): { root: string; porcelain: string } | undefined {
  const list = run('git', ['-C', cwd, 'worktree', 'list', '--porcelain']);
  if (!list.ok) return undefined;
  const root = mainCheckout(list.stdout);
  return root ? { root, porcelain: list.stdout } : undefined;
}

function closeIn(worktree: string, claudeDir: string, run: Run): CloseResult {
  const found = terminalsIn(worktree, run);
  if (!found) return { ok: false, reason: 'herdr did not answer (`hc ls` / `hc get`); nothing was closed' };
  const left = found.filter((t) => !t.managed && t.live).map(({ address, name }) => ({ address, name }));
  const ours = found.filter((t) => t.managed);
  for (const t of ours.filter((t) => t.live)) {
    if (t.state === 'working' || t.state === 'blocked') return { ok: false, reason: `terminal ${t.name ?? t.address} is ${t.state}; wait for its report first` };
  }
  for (const cwd of new Set(ours.filter((t) => t.live && !t.idle).map((t) => t.cwd))) {
    const v = transcriptVerdict(transcriptDir(claudeDir, cwd));
    if (!v.ok) return { ok: false, reason: `${v.reason} — ${cwd}` };
  }
  const closed: Closed[] = [];
  for (const t of ours) {
    if (t.live) {
      run('hc', ['keep', t.address, '--off', '--json']);
      run('hc', ['kill', t.address, '--json'], { timeoutMs: 20_000 });
    }
    run('hc', ['rm', t.address, '--json']); // a --rm terminal is already gone after kill
    if (obj(json(run('hc', ['get', t.address, '--json']))).state === 'live') return { ok: false, reason: `terminal ${t.name ?? t.address} did not end after \`hc kill\`` };
    closed.push({ address: t.address, name: t.name });
  }
  return { ok: true, worktree, closed, left };
}

export function closeWorker(o: CloseOptions, run: Run): CloseResult {
  const r = repo(o.cwd, run);
  if (!r) return { ok: false, reason: `not inside a git repository: ${o.cwd}` };
  const worktree = worktreeOf(r.porcelain, o.branch);
  if (!worktree) return { ok: false, reason: `branch ${o.branch} has no linked worktree` };
  if (path.resolve(worktree) === path.resolve(r.root)) return { ok: false, reason: `branch ${o.branch} is checked out in the main checkout, not a worker worktree` };
  return closeIn(worktree, o.claudeDir, run);
}

export function removeWorker(o: CloseOptions, run: Run): CloseResult {
  const r = repo(o.cwd, run);
  if (!r) return { ok: false, reason: `not inside a git repository: ${o.cwd}` };
  if (!run('git', ['-C', r.root, 'rev-parse', '--verify', '--quiet', `refs/heads/${o.branch}`]).ok) return { ok: false, reason: `branch ${o.branch} does not exist` };
  const worktree = worktreeOf(r.porcelain, o.branch);
  if (worktree && path.resolve(worktree) === path.resolve(r.root)) return { ok: false, reason: `branch ${o.branch} is checked out in the main checkout` };
  if (!run('git', ['-C', r.root, 'merge-base', '--is-ancestor', `refs/heads/${o.branch}`, 'HEAD']).ok)
    return { ok: false, reason: `branch ${o.branch} is not merged into the main checkout's HEAD` };
  if (worktree && existsSync(worktree)) {
    const st = run('git', ['-C', worktree, 'status', '--porcelain']);
    if (!st.ok) return { ok: false, reason: `git status failed in ${worktree}` };
    if (st.stdout.trim()) return { ok: false, reason: `the worktree has uncommitted changes: ${worktree}` };
  }
  let closed: Closed[] = [];
  let moves: Move[] = [];
  if (worktree) {
    const c = closeIn(worktree, o.claudeDir, run);
    if (!c.ok) return c;
    if (c.left.length)
      return { ok: false, reason: `terminals opened by hand still run in the worktree (${c.left.map((t) => t.name ?? t.address).join(', ')}); close them, then run remove again` };
    closed = c.closed;
    if (!run('git', ['-C', r.root, 'worktree', 'remove', worktree], { timeoutMs: 60_000 }).ok) return { ok: false, reason: `git worktree remove ${worktree} failed` };
    moves = moveLeftovers(r.root, worktree, o);
  }
  if (!run('git', ['-C', r.root, 'branch', '-d', o.branch]).ok) return { ok: false, reason: `git branch -d ${o.branch} failed`, moves };
  return { ok: true, worktree, closed, left: [], moves };
}

/** The removed worktree's transcript folder and old data folder, moved into the main checkout's. */
function moveLeftovers(root: string, worktree: string, o: CloseOptions): Move[] {
  const env = o.env ?? process.env;
  const moves = [moveInto(transcriptDir(o.claudeDir, worktree), transcriptDir(o.claudeDir, root))];
  const data = unregisteredDir(worktree, env);
  moves.push(moveInto(data, projectData(root, env).dir));
  return moves.filter((m): m is Move => m !== undefined);
}

export function formatCleanup(command: 'close' | 'remove', branch: string, r: CloseResult): string {
  const moved = (r.moves ?? []).flatMap(formatMove);
  if (!r.ok) return [`Worker not ${command === 'close' ? 'closed' : 'removed'}: ${r.reason}`, ...moved].join('\n') + '\n';
  const name = (t: Closed) => (t.name ? `${t.name} (${t.address})` : t.address);
  const L = [
    command === 'close' ? `Closed ${branch}: ${r.closed.length} terminal(s); worktree and branch kept` : `Removed ${branch}: worktree and branch deleted`,
    ...(r.worktree ? [`- worktree: ${r.worktree}`] : []),
    ...r.closed.map((t) => `- closed: ${name(t)}`),
    ...r.left.map((t) => `- left (opened by hand): ${name(t)}`),
    ...moved,
  ];
  return L.join('\n') + '\n';
}
