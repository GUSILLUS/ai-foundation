/**
 * Automatic handoff (docs/stage-3-plan.md §11, T11; ported from the source harness's claude-handoff):
 *
 * - check (UserPromptSubmit, PostToolUse): context size from the transcript; at `warnTokens` one note,
 *   at `strongTokens` "stop now and write the handoff"; at `toolOutputTokens` one note to read narrower.
 * - stop (Stop): over `warnTokens` with no handoff written → block with the instructions and the exact path;
 *   once written → the owning Claude process is registered, so the session after /clear restores it.
 *   A session that started from a handoff (relay or /clear) asks for the next one only after real work: its
 *   threshold is at least its first measured context + RESTORED_MIN_WORK_TOKENS (see handoffAt).
 * - restore (SessionStart): AF_HANDOFF_FILE (a relay pins it) → after /clear the file this process registered,
 *   else the handoff of the session this process just cleared (`state/cleared-<pid>`, written with its
 *   `-clear-<session8>` snapshot; the handoff may come from an earlier process of a resumed session) unless a live
 *   process owns it →
 *   on a plain start the newest unclaimed handoff of the project younger than 12 h whose owner process is gone and
 *   whose session worked in the same checkout (a lead and its workers share the folder, not each other's handoffs).
 *   Claiming is a rename to `.md.done`: if the rename fails, another session got it first.
 *
 * Files live in the project's handoff folder in ~/ai-foundation-data, never in a repository:
 *   handoff/handoffs/<title-slug>-<session8>.md   the documents (and `.md.done` once claimed)
 *   handoff/owners/<pid>                          path of the handoff a live Claude process wrote
 *   handoff/state/<session8>.json                 transcript cursor: offset, context and tool-output tokens, title,
 *                                                 first context, whether the session started from a handoff
 * Transcript content never leaves this module: only token counts and the session title are kept.
 */
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { loadHarnessConfig } from './shared/harness-config.ts';
import type { HookInput, HookOutcome } from './shared/hook-runtime.ts';
import { logEvent, once, shortSession } from './shared/hook-runtime.ts';
import type { Notice } from './shared/notify.ts';
import type { Job } from './relay.ts';
import { handoffPlace, latestClear, ownerPid } from './snapshot.ts';

// The check runs after every tool call and needs neither: they are loaded when a notice or a relay is due (plan §6).
const require = createRequire(import.meta.url);
const relayModule = () => require('./relay.ts') as typeof import('./relay.ts');
const notifyModule = () => require('./shared/notify.ts') as typeof import('./shared/notify.ts');

export { ownerPid };

export const CLAIM_WINDOW_MS = 12 * 3_600_000;
export const GC_DAYS = 30;
/** Handoff text injected at start; the rest stays in the file (SessionStart output is capped at 10,000 per hook). */
export const RESTORE_LIMIT = 8_000;
/** A first read of a huge transcript starts this close to its end: context tokens come from the last entries anyway. */
const MAX_FIRST_READ = 32 * 1024 * 1024;

const short = (id: string) => id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'nosession';
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

// ---------- transcript usage, incremental ----------

export interface Usage {
  offset: number;
  context: number;
  tools: number;
  title?: string;
  customTitle?: string;
  /** The first main-chain context of the session: what it costs before any work (system, tools, a restored handoff). */
  start?: number;
  /** The session started from a handoff (SessionStart claimed one for it). */
  restored?: boolean;
  /** Root of the linked worktree the session works in; empty or absent for the main checkout and outside git. */
  home?: string;
}

/**
 * Work a session started from a handoff gets before it may ask for the next handoff. Measured on 2026-12-17: a relayed
 * session starts at ~47k context (system, tools, the restored handoff) and reaches ~90k after two minutes of re-reading;
 * with `warnTokens` 80k every new session asked for a handoff at once and the relay restarted it every ~2 minutes.
 */
export const RESTORED_MIN_WORK_TOKENS = 60_000;

/**
 * The context size at which this session asks for a handoff: `warnTokens`, or for a session started from a handoff at
 * least its first context + RESTORED_MIN_WORK_TOKENS, never above `strongTokens`.
 */
