/**
 * Review trigger on `Stop` (Stage 3 plan §11a, principle 10): review runs when a task's turn ends, not only when
 * the agent tries `git commit`.
 *
 * `UserPromptSubmit` stores the working tree id (`git add -A` in a copy of the index) as the turn's start.
 * `Stop` blocks once when this turn changed the tree, the changes since HEAD are ADR 0003 level ≥ 2, and that tree
 * has not passed review (`passedOrMinor`, the same check the commit gate uses). The block asks for /af-core:review.
 * Once per tree and session: a tree already asked about, or differing from it only by level 0–1 changes, passes.
 *
 * `stop_hook_active`, `review.gate` off, no repo, no HEAD or any git or state error → pass.
 * A worker session (stage-3-plan §8) passes: the lead reviews the worker's tree, the worker only reports. The herdr
 * lookup runs last, only when the hook would otherwise block.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadHarnessConfig } from './shared/harness-config.ts';
import { isWorker, terminalInfo } from './guard/herdr.ts';
import { herdrTerminal, type HookInput, type HookOutcome } from './shared/hook-runtime.ts';
import type { Level } from './shared/review-diff.ts';
import { currentBranch, diffTrees, headSha, repoRoot, worktreeTree } from './shared/review-git.ts';

// Only Stop judges a diff: UserPromptSubmit, on the path of every prompt, does not load this code.
const require = createRequire(import.meta.url);
const reviewDiff = () => require('./shared/review-diff.ts') as typeof import('./shared/review-diff.ts');
const reviewRecord = () => require('./shared/review-record.ts') as typeof import('./shared/review-record.ts');

interface TurnState {
  /** Working tree id when the current turn started. */
  start?: string;
  /** Trees this session was already asked to review (newest last, at most 5). */
  asked: string[];
}

const safePart = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || '_';

export function stateFile(session: string, env: NodeJS.ProcessEnv): string {
  return path.join(env.CLAUDE_PLUGIN_DATA || path.join(tmpdir(), 'af-hook-state'), 'review-stop', `${safePart(session)}.json`);
}

function load(file: string): TurnState {
  try {
    if (!existsSync(file)) return { asked: [] };
    const v = JSON.parse(readFileSync(file, 'utf8')) as TurnState;
    return { start: typeof v?.start === 'string' ? v.start : undefined, asked: Array.isArray(v?.asked) ? v.asked.filter((t) => typeof t === 'string') : [] };
  } catch {
    return { asked: [] };
  }
}

function save(file: string, s: TurnState): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(s));
  } catch {
    // best-effort: without state the next Stop may ask once more
  }
}

function maxLevel(diff: string): { level: Level; reasons: string[]; paths: string[] } {
  const { parseDiff, levelOf } = reviewDiff();
  const files = parseDiff(diff).map(levelOf);
  const level = files.reduce<Level>((m, f) => (f.level > m ? f.level : m), 0);
  const top = files.filter((f) => f.level === level);
  return { level, reasons: [...new Set(top.flatMap((f) => f.reasons))].slice(0, 4), paths: top.map((f) => f.path) };
}

const minorDelta = (root: string, from: string, to: string): boolean => {
  if (from === to) return true;
  const d = diffTrees(root, from, to);
  const { parseDiff, levelOf } = reviewDiff();
  return d !== undefined && parseDiff(d).every((f) => levelOf(f).level < 2);
};

export const reviewStopText = (level: number, reasons: string[], paths: string[]): string => {
  const shown = paths.slice(0, 5).join(', ') + (paths.length > 5 ? `, … ${paths.length - 5} more` : '');
  return [
    `review: this turn left level ${level} changes (${reasons.join(', ')}; ${shown}) that have not passed review.`,
    'If the task is done: stage the files of this task (`git add <paths>`), run /af-core:review and act on its result before ending the turn.',
    'If the task is not finished yet, or the changes are not yours: say so to the user in one line and end the turn. This asks once per tree.',
  ].join('\n');
};

/** This session is a herdr worker (has a parent or `harness.role=worker`); outside herdr or when hc fails → false. */
export function workerSession(env: NodeJS.ProcessEnv): boolean {
  const id = herdrTerminal(env);
  const t = id ? terminalInfo(id, env) : undefined;
  return t ? isWorker(t) : false;
}

export function makeReviewStop(env: NodeJS.ProcessEnv = process.env, inWorker: () => boolean = () => workerSession(env)) {
  return (input: HookInput): HookOutcome => {
    const event = input.hook_event_name;
    if (typeof input.cwd !== 'string' || !input.cwd || typeof input.session_id !== 'string' || !input.session_id) return { kind: 'pass' };
    if (event !== 'Stop' && event !== 'UserPromptSubmit') return { kind: 'pass' };
    if (!loadHarnessConfig(env).review.gate) return { kind: 'pass' };
    const file = stateFile(input.session_id, env);
    const state = load(file);
    if (event === 'UserPromptSubmit') {
      const start = worktreeTree(input.cwd); // works from any subfolder; outside a repo → undefined
      save(file, { ...state, start });
      return { kind: 'pass' };
    }
    if (input.stop_hook_active === true) return { kind: 'pass' };
    const root = repoRoot(input.cwd);
    if (!root) return { kind: 'pass' };
    const tree = worktreeTree(root);
    if (!tree) return { kind: 'pass' };
    if (state.start === tree) return { kind: 'pass' }; // this turn changed nothing
    if (!headSha(root)) return { kind: 'pass' };
    try {
      reviewDiff();
      reviewRecord();
    } catch {
      return { kind: 'degrade', reason: 'review trigger: the review code could not be loaded', rule: 'internal-error' };
    }
    const diff = diffTrees(root, 'HEAD', tree);
    if (diff === undefined) return { kind: 'pass' };
    const { level, reasons, paths } = maxLevel(diff);
    if (level < 2) return { kind: 'pass' };
    if (state.asked.some((t) => minorDelta(root, t, tree))) return { kind: 'pass' };
    const branch = currentBranch(root) ?? 'detached';
    const { passedOrMinor, readRecord, recordPath } = reviewRecord();
    const record = readRecord(recordPath(root, branch, env), branch);
    if (!record || passedOrMinor(root, record, tree)) return { kind: 'pass' };
    if (inWorker()) return { kind: 'pass' };
    save(file, { start: tree, asked: [...state.asked, tree].slice(-5) });
    return { kind: 'block', reason: reviewStopText(level, reasons, paths) };
  };
}
