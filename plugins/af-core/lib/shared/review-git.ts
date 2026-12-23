// Generated from shared/review-git.ts by `npm run sync`. Do not edit — make changes in shared/review-git.ts.
/**
 * Git side of review (Stage 3 plan, step 2): which diff to review and the tree it describes.
 * Every call fails soft: undefined instead of a throw.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

function git(cwd: string, args: string[], timeoutMs = 5000, extraEnv: NodeJS.ProcessEnv = {}): string | undefined {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...extraEnv };
  delete env.HC_TERMINAL_ID;
  delete env.HC_SCOPE;
  try {
    return execFileSync('git', args, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
  } catch {
    return undefined;
  }
}

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '-M', '-U3', '--src-prefix=a/', '--dst-prefix=b/'];

export type DiffSource = { kind: 'staged' } | { kind: 'base'; ref: string };

/** `git diff` for the source: staged changes, or everything since `ref` up to the working tree. */
export function diffText(cwd: string, src: DiffSource): string | undefined {
  return src.kind === 'staged' ? git(cwd, ['diff', '--cached', ...DIFF_FLAGS], 15000) : git(cwd, ['diff', ...DIFF_FLAGS, src.ref], 15000);
}

/** Whole content of a file as `diffText` saw it: the staged version, or the working tree for a base diff. `cwd` is the repository root. */
export function fileContent(cwd: string, src: DiffSource, file: string): string | undefined {
  if (src.kind === 'staged') return git(cwd, ['show', `:0:${file}`]);
  try {
    return readFileSync(path.join(cwd, file), 'utf8');
  } catch {
    return undefined;
  }
}

/** Tracked changes not staged yet; true when git fails, so callers stay careful. */
export function hasUnstaged(cwd: string): boolean {
  const out = git(cwd, ['diff', '--name-only']);
  return out === undefined || out.trim() !== '';
}

export function hasStaged(cwd: string): boolean {
  const out = git(cwd, ['diff', '--cached', '--name-only']);
  return !!out && out.trim() !== '';
}

/** The default branch: origin's HEAD, else `main`, else `master`. */
export function defaultBranch(cwd: string): string | undefined {
  const sym = git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])?.trim();
  if (sym) return sym;
  for (const b of ['main', 'master']) if (git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])) return b;
  return undefined;
}

export function mergeBase(cwd: string, ref: string): string | undefined {
  return git(cwd, ['merge-base', 'HEAD', ref])?.trim() || undefined;
}

/** The tree the index would commit — the key a review record is stored under. */
export function stagedTree(cwd: string): string | undefined {
  return git(cwd, ['write-tree'])?.trim() || undefined;
}

/**
 * The tree `git add -A` would stage: tracked changes and untracked files that are not ignored. Built in a copy
 * of the index, so the real index is untouched; equals `stagedTree` once everything is staged. The copy keeps
 * the index's mtime, so a racily clean file is re-hashed and the tree always reflects real content.
 */
export function worktreeTree(cwd: string): string | undefined {
  const indexRel = git(cwd, ['rev-parse', '--git-path', 'index'])?.trim();
  if (!indexRel) return undefined;
  const index = path.resolve(cwd, indexRel);
  let dir: string | undefined;
  try {
    dir = mkdtempSync(path.join(tmpdir(), 'af-tree-'));
    const tmp = path.join(dir, 'index');
    if (existsSync(index)) {
      copyFileSync(index, tmp);
      // Keep git's racy-git check alive: an entry is re-hashed when its mtime is not older than the index file's.
      // A fresh copy is newer than every entry, so a same-size rewrite in the tick of the last index write would
      // keep its stale stat and the tree would not change. The mtime is floored to whole seconds: never later than
      // the original, so at worst a few more entries are re-hashed.
      const mtime = Math.floor(statSync(index).mtimeMs / 1000);
      utimesSync(tmp, mtime, mtime);
    }
    const env = { GIT_INDEX_FILE: tmp };
    if (git(cwd, ['add', '-A'], 5000, env) === undefined) return undefined;
    return git(cwd, ['write-tree'], 5000, env)?.trim() || undefined;
  } catch {
    return undefined;
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

export function currentBranch(cwd: string): string | undefined {
  return git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])?.trim() || undefined;
}

/** New files whose name stem no other tracked file mentions (residue check, G4). At most `limit` lookups. */
export function unreferencedFiles(cwd: string, paths: string[], limit = 20): string[] {
  const out: string[] = [];
  for (const p of paths.slice(0, limit)) {
    const stem = (p.split('/').pop() ?? p).replace(/\.[^.]+$/, '').replace(/\.(test|spec)$/, '');
    if (stem.length < 3) continue;
    const r = spawnSync('git', ['grep', '-l', '-F', '-I', '--untracked', '-e', stem, '--', '.'], {
      cwd,
      encoding: 'utf8',
      timeout: 8000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    if (r.status === 1) {
      out.push(p); // no match anywhere, not even the file itself (stem not in its own text)
      continue;
    }
    if (r.status !== 0) continue; // timeout or error: say nothing
    const hits = r.stdout;
    const others = hits.split('\n').filter((h) => h && h !== p);
    if (others.length === 0) out.push(p);
  }
  return out;
}

export function headSha(cwd: string): string | undefined {
  return git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])?.trim() || undefined;
}

/** `git diff` between two trees or commits. */
export function diffTrees(cwd: string, from: string, to: string): string | undefined {
  return git(cwd, ['diff', ...DIFF_FLAGS, from, to], 15000);
}

export function repoRoot(cwd: string): string | undefined {
  return git(cwd, ['rev-parse', '--show-toplevel'])?.trim() || undefined;
}