export function handoffAt(cfg: { warnTokens: number; strongTokens: number }, u: Usage): number {
  if (!u.restored || u.start === undefined) return cfg.warnTokens;
  return Math.min(cfg.strongTokens, Math.max(cfg.warnTokens, u.start + RESTORED_MIN_WORK_TOKENS));
}

function textLength(content: unknown): number {
  if (typeof content === 'string') return content.length;
  if (Array.isArray(content)) return content.reduce((n: number, b) => n + (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? ((b as { text: string }).text).length : 0), 0);
  return 0;
}

/** Applies transcript lines to the running usage: the last main-chain assistant usage, tool output length / 4, titles. */
export function applyLines(u: Usage, lines: string[]): void {
  let toolChars = 0;
  for (const line of lines) {
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (e.type === 'custom-title' && str(e.customTitle)?.trim()) u.customTitle = String(e.customTitle);
    if (e.type === 'ai-title' && str(e.aiTitle)?.trim()) u.title = String(e.aiTitle);
    const msg = e.message as { usage?: Record<string, unknown>; content?: unknown } | undefined;
    if (e.type === 'assistant' && e.isSidechain !== true && msg?.usage) {
      const n = (k: string) => (typeof msg.usage?.[k] === 'number' ? (msg.usage[k] as number) : 0);
      u.context = n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens');
      u.start ??= u.context;
    }
    if (e.type === 'user' && Array.isArray(msg?.content)) {
      for (const b of msg.content as Array<Record<string, unknown>>) if (b?.type === 'tool_result') toolChars += textLength(b.content);
    }
  }
  u.tools += Math.floor(toolChars / 4);
}

/** Reads the transcript from the saved offset to its last full line and updates the usage. */
export function readUsage(transcript: string, prev: Usage | undefined): Usage {
  const u: Usage = prev ? { ...prev } : { offset: 0, context: 0, tools: 0 };
  const fd = openSync(transcript, 'r');
  try {
    const size = fstatSync(fd).size;
    if (size < u.offset) Object.assign(u, { offset: 0, context: 0, tools: 0, start: undefined }); // rewritten: start over
    if (u.offset === 0 && size > MAX_FIRST_READ) u.offset = size - MAX_FIRST_READ;
    const len = size - u.offset;
    if (len <= 0) return u;
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, u.offset);
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) return u; // no full line yet
    applyLines(u, buf.subarray(0, end).toString('utf8').split('\n').filter(Boolean));
    u.offset += end + 1;
    return u;
  } finally {
    closeSync(fd);
  }
}

// ---------- places ----------

export interface Places {
  root: string;
  handoffs: string;
  owners: string;
  state: string;
  /** This session's checkout: a linked worktree's root, else empty. */
  home: string;
  /** The folder is the worktree's own, from before it was shared with the main checkout. */
  own: boolean;
}

export function places(cwd: string, env: NodeJS.ProcessEnv = process.env): Places {
  const { dir: root, worktree, shared } = handoffPlace(cwd, env);
  const home = worktree ?? '';
  return { root, handoffs: path.join(root, 'handoffs'), owners: path.join(root, 'owners'), state: path.join(root, 'state'), home, own: home !== '' && !shared };
}

export function titleSlug(t: string): string {
  return t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

/** This session's handoff path: an existing `*-<session8>.md` keeps its name, otherwise `<title-slug>-<session8>.md`. */
export function handoffPath(p: Places, session: string, u: Usage | undefined): string {
  const suffix = `-${short(session)}.md`;
  const existing = existsSync(p.handoffs) ? readdirSync(p.handoffs).find((n) => n.endsWith(suffix)) : undefined;
  if (existing) return path.join(p.handoffs, existing);
  return path.join(p.handoffs, `${titleSlug(topicTitle(u)) || 'session'}${suffix}`);
}

/** The title that names the work. A lead's session title is `lead - <topic>`, or `lead <terminal>`, which names nothing. */
function topicTitle(u: Usage | undefined): string {
  const custom = u?.customTitle;
  if (custom === undefined || /^lead t\d[0-9a-z]*$/.test(custom)) return u?.title ?? '';
  return custom.replace(/^(lead - )+/, '');
}

/**
 * A fork's handoff (`/af-handoff:handoff fork <focus>`): `fork-<focus-slug>-<session8>-<yyyymmddhhmmss>.md`.
 * It never ends in `-<session8>.md`, so this session's own handoff, its Stop gate and /clear restore ignore it.
 */
export function forkPath(p: Places, session: string, focus: string, now: Date = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/\D/g, '');
  return path.join(p.handoffs, `fork-${titleSlug(focus).slice(0, 40).replace(/-+$/, '') || 'focus'}-${short(session)}-${stamp}.md`);
}

