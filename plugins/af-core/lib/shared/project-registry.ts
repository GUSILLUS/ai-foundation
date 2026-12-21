// Generated from shared/project-registry.ts by `npm run sync`. Do not edit — make changes in shared/project-registry.ts.
/**
 * AI Foundation project registry (ADR 0004): who owns a folder — by git remote, falling back to the path.
 * Canonical source — shared/project-registry.ts; copies in plugins/<plugin>/lib/shared/ (npm run sync).
 *
 * Reads files only: git is not run, no network. Guessing a project by folder name is not allowed
 * (principle 8, client isolation).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.AF_DATA_DIR ?? path.join(homedir(), 'ai-foundation-data');
}

// ---------- git remote ----------

/** Folder with `.git` (a directory or a worktree file) from `start` upwards. */
export function findGitDir(start: string): string | undefined {
  let dir = path.resolve(start);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    if (existsSync(dotGit)) {
      if (statSync(dotGit).isDirectory()) return dotGit;
      // worktree or submodule: a file `gitdir: <path>`
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
      if (m?.[1]) return path.resolve(dir, m[1].trim());
      return undefined;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Working copy root (folder with `.git` — a directory or a worktree file) from `start` upwards. */
export function findRepoRoot(start: string): string | undefined {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * The main checkout of the repository `start` is in, read from `.git` and `commondir` without running git: a linked
 * worktree gives the main checkout's root. Anything else — the main checkout, a submodule, a worktree of a bare or
 * separate git directory — gives its own root; a folder outside git gives undefined.
 */
export function findMainCheckout(start: string): string | undefined {
  const root = findRepoRoot(start);
  if (!root) return undefined;
  const gitDir = findGitDir(root);
  if (!gitDir || !existsSync(path.join(gitDir, 'commondir'))) return root;
  const common = path.resolve(gitDir, readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
  const linked = path.basename(common) === '.git' && path.dirname(gitDir) === path.join(common, 'worktrees');
  return linked ? path.dirname(common) : root;
}

/** Repository config: for a worktree — the shared one (`commondir`). */
export function gitConfigPath(gitDir: string): string {
  const common = path.join(gitDir, 'commondir');
  if (existsSync(common)) return path.join(path.resolve(gitDir, readFileSync(common, 'utf8').trim()), 'config');
  return path.join(gitDir, 'config');
}

/** URLs of all remotes from git config (origin first). */
export function readRemotes(configText: string): string[] {
  const out: Array<{ name: string; url: string }> = [];
  let current: string | undefined;
  for (const raw of configText.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[remote\s+"([^"]+)"\]$/.exec(line);
    if (section) {
      current = section[1];
      continue;
    }
    if (line.startsWith('[')) {
      current = undefined;
      continue;
    }
    const url = /^url\s*=\s*(.+)$/.exec(line);
    if (current && url?.[1]) out.push({ name: current, url: url[1].trim() });
  }
  return out.sort((a, b) => Number(b.name === 'origin') - Number(a.name === 'origin')).map((r) => r.url);
}

/** `git@github.com:Acme/Portal.git`, `https://user@github.com/acme/portal` → `github.com/acme/portal`. */
export function normalizeRemote(url: string): string {
  let u = url.trim();
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(u); // scp-like ssh
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `${scp[1]}/${scp[2]}`;
  u = u
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^[^@/]+@/, '')
    .replace(/:\d+\//, '/')
    .replace(/\.git\/?$/i, '')
    .replace(/\/+$/, '');
  return u.toLowerCase();
}

/** Path for comparison: forward slashes, no trailing slash; case-insensitive on Windows. */
export function normalizePath(p: string, platform: NodeJS.Platform = process.platform): string {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? s.toLowerCase() : s;
}

// ---------- registry ----------

export interface ProjectEntry {
  client: string;
  project: string;
  remotes: string[];
  paths: string[];
}

export type RegistryRead =
  | { ok: true; projects: ProjectEntry[] }
  | { ok: false; missing: true }
  | { ok: false; missing: false; error: string };

export function readRegistry(dir: string): RegistryRead {
  const file = path.join(dir, 'projects.json');
  if (!existsSync(file)) return { ok: false, missing: true };
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return { ok: false, missing: false, error: 'projects.json is not valid JSON' };
  }
  const list = (data as { projects?: unknown })?.projects;
  if (!Array.isArray(list)) return { ok: false, missing: false, error: 'projects.json: no projects array' };
  const projects: ProjectEntry[] = [];
  for (const [i, raw] of list.entries()) {
    const e = raw as Partial<Record<keyof ProjectEntry, unknown>>;
    if (typeof e?.client !== 'string' || !SLUG.test(e.client) || typeof e.project !== 'string' || !SLUG.test(e.project)) {
      return { ok: false, missing: false, error: `projects.json: entry ${i + 1} — client and project must be slugs (a-z, 0-9, -, _)` };
    }
    // A single string instead of an array is accepted too: PowerShell 5.1 ConvertTo-Json collapses a one-element array.
    const strings = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [];
    projects.push({ client: e.client, project: e.project, remotes: strings(e.remotes).map(normalizeRemote), paths: strings(e.paths) });
  }
  return { ok: true, projects };
}

export type Resolution =
  | { kind: 'found'; entry: ProjectEntry; by: 'remote' | 'path' }
  | { kind: 'unknown' }
  | { kind: 'ambiguous' };

/** Project for a folder: by remote first, then by the longest registered path. */
export function resolveProject(cwd: string, projects: ProjectEntry[]): Resolution {
  const gitDir = findGitDir(cwd);
  if (gitDir) {
    const config = gitConfigPath(gitDir);
    const remotes = existsSync(config) ? readRemotes(readFileSync(config, 'utf8')).map(normalizeRemote) : [];
    for (const remote of remotes) {
      const hits = projects.filter((p) => p.remotes.includes(remote));
      if (hits.length > 1) return { kind: 'ambiguous' };
      if (hits[0]) return { kind: 'found', entry: hits[0], by: 'remote' };
    }
  }
  const here = normalizePath(path.resolve(cwd));
  let best: { entry: ProjectEntry; len: number } | undefined;
  let tie = false;
  for (const entry of projects) {
    for (const p of entry.paths) {
      const base = normalizePath(p);
      if (here === base || here.startsWith(base + '/')) {
        if (!best || base.length > best.len) {
          best = { entry, len: base.length };
          tie = false;
        } else if (base.length === best.len && best.entry !== entry) tie = true;
      }
    }
  }
  if (tie) return { kind: 'ambiguous' };
  return best ? { kind: 'found', entry: best.entry, by: 'path' } : { kind: 'unknown' };
}

/** Data folder of an unregistered repository or folder: `unregistered/<root path with non-alphanumerics as dashes>`. */
export function unregisteredDir(root: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(dataDir(env), 'unregistered', path.resolve(root).replace(/[^a-zA-Z0-9]/g, '-').slice(-120));
}

/** Project data folder: `<data>/projects/<client>/<project>`. */
export function projectDir(entry: Pick<ProjectEntry, 'client' | 'project'>, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(dataDir(env), 'projects', entry.client, entry.project);
}

export interface ProjectData {
  dir: string;
  /** The registry entry; undefined for an unregistered folder. */
  entry?: ProjectEntry;
  /** Root of the linked worktree `cwd` is in: it shares `dir` with the main checkout unless `own`. */
  worktree?: string;
  /** `dir` is the worktree's own folder from before worktrees shared the main checkout's. */
  own?: boolean;
}

/**
 * The data folder of the folder `cwd` is in: the registered project's (by `cwd`, else by its main checkout), else
 * `unregistered/<main checkout>`. A linked worktree whose own `unregistered/` folder already holds `area` keeps it,
 * so what was written there before is still found while the worktree is in use.
 */
export function projectData(cwd: string, env: NodeJS.ProcessEnv = process.env, area?: 'handoff' | 'reviews'): ProjectData {
  const root = findRepoRoot(cwd) ?? path.resolve(cwd);
  const main = findMainCheckout(cwd) ?? root;
  const worktree = main === root ? undefined : root;
  const reg = readRegistry(dataDir(env));
  if (reg.ok) {
    let res = resolveProject(cwd, reg.projects);
    if (res.kind === 'unknown' && worktree) res = resolveProject(main, reg.projects);
    if (res.kind === 'found') return { dir: projectDir(res.entry, env), entry: res.entry, worktree };
  }
  if (worktree && area) {
    const own = unregisteredDir(worktree, env);
    if (existsSync(path.join(own, area))) return { dir: own, worktree, own: true };
  }
  return { dir: unregisteredDir(main, env), worktree };
}
