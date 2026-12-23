#!/usr/bin/env node
/**
 * AI Foundation `claude` launcher (ADR 0009): picks the Claude account from the folder a session starts in.
 *
 * `<data>/config/harness.json`, key `accounts`:
 *   { "tokens": { "personal": "~/ai-foundation-data/accounts/personal.token" }, "folders": { "~/pet": "personal" } }
 * The longest folder rule that contains the start folder wins (path boundaries respected: `~/pet` does not match
 * `~/petx`). When the start folder matches no rule and lies in a linked git worktree (its `.git` is a file
 * `gitdir: <main>/.git/worktrees/<name>`, as herdr workers under `~/.herdr/worktrees/` have), the main checkout
 * `<main>` is matched instead. A match puts that account's token into `CLAUDE_CODE_OAUTH_TOKEN`; no match removes an
 * inherited one, so the stored `/login` login is used. Then the real `claude` — the first one on PATH outside this launcher's
 * folder — replaces this process (`process.execve`; a child process where that is missing) with the same
 * arguments, stdio and exit code.
 *
 * The token is never printed: notes name the account and the file only. A missing or invalid map starts `claude`
 * with the environment unchanged; a matched account whose token entry or file is missing, unreadable or empty
 * removes an inherited token (it may belong to another account), so the stored login is used. Each prints one line
 * on stderr (principle 6).
 *
 * Self-contained (node: imports only): `af-core:setup` copies this file next to its `claude` shim, so a plugin
 * update never moves the path the shim runs.
 */
import { spawn } from 'node:child_process';
import { accessSync, constants, openSync, readFileSync, readSync, closeSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const TOKEN_VAR = 'CLAUDE_CODE_OAUTH_TOKEN';
/** First-line marker of the shim setup writes; a `claude` carrying it is never taken for the real one. */
export const SHIM_MARKER = 'AI Foundation claude launcher';
const NOTE = '[af-core/claude-account]';

export interface AccountMap {
  tokens: Record<string, string>;
  folders: Record<string, string>;
}

export function dataDir(env: NodeJS.ProcessEnv): string {
  return env.AF_DATA_DIR ?? path.join(homedir(), 'ai-foundation-data');
}

export function configFile(env: NodeJS.ProcessEnv): string {
  return path.join(dataDir(env), 'config', 'harness.json');
}

/** `~` or `~/…` → the home folder; other paths unchanged. */
export function expandHome(p: string, home: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(home, p.slice(2));
  return p;
}

const isStringMap = (v: unknown): v is Record<string, string> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string' && x.trim() !== '');

/** The `accounts` map of harness.json, or why it cannot be used. */
export function readAccountMap(env: NodeJS.ProcessEnv): { map: AccountMap } | { error: string } {
  const file = configFile(env);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    return { error: `${(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'no' : 'unreadable'} ${file}` };
  }
  const acc = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).accounts : undefined;
  if (acc === undefined) return { error: `no "accounts" key in ${file}` };
  const a = acc as Record<string, unknown>;
  if (typeof acc !== 'object' || acc === null || !isStringMap(a.tokens) || !isStringMap(a.folders))
    return { error: `"accounts" in ${file} is not { tokens: {name: file}, folders: {folder: name} }` };
  return { map: { tokens: a.tokens, folders: a.folders } };
}

const trimSep = (p: string) => (p.length > 1 ? p.replace(/[\\/]+$/, '') : p);

function realOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** True if `dir` is `folder` or lies inside it. Case-insensitive on Windows. */
export function within(dir: string, folder: string, platform: NodeJS.Platform = process.platform): boolean {
  const f = (s: string) => (platform === 'win32' ? s.toLowerCase() : s);
  const d = f(path.resolve(dir));
  const r = f(trimSep(path.resolve(folder)));
  return d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** The folder rule with the longest matching folder; a rule is compared as written and as its real path. */
export function matchFolder(cwd: string, folders: Record<string, string>, home: string): { folder: string; account: string } | undefined {
  let best: { folder: string; account: string; len: number } | undefined;
  for (const [folder, account] of Object.entries(folders)) {
    const abs = path.resolve(expandHome(folder, home));
    for (const cand of new Set([abs, realOr(abs)])) {
      const len = trimSep(cand).length;
      if (within(cwd, cand) && (!best || len > best.len)) best = { folder, account, len };
    }
  }
  return best && { folder: best.folder, account: best.account };
}

/**
 * The main checkout of the linked git worktree `dir` lies in, or undefined: walks up to the first `.git`; only a
 * `.git` file pointing into `<main>/.git/worktrees/<name>` yields `<main>`. Reads the file, never spawns git.
 */
export function mainCheckout(dir: string): string | undefined {
  let d = path.resolve(dir);
  for (;;) {
    const dotGit = path.join(d, '.git');
    let st;
    try {
      st = statSync(dotGit);
    } catch {
      st = undefined;
    }
    if (st) {
      if (!st.isFile()) return undefined;
      let text: string;
      try {
        text = readFileSync(dotGit, 'utf8');
      } catch {
        return undefined;
      }
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
      if (!m) return undefined;
      const gitdir = trimSep(path.resolve(d, m[1]!));
      const w = /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(gitdir);
      return w && w[1] ? w[1] : undefined;
    }
    const up = path.dirname(d);
    if (up === d) return undefined;
    d = up;
  }
}

/** The environment for the real `claude`, plus a note when something degraded. Never includes the token in the note. */
export function launchEnv(cwd: string, env: NodeJS.ProcessEnv, home: string): { env: NodeJS.ProcessEnv; note?: string; account?: string } {
  const read = readAccountMap(env);
  if ('error' in read) return { env, note: `account map not used (${read.error}); starting claude unchanged` };
  // A linked worktree follows its main checkout's rule first, so a broad rule (`~`) cannot override a narrower one on the main checkout.
  const main = mainCheckout(cwd);
  const hit = (main && matchFolder(main, read.map.folders, home)) || matchFolder(cwd, read.map.folders, home);
  const out: NodeJS.ProcessEnv = { ...env };
  delete out[TOKEN_VAR];
  if (!hit) return { env: out };
  const stored = 'starting claude with the stored login';
  const rel = read.map.tokens[hit.account];
  if (rel === undefined) return { env: out, note: `folder ${hit.folder} names account "${hit.account}", which has no token file in "accounts.tokens"; ${stored}` };
  const file = path.resolve(expandHome(rel, home));
  let token: string;
  try {
    token = readFileSync(file, 'utf8').trim();
  } catch (e) {
    return { env: out, note: `account "${hit.account}": token file ${file} is ${(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'}; ${stored}` };
  }
  if (!token || /[\r\n\0]/.test(token)) return { env: out, note: `account "${hit.account}": token file ${file} is empty or not one line; ${stored}` };
  out[TOKEN_VAR] = token;
  return { env: out, account: hit.account };
}

function isExecutable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isShim(file: string): boolean {
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(256);
      const n = readSync(fd, buf, 0, 256, 0);
      return buf.subarray(0, n).toString('latin1').includes(SHIM_MARKER);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** The real `claude`: the first executable one on PATH outside `selfDir`, never a launcher shim. */
export function findClaude(pathVar: string, selfDir: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const self = realOr(selfDir);
  const names = platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir || realOr(dir) === self) continue;
    for (const name of names) {
      const file = path.join(dir, name);
      if (isExecutable(file) && path.dirname(realOr(file)) !== self && !isShim(file)) return file;
    }
  }
  return undefined;
}

function main(): void {
  const args = process.argv.slice(2);
  const { env, note } = launchEnv(process.cwd(), process.env, homedir());
  if (note) process.stderr.write(`${NOTE} ${note}\n`);
  const real = findClaude(process.env.PATH ?? '', import.meta.dirname);
  if (!real) {
    process.stderr.write(`${NOTE} the real claude was not found on PATH outside ${import.meta.dirname}\n`);
    process.exit(127);
  }
  const execve = (process as { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => never }).execve;
  if (typeof execve === 'function' && process.platform !== 'win32') {
    // argv[0] stays `claude`: the af-handoff relay rebuilds a restart from this process's cmdline.
    execve.call(process, real, ['claude', ...args], env);
  }
  const child = spawn(real, args, { stdio: 'inherit', env, argv0: 'claude', shell: process.platform === 'win32' && real.endsWith('.cmd') });
  // The terminal sends Ctrl+C / Ctrl+\ to the whole group; the child handles them. Others are passed on.
  for (const sig of ['SIGINT', 'SIGQUIT'] as const) process.on(sig, () => {});
  for (const sig of ['SIGTERM', 'SIGHUP'] as const) process.on(sig, () => child.kill(sig));
  child.on('error', (e) => {
    process.stderr.write(`${NOTE} could not start ${real}: ${e.message}\n`);
    process.exit(127);
  });
  child.on('exit', (code, signal) => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
    }
    process.exit(code ?? 1);
  });
}

const entry = process.argv[1];
if (entry && realOr(path.resolve(entry)) === realOr(import.meta.filename)) main();
