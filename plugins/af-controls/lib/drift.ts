/**
 * Git tree drift sensor (docs/stage-3-plan.md §5, ADR 0008 T2 / ADR 0007 G11).
 *
 * `Stop` stores a snapshot of the repo (top, HEAD, porcelain status) per session. The next
 * `UserPromptSubmit` compares it with the tree as it is now: if something changed between turns —
 * another session, a merge, the user's editor — the agent is told to re-read before editing.
 * In a worker worktree with uncommitted changes `Stop` also shows one line for the user per session.
 *
 * No repo, no snapshot or a git error → pass. Hook entry point — hooks/drift.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expandHome, loadHarnessConfig } from './shared/harness-config.ts';
import { once, runTool } from './shared/hook-runtime.ts';
import type { HookInput, HookOutcome } from './shared/hook-runtime.ts';

export interface Snapshot {
  top: string;
  /** Commit id, or '' in a repo without commits. */
  head: string;
  /** `git status --porcelain=v1` lines, sorted. */
  status: string[];
}

export const MAX_PATHS = 20;
export const DRIFT_TEXT = 'The git tree changed outside this session since your last turn. Re-read files before editing them.';

/** The repo state at `cwd`, or null outside a repo or on a git error. */
export function takeSnapshot(cwd: string, env: NodeJS.ProcessEnv = process.env): Snapshot | null {
  const top = runTool('git', ['rev-parse', '--show-toplevel'], { cwd, env });
  if (!top.ok) return null;
  const head = runTool('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd, env });
  const status = runTool('git', ['status', '--porcelain=v1', '--untracked-files=normal'], { cwd, env });
  if (!status.ok) return null;
  return {
    top: top.stdout.trim(),
    head: head.ok ? head.stdout.trim() : '',
    status: status.stdout.split('\n').filter((l) => l.length > 3).sort(),
  };
}

/** Path of a porcelain line; for a rename, the new path. */
export const statusPath = (line: string) => {
  const p = line.slice(3);
  const arrow = p.indexOf(' -> ');
  return arrow >= 0 ? p.slice(arrow + 4) : p;
};

/** Context text for a change between two snapshots of the same repo, or null when nothing changed. */
export function describeDrift(before: Snapshot, after: Snapshot): string | null {
  if (before.top !== after.top) return null;
  const lines: string[] = [];
  if (before.head !== after.head) lines.push(`HEAD moved: ${before.head.slice(0, 12) || '(none)'} → ${after.head.slice(0, 12) || '(none)'}`);
  const old = new Set(before.status);
  const now = new Set(after.status);
  const added = after.status.filter((l) => !old.has(l)).map(statusPath);
  const addedSet = new Set(added);
  const gone = before.status.filter((l) => !now.has(l)).map(statusPath).filter((p) => !addedSet.has(p));
  const paths = [...addedSet].concat(gone.map((p) => `${p} (reverted)`));
  if (lines.length === 0 && paths.length === 0) return null;
  const shown = paths.slice(0, MAX_PATHS);
  if (shown.length) {
    lines.push('Changed paths:');
    for (const p of shown) lines.push(`- ${p}`);
    if (paths.length > shown.length) lines.push(`- … and ${paths.length - shown.length} more`);
  }
  return `${DRIFT_TEXT}\n${lines.join('\n')}`;
}

const safePart = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || '_';

export function snapshotFile(session: string, env: NodeJS.ProcessEnv): string {
  return path.join(env.CLAUDE_PLUGIN_DATA || path.join(tmpdir(), 'af-hook-state'), 'drift', `${safePart(session)}.json`);
}

function load(file: string): Snapshot | null {
  try {
    if (!existsSync(file)) return null;
    const v = JSON.parse(readFileSync(file, 'utf8')) as Snapshot;
    return typeof v?.top === 'string' && typeof v.head === 'string' && Array.isArray(v.status) ? v : null;
  } catch {
    return null;
  }
}

function save(file: string, snap: Snapshot): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(snap));
  } catch {
    // best-effort: without a snapshot the next prompt simply passes
  }
}

/** The worktree root if `dir` lies in `<worktreeDir>/<repo>/<name>`, else null. */
export function workerWorktree(dir: string, worktreeDir: string): string | null {
  const rel = path.relative(path.resolve(worktreeDir), path.resolve(dir));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  return parts.length >= 2 ? path.join(path.resolve(worktreeDir), parts[0]!, parts[1]!) : null;
}

export function makeDriftHandler(env: NodeJS.ProcessEnv = process.env) {
  return (input: HookInput): HookOutcome => {
    const event = input.hook_event_name;
    if (event !== 'Stop' && event !== 'UserPromptSubmit') {
      return { kind: 'degrade', reason: `unexpected event ${String(event)}`, rule: 'unsupported-event' };
    }
    if (typeof input.cwd !== 'string' || !input.cwd) return { kind: 'degrade', reason: 'no cwd in input', rule: 'invalid-input' };
    if (typeof input.session_id !== 'string' || !input.session_id) return { kind: 'degrade', reason: 'no session_id in input', rule: 'invalid-input' };
    const file = snapshotFile(input.session_id, env);
    const snap = takeSnapshot(input.cwd, env);
    if (!snap) return { kind: 'pass' };

    if (event === 'Stop') {
      save(file, snap);
      const wt = workerWorktree(snap.top, expandHome(loadHarnessConfig(env).worktreeDir));
      if (wt && snap.status.length && once(input.session_id, 'drift-stranded', env)) {
        return { kind: 'context', text: '', notice: `uncommitted changes in worktree ${wt} (${snap.status.length} paths)` };
      }
      return { kind: 'pass' };
    }

    const before = load(file);
    if (!before) return { kind: 'pass' };
    save(file, snap);
    const text = describeDrift(before, snap);
    return text ? { kind: 'context', text } : { kind: 'pass' };
  };
}