/** A fork file this project's relay may start from: in the handoff folder, named by forkPath, present. */
export function isForkFile(p: Places, file: string): boolean {
  const f = path.resolve(file);
  return path.dirname(f) === path.resolve(p.handoffs) && /^fork-.+-\d{14}\.md$/.test(path.basename(f)) && existsSync(f);
}

function stateFile(p: Places, session: string): string {
  return path.join(p.state, `${short(session)}.json`);
}

function loadUsage(p: Places, session: string): Usage | undefined {
  try {
    const u = JSON.parse(readFileSync(stateFile(p, session), 'utf8')) as Usage;
    return typeof u.offset === 'number' && typeof u.context === 'number' && typeof u.tools === 'number' ? u : undefined;
  } catch {
    return undefined;
  }
}

function saveUsage(p: Places, session: string, u: Usage): void {
  mkdirSync(p.state, { recursive: true, mode: 0o700 });
  const f = stateFile(p, session);
  writeFileSync(`${f}.tmp${process.pid}`, JSON.stringify(u), { mode: 0o600 });
  renameSync(`${f}.tmp${process.pid}`, f);
}

// ---------- the owning Claude process ----------

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function register(p: Places, file: string, pid: number = ownerPid()): void {
  mkdirSync(p.owners, { recursive: true, mode: 0o700 });
  const f = path.join(p.owners, String(pid));
  writeFileSync(`${f}.tmp${process.pid}`, file, { mode: 0o600 });
  renameSync(`${f}.tmp${process.pid}`, f);
}

/** Handoffs registered by live processes; owner files of dead processes are removed on the way. */
function liveOwned(p: Places): Set<string> {
  const out = new Set<string>();
  if (!existsSync(p.owners)) return out;
  for (const n of readdirSync(p.owners)) {
    if (!/^\d+$/.test(n)) continue;
    const f = path.join(p.owners, n);
    if (alive(Number(n))) {
      try {
        out.add(readFileSync(f, 'utf8').trim());
      } catch {
        // gone meanwhile
      }
    } else rmSync(f, { force: true });
  }
  return out;
}

/** Rename to `.md.done` and read it; undefined if another session claimed it first or it is gone. */
export function claim(file: string): string | undefined {
  try {
    renameSync(file, `${file}.done`);
    return readFileSync(`${file}.done`, 'utf8');
  } catch {
    return undefined;
  }
}

// ---------- instructions ----------

export function instructions(file: string, env: NodeJS.ProcessEnv = process.env): string {
  const template = env.CLAUDE_PLUGIN_ROOT ? ` (${path.join(env.CLAUDE_PLUGIN_ROOT, 'templates', 'handoff.md')})` : '';
  return [
    `Write a handoff document to ${file} so a fresh session can continue this work. Use the sections of the af-handoff template${template}; be complete but terse, at most ~6,000 characters.`,
    "Include: the goal and the user's constraints; decisions made and why; current state (files touched, what is done, what is verified); open problems and exact next steps; commands, paths and ids the next session needs; the user's open requests word for word.",
    'List every background agent, task or worker still running, with its id and what it was asked, because their reports arrive in the next session. If you lead workers, update the ledger first and name its path.',
    'Do not repeat what specs, plans, ADRs, commits or diffs already hold: reference them by path or sha. End with "Suggested skills". No secrets, no environment values. Never write it into a repository.',
    'After writing it, end your turn with one short line saying the handoff is saved.',
  ].join('\n');
}

