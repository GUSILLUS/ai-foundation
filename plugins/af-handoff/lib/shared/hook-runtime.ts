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
 */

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
  /** Deliberately block the tool call (PreToolUse); Claude sees the reason. */
  | { kind: 'deny'; reason: string }
  /** The check cannot run: the action proceeds, the user sees a warning. */
  | { kind: 'degrade'; reason: string }
  /**
   * Add text to the agent's context (SessionStart, UserPromptSubmit, PostToolUse); `notice` — one line for the user.
   * Empty text without notice is the same as pass; notice alone works for any event.
   */
  | { kind: 'context'; text: string; notice?: string };

/** Events for which Claude Code accepts additionalContext from a command hook. */
export const CONTEXT_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PostToolUse']);

export interface HookResponse {
  code: number;
  stdout: string;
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
    return degrade(name, 'hook input is not valid JSON');
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return degrade(name, 'hook input is empty or has an unknown shape');
  }

  let outcome: HookOutcome;
  try {
    outcome = await handler(input as HookInput);
  } catch (e) {
    return degrade(name, `internal error (${e instanceof Error ? e.name : 'unknown'})`);
  }

  switch (outcome.kind) {
    case 'pass':
      return { code: 0, stdout: '' };
    case 'degrade':
      return degrade(name, outcome.reason);
    case 'context': {
      const event = (input as HookInput).hook_event_name;
      // Only a line for the user (systemMessage) is supported by every event.
      if (!outcome.text && outcome.notice) return { code: 0, stdout: JSON.stringify({ systemMessage: `[${name}] ${outcome.notice}` }) };
      if (typeof event !== 'string' || !CONTEXT_EVENTS.has(event)) {
        return degrade(name, `context is supported only for ${[...CONTEXT_EVENTS].join(', ')}, got ${String(event)}`);
      }
      if (!outcome.text && !outcome.notice) return { code: 0, stdout: '' };
      const out: Record<string, unknown> = {};
      if (outcome.text) out.hookSpecificOutput = { hookEventName: event, additionalContext: outcome.text };
      if (outcome.notice) out.systemMessage = `[${name}] ${outcome.notice}`;
      return { code: 0, stdout: JSON.stringify(out) };
    }
    case 'deny': {
      const event = (input as HookInput).hook_event_name;
      if (event !== 'PreToolUse') return degrade(name, `blocking is supported only for PreToolUse, got ${String(event)}`);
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
      };
    }
  }
}

function degrade(name: string, reason: string): HookResponse {
  return { code: 0, stdout: JSON.stringify({ systemMessage: `[${name}] check skipped: ${reason}` }) };
}

/** Hook entry point: reads stdin, calls the handler, prints the response and exits. */
export async function runHook(name: string, handler: HookHandler): Promise<never> {
  const raw = process.stdin.isTTY ? '' : await readStdin();
  const res = await processHook(name, raw, handler);
  if (res.stdout) process.stdout.write(res.stdout + '\n');
  process.exit(res.code);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
