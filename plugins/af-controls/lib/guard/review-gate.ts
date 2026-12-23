/**
 * `review-gate` (Stage 3 plan, step 2e; ADR 0006 §2): review runs before a commit in single-session work.
 * A `git commit` whose staged changes are ADR 0003 level ≥ 2 is denied until that exact tree passed review
 * (`/af-core:review` records it). Levels 0–1 pass. Any git or record failure degrades — never a block by error.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Level } from '../shared/review-diff.ts';
import { programName, REDIRECT_OPERATOR, splitRedirects } from './shell.ts';

// The review code is loaded only when a commit is checked: every other tool call would pay for it (latency, plan §6).
const require = createRequire(import.meta.url);

export interface GitCommit {
  /** `-C <dir>` resolved against the call's folder. */
  dir?: string;
  /** `-a`/`--all`, pathspecs, `--only`/`--include` or `--interactive`/`--patch`: commits changes that are not staged yet. */
  unstaged: boolean;
  dryRun: boolean;
}

const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
const COMMIT_VALUE_LONG = new Set([
  '--message', '--file', '--template', '--reuse-message', '--reedit-message', '--fixup', '--squash', '--author',
  '--date', '--trailer', '--cleanup', '--pathspec-from-file', '--gpg-sign', '--untracked-files',
]);
const COMMIT_VALUE_SHORT = new Set(['m', 'F', 'c', 'C', 't']);

/** `git -C <to>` from `from`. Under a Windows folder (a drive letter) Git Bash `/c/…` is `C:/…`. */
function changeDir(from: string, to: string): string {
  if (!/^[A-Za-z]:/.test(from)) return path.resolve(from, to);
  return path.win32.resolve(from, to.replace(/^\/([A-Za-z])(?=\/|$)/, (_, d: string) => `${d.toUpperCase()}:/`));
}

/** `git … commit …` → its options; anything else → null. */
export function parseGitCommit(words: string[], cwd: string): GitCommit | null {
  if (!words.length || programName(words[0] ?? '') !== 'git') return null;
  let i = 1;
  let dir: string | undefined;
  while (i < words.length && (words[i] ?? '').startsWith('-')) {
    const w = words[i] ?? '';
    if (w === '-C') dir = changeDir(dir ?? cwd, words[i + 1] ?? '.');
    if (GIT_VALUE_OPTS.has(w)) i += 2;
    else i += 1;
  }
  if (words[i] !== 'commit') return null;
  const out: GitCommit = { dir, unstaged: false, dryRun: false };
  for (let j = i + 1; j < words.length; j++) {
    const w = words[j] ?? '';
    if (w === '--') {
      if (splitRedirects(words.slice(j + 1)).plain.length) out.unstaged = true;
      break;
    }
    if (w.startsWith('--')) {
      const name = w.split('=')[0] ?? w;
      if (name === '--all' || name === '--only' || name === '--include' || name === '--interactive' || name === '--patch') out.unstaged = true;
      else if (name === '--dry-run') out.dryRun = true;
      else if (COMMIT_VALUE_LONG.has(name) && !w.includes('=') && name !== '--gpg-sign' && name !== '--untracked-files') j++;
      continue;
    }
    if (w.startsWith('-') && w.length > 1) {
      for (let k = 1; k < w.length; k++) {
        const ch = w[k] ?? '';
        if (ch === 'a' || ch === 'o' || ch === 'i' || ch === 'p') out.unstaged = true;
        if (COMMIT_VALUE_SHORT.has(ch)) {
          if (k === w.length - 1) j++;
          break;
        }
        if (ch === 'S' || ch === 'u') break; // optional value glued on
      }
      continue;
    }
    // a redirection (`2>&1`, `> log`) is not a pathspec; checked here, after option values such as `-m '>'` are taken
    const op = REDIRECT_OPERATOR.exec(w)?.[0];
    if (op) {
      if (op === w) j++; // the target is the next word
      continue;
    }
    out.unstaged = true; // a pathspec
  }
  return out;
}

export type GateResult = { deny: string } | { degrade: string } | null;

const maxLevel = (text: string): { level: Level; reasons: string[] } => {
  const { parseDiff, levelOf } = require('../shared/review-diff.ts') as typeof import('../shared/review-diff.ts');
  const files = parseDiff(text).map(levelOf);
  const level = files.reduce<Level>((m, f) => (f.level > m ? f.level : m), 0);
  const reasons = [...new Set(files.filter((f) => f.level === level).flatMap((f) => f.reasons))].slice(0, 4);
  return { level, reasons };
};

/** The gate for one parsed commit. */
export function checkCommit(commit: GitCommit, cwd: string, env: NodeJS.ProcessEnv): GateResult {
  if (commit.dryRun) return null;
  const { currentBranch, diffText, hasUnstaged, repoRoot, stagedTree } = require('../shared/review-git.ts') as typeof import('../shared/review-git.ts');
  const { passedOrMinor, readRecord, recordPath } = require('../shared/review-record.ts') as typeof import('../shared/review-record.ts');
  const root = repoRoot(commit.dir ?? cwd);
  if (!root) return null; // not a repository: git itself will refuse
  // The check runs before the command does: `git add x && git commit` still shows x as unmerged, and an unmerged
  // file has no staged diff or tree to grade. Committing as a separate command is checked like any other commit.
  const staged = diffText(root, { kind: 'staged' });
  if (staged !== undefined && /^\* Unmerged path /m.test(staged)) {
    return {
      deny: 'review-gate: the index has unresolved merge conflicts, and this check runs before the command does, so it cannot see what the commit would take. Resolve and `git add` first, then run `git commit` as a separate command — it is checked then.',
    };
  }
  if (commit.unstaged && hasUnstaged(root)) {
    const unstaged = diffText(root, { kind: 'base', ref: 'HEAD' });
    if (unstaged === undefined) return { degrade: 'review-gate: could not read the working tree diff' };
    const { level, reasons } = maxLevel(unstaged);
    if (level >= 2) {
      return {
        deny: `review-gate: this commit takes changes that are not staged (\`-a\`, paths or \`--patch\`), level ${level} (${reasons.join(', ')}). Stage them with \`git add\`, run /af-core:review, then \`git commit\` without \`-a\` or paths.`,
      };
    }
    return null;
  }
  if (staged === undefined) return { degrade: 'review-gate: could not read the staged diff' };
  const { level, reasons } = maxLevel(staged);
  if (level < 2) return null;
  const tree = stagedTree(root);
  if (!tree) return { degrade: 'review-gate: could not compute the staged tree' };
  const branch = currentBranch(root) ?? 'detached';
  const record = readRecord(recordPath(root, branch, env), branch);
  if (!record) return { degrade: 'review-gate: the review record is unreadable' };
  if (passedOrMinor(root, record, tree)) return null;
  return {
    deny: `review-gate: the staged changes are level ${level} (${reasons.join(', ')}) and have not passed review. Run /af-core:review — it reviews exactly what is staged and records the result — then commit again. Only the user can turn the gate off (review.gate in the AI Foundation config).`,
  };
}