// ---------- hooks ----------

interface Ctx {
  p: Places;
  session: string;
  usage: Usage;
  file: string;
  written: boolean;
}

function context(input: HookInput, env: NodeJS.ProcessEnv): Ctx | undefined {
  const cwd = str(input.cwd);
  const transcript = str(input.transcript_path);
  const session = str(input.session_id);
  if (!cwd || !transcript || !session || !existsSync(transcript)) return undefined;
  const p = places(cwd, env);
  const usage = readUsage(transcript, loadUsage(p, session));
  usage.home = p.home;
  saveUsage(p, session, usage);
  const file = handoffPath(p, session, usage);
  return { p, session, usage, file, written: existsSync(file) };
}

const k = (n: number) => `${Math.round(n / 1000)}k`;

/** Sends a desktop notification (shared notify.ts); tests pass a stub. */
export type Send = (n: Notice) => unknown;

/** Fixed texts of the handoff notifications: never transcript or prompt content. */
export const HANDOFF_NOTICES = {
  warn: { event: 'handoff soon', body: 'Context budget reached. A handoff is requested when this turn ends.' },
  strong: { event: 'handoff required', body: 'Context is near its limit. The session must stop and write the handoff.' },
  saved: { event: 'handoff saved', body: 'Handoff saved. Run /clear to continue.' },
  relay: { event: 'handoff relay', body: 'Handoff saved. A fresh session continues from it.' },
  missed: { event: 'handoff missed', body: 'A handoff was requested but not written.' },
} as const;

/** A notification never changes the hook's outcome; a tool that could not start is logged as degraded. */
function handoffNotice(send: Send | undefined, which: keyof typeof HANDOFF_NOTICES, input: HookInput, session: string, env: NodeJS.ProcessEnv): void {
  const n: Notice = { group: 'handoff', ...HANDOFF_NOTICES[which], session, cwd: str(input.cwd) };
  let result: unknown;
  try {
    result = send ? send(n) : notifyModule().notify(n, { env });
  } catch {
    result = 'failed';
  }
  if (result === 'failed') logEvent({ session: shortSession(session), plugin: 'af-handoff', hook: 'notify', kind: 'degraded', rule: 'notify-failed' }, str(input.cwd), env);
}

export function check(input: HookInput, env: NodeJS.ProcessEnv = process.env, send?: Send): HookOutcome {
  const c = context(input, env);
  if (!c) return { kind: 'pass' };
  const cfg = loadHarnessConfig(env).handoff;
  const at = handoffAt(cfg, c.usage);
  const usage = `${k(c.usage.context)} context tokens (handoff at ${k(at)})`;
  const notes: string[] = [];
  if (c.written) {
    if (once(c.session, 'handoff-registered', env)) register(c.p, c.file);
  } else if (c.usage.context >= cfg.strongTokens) {
    // Repeats on every prompt and once after tools: the session is near auto-compaction.
    if (input.hook_event_name === 'UserPromptSubmit' || once(c.session, 'handoff-strong', env)) {
      notes.push(`CONTEXT LIMIT: this session is at ${usage}. Stop the current work now.\n${instructions(c.file, env)}`);
    }
    // The note repeats; the desktop notification comes once per session.
    if (once(c.session, 'notify-handoff-strong', env)) handoffNotice(send, 'strong', input, c.session, env);
  } else if (c.usage.context >= at && once(c.session, 'handoff-warn', env)) {
    handoffNotice(send, 'warn', input, c.session, env);
    notes.push(`Context budget reached: ${usage}. Keep working on the current task; when you end your turn a handoff is requested, then the user runs /clear and the next session continues from it automatically.`);
  }
  if (c.usage.tools >= cfg.toolOutputTokens && once(c.session, 'handoff-tools', env)) {
    notes.push(`Tool output in this session is about ${k(c.usage.tools)} tokens. Prefer narrower reads and searches; delegate large exploration to subagents.`);
  }
  return notes.length ? { kind: 'context', text: notes.join('\n\n') } : { kind: 'pass' };
}

