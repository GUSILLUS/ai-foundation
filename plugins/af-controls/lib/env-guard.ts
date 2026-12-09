/**
 * env-guard (PreToolUse): forbids the agent to read and edit environment files (.env)
 * so secrets never reach the context (CLAUDE.md: "Never read or print secrets").
 *
 * Blocked: `.env`, `.env.<anything>`, `<anything>.env` and `.envrc` (direnv).
 * Allowed secret-free templates: `.env.example`, `.env.sample`, `.env.template`, `.env.dist`.
 *
 * Limitation: Bash commands (e.g. `cat .env`) are not parsed by this hook.
 *
 * Hook entry point — hooks/env-guard.ts.
 */
import path from 'node:path';
import type { HookInput, HookOutcome } from './shared/hook-runtime.ts';

export const GUARDED_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SAFE_SUFFIXES = new Set(['example', 'sample', 'template', 'dist']);

export const DENY_REASON =
  'Reading and editing environment files (.env) is forbidden — secrets must not reach the context. ' +
  'If you need the variable structure, use .env.example or ask the user.';

/** Whether a file name is an environment file that may hold secrets. */
export function isEnvFile(filePath: string): boolean {
  const base = path.basename(filePath.replace(/\\/g, '/')).toLowerCase();
  if (base === '.env' || base === '.envrc') return true;
  if (base.startsWith('.env.')) return !SAFE_SUFFIXES.has(base.slice('.env.'.length));
  return base.endsWith('.env') && base.length > '.env'.length;
}

export function decide(input: HookInput): HookOutcome {
  if (typeof input.tool_name !== 'string') return { kind: 'degrade', reason: 'no tool_name in input', rule: 'invalid-input' };
  if (!GUARDED_TOOLS.has(input.tool_name)) return { kind: 'pass' };
  const toolInput = input.tool_input;
  if (typeof toolInput !== 'object' || toolInput === null) {
    return { kind: 'degrade', reason: `no tool_input in ${input.tool_name} input`, rule: 'invalid-input' };
  }
  const target = (toolInput as Record<string, unknown>)[input.tool_name === 'NotebookEdit' ? 'notebook_path' : 'file_path'];
  if (typeof target !== 'string' || target === '') {
    return { kind: 'degrade', reason: `no file path in ${input.tool_name} input`, rule: 'invalid-input' };
  }
  return isEnvFile(target) ? { kind: 'deny', reason: DENY_REASON, rule: 'secrets-file' } : { kind: 'pass' };
}
