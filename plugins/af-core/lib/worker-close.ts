import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { mainCheckout, type Run } from './worker.ts';

/**
 * Cleanup of a worker's piece (docs/stage-3-plan.md §9): `close` ends the herdr terminals working in the branch's
 * worktree; `remove` also removes the worktree and the branch once the branch is merged. Every refusal names its
 * reason; the lead tells the user instead of forcing.
 *
 * A Claude transcript cannot tell a message sent with `hc send` from one a person typed (both are recorded as typed
 * by a human), so any user entry after the last "Review passed" refuses `close`. Only a message that starts with
 * "Review passed" counts: the worker template's own text mentions the words in its first message. `hc send` text
 * arrives wrapped as `<hc from="…">…</hc>`; such a prompt counts by its inner text.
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
}

const HC_WRAPPER = /^\s*<hc from="[^"]*">([\s\S]*)<\/hc>\s*$/;

/** The inner text of a prompt `hc send` delivered (`<hc from="…">…</hc>`, the wrapper leading and trailing), else the text. */
export function unwrapHc(text: string): string {
  const m = HC_WRAPPER.exec(text);
  return m ? m[1]! : text;
}

/** Text of a user prompt (not a tool result, not meta, not a subagent's), else undefined. */
function promptText(e: Entry): string | undefined {
  if (e.type !== 'user' || e.isMeta === true || e.isSidechain === true || e.toolUseResult !== undefined) return undefined;
  const c = e.message?.content;
  if (typeof c === 'string') return unwrapHc(c);
  if (!Array.isArray(c) || c.some((b) => obj(b).type === 'tool_result')) return undefined;
  const text = c.map((b) => obj(b).text).filter((t): t is string => typeof t === 'string');
  return text.length ? unwrapHc(text.join('\n')) : undefined;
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
 * Whether the Claude that worked in `cwd` may be closed: its last "Review passed" is followed by no user entry,
 * and no newer session started there after it. Only counts and timestamps are used, never the text itself.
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
      const t = promptText(e);
      const parsed = Date.parse(String(e.timestamp));
      const at = Number.isFinite(parsed) ? parsed : 0;
      if (t?.trimStart().startsWith(REVIEW_PASSED) && (!anchor || at >= anchor.at)) anchor = { file: f.file, index, at };
    });
  if (!anchor) return { ok: false, reason: `no "${REVIEW_PASSED}" message reached it; close it by hand (\`hc kill\`) if it is abandoned` };
  const a = anchor;
  const own = files.find((f) => f.file === a.file)!;
  const later = own.list.slice(a.index + 1).filter((e) => promptText(e) !== undefined).length;
  if (later > 0) return { ok: false, reason: `${later} message(s) went into it after "${REVIEW_PASSED}" (typed by a person or sent by a session)` };
  if (files.some((f) => f.file !== a.file && f.first > a.at)) return { ok: false, reason: `Claude was started again in it after "${REVIEW_PASSED}"` };
  return { ok: true };
}

export interface CloseOptions {
  branch: string;
  /** Any folder of the repository; the main checkout is found from it. */
  cwd: string;
  claudeDir: string;
}

export interface Closed {
  address: string;
  name?: string;
}

export type CloseResult = { ok: true; worktree: string | undefined; closed: Closed[]; left: Closed[] } | { ok: false; reason: string };

interface Found {
  address: string;
  name?: string;
  cwd: string;
  live: boolean;
  managed: boolean;
  state?: string;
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
  for (const cwd of new Set(ours.filter((t) => t.live).map((t) => t.cwd))) {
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
  if (worktree) {
    const c = closeIn(worktree, o.claudeDir, run);
    if (!c.ok) return c;
    if (c.left.length)
      return { ok: false, reason: `terminals opened by hand still run in the worktree (${c.left.map((t) => t.name ?? t.address).join(', ')}); close them, then run remove again` };
    closed = c.closed;
    if (!run('git', ['-C', r.root, 'worktree', 'remove', worktree], { timeoutMs: 60_000 }).ok) return { ok: false, reason: `git worktree remove ${worktree} failed` };
  }
  if (!run('git', ['-C', r.root, 'branch', '-d', o.branch]).ok) return { ok: false, reason: `git branch -d ${o.branch} failed` };
  return { ok: true, worktree, closed, left: [] };
}

export function formatCleanup(command: 'close' | 'remove', branch: string, r: CloseResult): string {
  if (!r.ok) return `Worker not ${command === 'close' ? 'closed' : 'removed'}: ${r.reason}\n`;
  const name = (t: Closed) => (t.name ? `${t.name} (${t.address})` : t.address);
  const L = [
    command === 'close' ? `Closed ${branch}: ${r.closed.length} terminal(s); worktree and branch kept` : `Removed ${branch}: worktree and branch deleted`,
    ...(r.worktree ? [`- worktree: ${r.worktree}`] : []),
    ...r.closed.map((t) => `- closed: ${name(t)}`),
    ...r.left.map((t) => `- left (opened by hand): ${name(t)}`),
  ];
  return L.join('\n') + '\n';
}
