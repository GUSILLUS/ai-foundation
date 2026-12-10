// Generated from shared/review-record.ts by `npm run sync`. Do not edit — make changes in shared/review-record.ts.
/**
 * Review records (Stage 3 plan, step 2f): one JSON file per branch in the project's data folder
 * (`<project>/reviews/`, or `unregistered/<repo>/reviews/`), never in the repository. Paths of client code
 * stay inside the client's own folder. The commit gate reads `passed`; the review skill writes rounds.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Finding } from './finding.ts';
import { levelOf, parseDiff } from './review-diff.ts';
import { diffTrees } from './review-git.ts';
import { dataDir, findRepoRoot, projectDir, readRegistry, resolveProject } from './project-registry.ts';

export const MAX_ROUNDS = 3;

export type Verdict = 'open' | 'fixed' | 'false' | 'wontfix';

export interface RecordedFinding extends Finding {
  id: string;
  verdict: Verdict;
  /** Round in which the finding was given. */
  round: number;
  /** Why it is false or won't be fixed. */
  note?: string;
  /** Already written to the finding log. */
  logged?: boolean;
}

export interface Round {
  round: number;
  at: string;
  /** `staged` or `since <ref> (<sha>)`. */
  source: string;
  /** Tree the round looked at (`git write-tree` for staged changes). */
  tree?: string;
  level: number;
  passes: string[];
  /** HEAD when the round started: a commit starts a new review cycle with its own three rounds. */
  head?: string;
}

export interface ReviewRecord {
  version: 1;
  branch: string;
  rounds: Round[];
  findings: RecordedFinding[];
  /** Trees that passed review: the commit gate lets exactly these through. */
  passed: { tree: string; at: string; round: number; note?: string }[];
}

/** Data folder of the project the folder belongs to: the registry's, or `unregistered/<repo root>`. */
export function projectDataDir(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const reg = readRegistry(dataDir(env));
  if (reg.ok) {
    const res = resolveProject(cwd, reg.projects);
    if (res.kind === 'found') return projectDir(res.entry, env);
  }
  const root = findRepoRoot(cwd) ?? path.resolve(cwd);
  return path.join(dataDir(env), 'unregistered', root.replace(/[^a-zA-Z0-9]/g, '-').slice(-120));
}

const branchFile = (branch: string) => `${branch.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'detached'}.json`;

export function recordPath(cwd: string, branch: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(projectDataDir(cwd, env), 'reviews', branchFile(branch));
}

export function emptyRecord(branch: string): ReviewRecord {
  return { version: 1, branch, rounds: [], findings: [], passed: [] };
}

/** The record, a fresh one when there is none, or undefined when the file is unreadable. */
export function readRecord(file: string, branch: string): ReviewRecord | undefined {
  if (!existsSync(file)) return emptyRecord(branch);
  try {
    const r = JSON.parse(readFileSync(file, 'utf8')) as ReviewRecord;
    if (r?.version !== 1 || !Array.isArray(r.rounds) || !Array.isArray(r.findings) || !Array.isArray(r.passed)) return undefined;
    return r;
  } catch {
    return undefined;
  }
}

/** Atomic write (temp file + rename). */
export function writeRecord(file: string, record: ReviewRecord): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

export function treePassed(record: ReviewRecord, tree: string): boolean {
  return record.passed.some((p) => p.tree === tree);
}

/** Rounds of the current review cycle: the trailing rounds started on this HEAD. */
export function cycleRounds(record: ReviewRecord, head: string | undefined): Round[] {
  const out: Round[] = [];
  for (let i = record.rounds.length - 1; i >= 0; i--) {
    const r = record.rounds[i];
    if (!r || r.head !== head) break;
    out.unshift(r);
  }
  return out;
}

/**
 * The tree passed, or differs from a recently passed tree only by level 0–1 changes (docs, comments, tests added):
 * those need no new round (ADR 0003 levels 0–1 need no model).
 */
export function passedOrMinor(root: string, record: ReviewRecord, tree: string): boolean {
  if (treePassed(record, tree)) return true;
  for (const p of record.passed.slice(-3).reverse()) {
    const d = diffTrees(root, p.tree, tree);
    if (d === undefined) continue;
    if (parseDiff(d).every((f) => levelOf(f).level < 2)) return true;
  }
  return false;
}
