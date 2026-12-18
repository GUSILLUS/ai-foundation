// Generated from shared/hook-runtime.ts by `npm run sync`. Do not edit — make changes in shared/hook-runtime.ts.
/**
 * Shared wrapper for AI Foundation command hooks.
 *
 * Canonical source — shared/hook-runtime.ts; copies in plugins/<plugin>/lib/shared/
 * are created by `npm run sync`. Edit only the canonical file.
 *
 * Rules (CLAUDE.md, "Architecture rules"):
 * - a hook that cannot run its check degrades: exit 0 and a message to the user, the action is not blocked;
 * - exit 2 is not used — blocking is deliberate only, via a JSON decision;
 * - hook input is never printed: it may contain file contents and secrets.
 *
 * Stage 3 helpers (docs/stage-3-plan.md §3): `block` for Stop, an event log for every deny and degrade
 * (§4), `once` markers, herdr detection and `hc` / tool calls without the session's herdr identity.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadHarnessConfig } from './harness-config.ts';
import { dataDir, readRegistry, resolveProject } from './project-registry.ts';

export interface HookInput {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: unknown;
  [key: string]: unknown;
}

export type HookOutcome =
  /** Do nothing: the normal Claude Code permission flow. */
  | { kind: 'pass' }
  /** Deliberately block the tool call (PreToolUse); Claude sees the reason. `rule` names the barrier in the event log. */
  | { kind: 'deny'; reason: string; rule?: string }
  /** The check cannot run: the action proceeds, the user sees a warning. `rule` classifies it in the event log. */
  | { kind: 'degrade'; reason: string; rule?: string }
  /**
   * Add text to the agent's context (SessionStart, UserPromptSubmit, PostToolUse); `notice` — one line for the user.
   * Empty text without notice is the same as pass; notice alone works for any event. `sessionTitle` renames the session
   * (same as `/rename`); Claude Code reads it only from SessionStart and UserPromptSubmit, other events ignore it here.
   */
  | { kind: 'context'; text: string; notice?: string; sessionTitle?: string }
  /** Keep the session from stopping (Stop, SubagentStop); Claude sees the reason and continues. */
  | { kind: 'block'; reason: string };

/** Events for which Claude Code accepts additionalContext from a command hook. */
export const CONTEXT_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PostToolUse']);
/** Events for which `{"decision":"block"}` keeps the session going. */
export const BLOCK_EVENTS = new Set(['Stop', 'SubagentStop']);

/** One line of the friction log (§4). No tool input, no output text, no paths. */
export interface HookEvent {
  ts: string;
  session?: string;
  project?: string;
  plugin: string;
  hook: string;
  kind: 'deny' | 'degraded' | 'friction';
  rule: string;
  tool?: string;
}

export interface HookResponse {
  code: number;
  stdout: string;
  /** What runHook appends to the event log; processHook itself writes nothing. */
  event?: Omit<HookEvent, 'ts' | 'project'>;
}

export type HookHandler = (input: HookInput) => HookOutcome | Promise<HookOutcome>;

/**
 * Pure part of a hook: raw stdin → response. Any error turns into degradation,
 * so the exit code is always 0.
 */
