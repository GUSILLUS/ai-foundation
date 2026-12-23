/**
 * af-controls guard (PreToolUse): one entry point for every barrier (stage-3-plan §7),
 * so each tool call starts Node once. Replaces env-guard (its rule is `secrets-file`).
 * Hook entry point — hooks/guard.ts.
 */
import type { HookInput, HookOutcome } from '../shared/hook-runtime.ts';
import { makeCall, RULES } from './rules.ts';

const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const GUARDED_TOOLS = new Set(['Read', 'Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Agent']);

export function makeGuard(env: NodeJS.ProcessEnv = process.env) {
  return (input: HookInput): HookOutcome => {
    if (typeof input.tool_name !== 'string') return { kind: 'degrade', reason: 'no tool_name in input', rule: 'invalid-input' };
    if (!GUARDED_TOOLS.has(input.tool_name)) return { kind: 'pass' };
    const ti = input.tool_input;
    if (typeof ti !== 'object' || ti === null) return { kind: 'degrade', reason: `no tool_input in ${input.tool_name} input`, rule: 'invalid-input' };
    const pathKey = input.tool_name === 'NotebookEdit' ? 'notebook_path' : 'file_path';
    if (FILE_TOOLS.has(input.tool_name) && (typeof (ti as Record<string, unknown>)[pathKey] !== 'string' || (ti as Record<string, unknown>)[pathKey] === '')) {
      return { kind: 'degrade', reason: `no file path in ${input.tool_name} input`, rule: 'invalid-input' };
    }
    if (input.tool_name === 'Bash' && typeof (ti as Record<string, unknown>).command !== 'string') {
      return { kind: 'degrade', reason: 'no command in Bash input', rule: 'invalid-input' };
    }
    const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
    const call = makeCall(input.tool_name, ti as Record<string, unknown>, cwd, env);
    let degraded: string | undefined;
    for (const rule of RULES) {
      const r = rule(call);
      if (!r) continue;
      if ('degrade' in r) {
        degraded ??= r.degrade;
        continue;
      }
      return { kind: 'deny', reason: r.reason, rule: r.rule };
    }
    // Every rule's reason starts with its name: the event log must say which check was skipped.
    return degraded ? { kind: 'degrade', reason: degraded, rule: degraded.slice(0, degraded.indexOf(':')) } : { kind: 'pass' };
  };
}