/** Starts the detached relay (lib/relay.ts); tests pass a stub. */
export type StartRelay = (job: Job, env: NodeJS.ProcessEnv) => boolean;

/**
 * `handoff.restart` on (§11 relay): herdr, tmux and kitty get a detached relay, any other place one line for the user.
 * A relay that cannot start degrades: the handoff stays on disk and /clear still continues from it.
 */
function restartAfterHandoff(c: Ctx, input: HookInput, env: NodeJS.ProcessEnv, send: Send | undefined, start: StartRelay): HookOutcome {
  const cwd = str(input.cwd) ?? '';
  const name = path.basename(c.file);
  const failed: HookOutcome = { kind: 'degrade', reason: `the handoff relay could not start; ${name} is saved, run /clear to continue from it`, rule: 'relay-spawn' };
  let relay: ReturnType<typeof relayModule>;
  try {
    relay = relayModule();
  } catch {
    return failed;
  }
  const place = relay.detectPlace(env);
  if (place === 'other') {
    handoffNotice(send, 'saved', input, c.session, env);
    return { kind: 'context', text: '', notice: `handoff saved (${name}). To continue, ${relay.manualLine('restart', cwd, c.file)}` };
  }
  const job: Job = { mode: 'restart', place, file: c.file, cwd, session: c.session, owner: ownerPid(), terminal: env.HC_TERMINAL_ID };
  if (!start(job, env)) return failed;
  handoffNotice(send, 'relay', input, c.session, env);
  const how = place === 'herdr' ? 'a fresh herdr terminal takes over and this one closes' : `/clear and the continue prompt are typed into this ${place} pane`;
  return { kind: 'context', text: '', notice: `handoff saved (${name}); ${how}.` };
}

export function stop(input: HookInput, env: NodeJS.ProcessEnv = process.env, send?: Send, start: StartRelay = (job, e) => relayModule().startRelay(job, e)): HookOutcome {
  const c = context(input, env);
  if (!c) return { kind: 'pass' };
  const cfg = loadHarnessConfig(env).handoff;
  // A session restored from a handoff gets real work in before the gate (and so the relay) fires again.
  const at = handoffAt(cfg, c.usage);
  if (c.written) {
    register(c.p, c.file);
    if (c.usage.context >= at && once(c.session, 'handoff-saved', env)) {
      if (cfg.restart) return restartAfterHandoff(c, input, env, send, start);
      handoffNotice(send, 'saved', input, c.session, env);
      return { kind: 'context', text: '', notice: `handoff saved (${path.basename(c.file)}). Run /clear: the next session continues from it automatically.` };
    }
    return { kind: 'pass' };
  }
  if (c.usage.context < at) return { kind: 'pass' };
  if (input.stop_hook_active === true) {
    if (!once(c.session, 'handoff-missed', env)) return { kind: 'pass' };
    handoffNotice(send, 'missed', input, c.session, env);
    return { kind: 'degrade', reason: 'a handoff was requested but not written', rule: 'handoff-missed' };
  }
  return { kind: 'block', reason: `Context budget reached: ${k(c.usage.context)} context tokens (handoff at ${k(at)}).\n${instructions(c.file, env)}` };
}

/** Removes handoffs, state and owner files older than GC_DAYS. Never throws. */
export function gc(p: Places, now: number = Date.now()): void {
  for (const dir of [p.handoffs, p.state, p.owners]) {
    try {
      for (const n of readdirSync(dir)) {
        const f = path.join(dir, n);
        if (now - statSync(f).mtimeMs > GC_DAYS * 86_400_000) rmSync(f, { force: true });
      }
    } catch {
      // folder missing or unreadable
    }
  }
}

function announce(file: string, body: string): HookOutcome {
  const text = body.length > RESTORE_LIMIT ? `${body.slice(0, RESTORE_LIMIT)}\n\n… (cut; the rest is in ${file}.done)` : body;
  return {
    kind: 'context',
    text: `Continuing from a handoff written by the previous session (${file}). Start with its next steps.\n\n${text.trim()}`,
    notice: `handoff loaded: ${path.basename(file)}`,
  };
}