export async function processHook(name: string, raw: string, handler: HookHandler): Promise<HookResponse> {
  let input: unknown;
  try {
    input = raw.trim() === '' ? undefined : JSON.parse(raw);
  } catch {
    return degrade(name, 'hook input is not valid JSON', 'invalid-input');
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return degrade(name, 'hook input is empty or has an unknown shape', 'invalid-input');
  }
  const hookInput = input as HookInput;

  let outcome: HookOutcome;
  try {
    outcome = await handler(hookInput);
  } catch (e) {
    return degrade(name, `internal error (${e instanceof Error ? e.name : 'unknown'})`, 'internal-error', hookInput);
  }

  const event = hookInput.hook_event_name;
  switch (outcome.kind) {
    case 'pass':
      return { code: 0, stdout: '' };
    case 'degrade':
      return degrade(name, outcome.reason, outcome.rule ?? 'check-skipped', hookInput);
    case 'context': {
      // Only a line for the user (systemMessage) is supported by every event.
      const title = outcome.sessionTitle && (event === 'SessionStart' || event === 'UserPromptSubmit') ? outcome.sessionTitle : undefined;
      if (!outcome.text && !title && outcome.notice) return { code: 0, stdout: JSON.stringify({ systemMessage: `[${name}] ${outcome.notice}` }) };
      if (typeof event !== 'string' || !CONTEXT_EVENTS.has(event)) {
        return degrade(name, `context is supported only for ${[...CONTEXT_EVENTS].join(', ')}, got ${String(event)}`, 'unsupported-event', hookInput);
      }
      if (!outcome.text && !outcome.notice && !title) return { code: 0, stdout: '' };
      const out: Record<string, unknown> = {};
      if (outcome.text || title) out.hookSpecificOutput = { hookEventName: event, ...(outcome.text ? { additionalContext: outcome.text } : {}), ...(title ? { sessionTitle: title } : {}) };
      if (outcome.notice) out.systemMessage = `[${name}] ${outcome.notice}`;
      return { code: 0, stdout: JSON.stringify(out) };
    }
    case 'deny': {
      if (event !== 'PreToolUse') return degrade(name, `blocking is supported only for PreToolUse, got ${String(event)}`, 'unsupported-event', hookInput);
      return {
        code: 0,
        stdout: JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            // Hook name in the reason, so the history analyzer knows which barrier denied (lesson L2 from a friend's roadmap).
            permissionDecisionReason: `[${name}] ${outcome.reason}`,
          },
        }),
        event: eventFor(name, 'deny', outcome.rule ?? 'deny', hookInput),
      };
    }
    case 'block': {
      if (typeof event !== 'string' || !BLOCK_EVENTS.has(event)) {
        return degrade(name, `block is supported only for ${[...BLOCK_EVENTS].join(', ')}, got ${String(event)}`, 'unsupported-event', hookInput);
      }
      return { code: 0, stdout: JSON.stringify({ decision: 'block', reason: `[${name}] ${outcome.reason}` }) };
    }
  }
}

function degrade(name: string, reason: string, rule: string, input?: HookInput): HookResponse {
  return {
    code: 0,
    stdout: JSON.stringify({ systemMessage: `[${name}] check skipped: ${reason}` }),
    event: eventFor(name, 'degraded', rule, input),
  };
}

function eventFor(name: string, kind: HookEvent['kind'], rule: string, input?: HookInput): Omit<HookEvent, 'ts' | 'project'> {
  const slash = name.indexOf('/');
  const ev: Omit<HookEvent, 'ts' | 'project'> = {
    plugin: slash > 0 ? name.slice(0, slash) : name,
    hook: slash > 0 ? name.slice(slash + 1) : name,
    kind,
    rule,
  };
  if (typeof input?.session_id === 'string' && input.session_id) ev.session = shortSession(input.session_id);
  if (typeof input?.tool_name === 'string' && input.tool_name) ev.tool = input.tool_name;
  return ev;
}

/** Session id as stored in the event log: up to 8 alphanumeric characters. */
export const shortSession = (id: string) => id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8);

/** Hook entry point: reads stdin, calls the handler, prints the response, logs its event and exits. */
export async function runHook(name: string, handler: HookHandler): Promise<never> {
  const raw = process.stdin.isTTY ? '' : await readStdin();
  const res = await processHook(name, raw, handler);
  if (res.event) logEvent(res.event, cwdOf(raw));
  if (res.stdout) process.stdout.write(res.stdout + '\n');
  process.exit(res.code);
}