/**
 * After /clear with no handoff registered by this process: the handoff of the session that was just cleared.
 * SessionEnd(clear) saves the `-clear-<session8>` snapshot before SessionStart(clear) runs; its id names the session.
 */
function claimCleared(p: Places, now: number, pid: number): HookOutcome | undefined {
  const cleared = latestClear(p.root, new Date(now), pid);
  if (!cleared || !existsSync(p.handoffs)) return undefined;
  const name = readdirSync(p.handoffs).find((n) => n.endsWith(`-${short(cleared.session)}.md`));
  if (!name) return undefined;
  const file = path.join(p.handoffs, name);
  if (liveOwned(p).has(file)) return undefined;
  const body = claim(file);
  return body !== undefined ? announce(file, body) : undefined;
}

/**
 * SessionStart: claims a handoff for this session, or returns undefined to fall back to the snapshot pointers.
 * A claim marks the session as restored in its state file, so its Stop gate waits for real work (handoffAt).
 */
export function restoreHandoff(input: HookInput, env: NodeJS.ProcessEnv = process.env, now: number = Date.now(), pid: number = ownerPid()): HookOutcome | undefined {
  const out = claimForSession(input, env, now, pid);
  const cwd = str(input.cwd);
  const session = str(input.session_id);
  if (out && cwd && session) {
    try {
      const p = places(cwd, env);
      saveUsage(p, session, { ...(loadUsage(p, session) ?? { offset: 0, context: 0, tools: 0 }), restored: true, home: p.home });
    } catch {
      // the mark is best-effort: the handoff is restored either way
    }
  }
  return out;
}

/**
 * The checkout the writer of a handoff (or fork) file worked in, from its session state; empty when none is recorded.
 */
function homeOf(p: Places, file: string): string {
  const name = path.basename(file);
  const id = (/^fork-.+-([A-Za-z0-9]{1,8})-\d{14}\.md$/.exec(name) ?? /-([A-Za-z0-9]{1,8})\.md$/.exec(name))?.[1];
  return (id && loadUsage(p, id)?.home) || '';
}

function claimForSession(input: HookInput, env: NodeJS.ProcessEnv, now: number, pid: number): HookOutcome | undefined {
  const cwd = str(input.cwd);
  if (!cwd) return undefined;
  const source = str(input.source) ?? 'startup';
  if (source !== 'startup' && source !== 'clear') return undefined;
  const p = places(cwd, env);
  gc(p, now);
  const mine = path.join(p.owners, String(pid));
  let owned: string | undefined;
  try {
    owned = readFileSync(mine, 'utf8').trim();
  } catch {
    owned = undefined;
  }
  rmSync(mine, { force: true });

  // A relay pins the file; only a handoff in this project's folder is accepted, never an arbitrary path.
  const pinned = env.AF_HANDOFF_FILE && path.resolve(env.AF_HANDOFF_FILE);
  if (pinned && path.dirname(pinned) === path.resolve(p.handoffs) && pinned.endsWith('.md')) {
    const body = claim(pinned);
    if (body !== undefined) return announce(pinned, body);
  }
  if (source === 'clear') {
    const body = owned ? claim(owned) : undefined;
    if (owned && body !== undefined) return announce(owned, body);
    return claimCleared(p, now, pid);
  }
  if (!existsSync(p.handoffs)) return undefined;
  const busy = liveOwned(p);
  const fresh = readdirSync(p.handoffs)
    .filter((n) => n.endsWith('.md'))
    .map((n) => path.join(p.handoffs, n))
    // The folder is shared by every checkout of the repository: only one's own checkout's handoffs.
    .filter((f) => !busy.has(f) && (p.own || homeOf(p, f) === p.home))
    .map((f) => ({ f, t: statSync(f).mtimeMs }))
    .filter((x) => now - x.t < CLAIM_WINDOW_MS)
    .sort((a, b) => b.t - a.t);
  for (const { f } of fresh) {
    const body = claim(f);
    if (body !== undefined) return announce(f, body);
  }
  return undefined;
}