function cwdOf(raw: string): string | undefined {
  try {
    const v = JSON.parse(raw) as { cwd?: unknown };
    return typeof v?.cwd === 'string' ? v.cwd : undefined;
  } catch {
    return undefined;
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

// ---------- event log (stage-3-plan §4; owner — af-metrics) ----------

export function eventsPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(dataDir(env), 'metrics', 'events.jsonl');
}

/** Registry label `<client>/<project>` for a folder; `unregistered` when no entry matches; never a path. */
export function projectLabel(cwd: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!cwd) return undefined;
  const reg = readRegistry(dataDir(env));
  if (!reg.ok) return 'unregistered';
  const r = resolveProject(cwd, reg.projects);
  return r.kind === 'found' ? `${r.entry.client}/${r.entry.project}` : 'unregistered';
}

/**
 * Appends one event to the log; at `events.maxBytes` the file becomes `events.1.jsonl` (one old file kept).
 * Never throws: a failure to log does not change the hook's outcome.
 */
export function logEvent(
  event: Omit<HookEvent, 'ts' | 'project'>,
  cwd: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): void {
  try {
    const file = eventsPath(env);
    mkdirSync(path.dirname(file), { recursive: true });
    const { maxBytes } = loadHarnessConfig(env).events;
    if (existsSync(file) && statSync(file).size >= maxBytes) renameSync(file, file.replace(/\.jsonl$/, '.1.jsonl'));
    const project = projectLabel(cwd, env);
    const line: HookEvent = { ts: now.toISOString(), ...(event.session ? { session: event.session } : {}), ...(project ? { project } : {}), ...event };
    appendFileSync(file, JSON.stringify(line) + '\n');
  } catch {
    // logging is best-effort
  }
}

// ---------- once markers ----------

function stateRoot(env: NodeJS.ProcessEnv): string {
  return path.join(env.CLAUDE_PLUGIN_DATA || path.join(tmpdir(), 'af-hook-state'), 'state');
}

const safePart = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || '_';

/** True the first time `key` is seen in `session`, false afterwards (a marker file in CLAUDE_PLUGIN_DATA). */
export function once(session: string | undefined, key: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const file = path.join(stateRoot(env), safePart(session || 'no-session'), safePart(key));
  try {
    if (existsSync(file)) return false;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '', { flag: 'wx' });
    return true;
  } catch {
    // Another hook process created it first, or the folder is not writable: treat as already seen (no repeated notes).
    return false;
  }
}

/** Removes session marker folders older than `days` (called at session start). Never throws. */
export function sweepState(env: NodeJS.ProcessEnv = process.env, days = 30, now: number = Date.now()): void {
  try {
    const root = stateRoot(env);
    if (!existsSync(root)) return;
    for (const name of readdirSync(root)) {
      const dir = path.join(root, name);
      if (now - statSync(dir).mtimeMs > days * 86_400_000) rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // best-effort
  }
}

// ---------- herdr ----------

/** The herdr terminal id of this session, or undefined outside herdr. Everything herdr-specific hangs on it. */
export function herdrTerminal(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.HC_TERMINAL_ID || undefined;
}

/**
 * Runs a tool without the session's herdr identity (HC_TERMINAL_ID, HC_SCOPE), so `hc` does not register
 * helper calls as the session's children. Never throws.
 */
export function runTool(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): { ok: true; stdout: string } | { ok: false } {
  const env = { ...(opts.env ?? process.env) };
  delete env.HC_TERMINAL_ID;
  delete env.HC_SCOPE;
  try {
    const stdout = execFileSync(cmd, args, {
      cwd: opts.cwd,
      env,
      encoding: 'utf8',
      timeout: opts.timeoutMs ?? 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return { ok: true, stdout };
  } catch {
    return { ok: false };
  }
}

/** `hc <args>` parsed as JSON, or undefined on any error (no herdr, non-zero exit, not JSON). */
export function hc(args: string[], opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): unknown {
  const r = runTool('hc', args, opts);
  if (!r.ok) return undefined;
  try {
    return JSON.parse(r.stdout);
  } catch {
    return undefined;
  }
}
