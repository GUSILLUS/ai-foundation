/**
 * Path helpers for the guard. Paths are compared as normalized forward-slash strings so the
 * same rules hold on Linux, macOS and Windows; Windows drive letters compare case-insensitively.
 */
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { configPath } from '../shared/harness-config.ts';
import { dataDir } from '../shared/project-registry.ts';

export interface PathContext {
  cwd: string;
  home: string;
  /** Claude account token files (ADR 0009): the `accounts` folder of the data dir and the files `accounts.tokens` names. */
  accountTokens?: { dir: string; files: string[] };
}

export function pathContext(cwd: string, env: NodeJS.ProcessEnv = process.env): PathContext {
  const ctx: PathContext = { cwd: norm(cwd), home: norm(env.HOME || env.USERPROFILE || homedir()) };
  ctx.accountTokens = { dir: norm(`${dataDir(env)}/accounts`), files: accountTokenFiles(env, ctx) };
  return ctx;
}

/** Token files named in harness.json `accounts.tokens`; none when the file or key is missing or invalid. Paths only, never contents. */
function accountTokenFiles(env: NodeJS.ProcessEnv, ctx: PathContext): string[] {
  try {
    const raw = JSON.parse(readFileSync(configPath(env), 'utf8').replace(/^\uFEFF/, '')) as { accounts?: { tokens?: unknown } };
    const tokens = raw.accounts?.tokens;
    if (typeof tokens !== 'object' || tokens === null) return [];
    return Object.values(tokens).filter((v): v is string => typeof v === 'string' && v !== '').map((v) => resolvePath(v, ctx));
  } catch {
    return [];
  }
}

/** Forward slashes, no duplicate or trailing slashes, `.` and `..` collapsed; drive letter in lower case. */
export function norm(p: string): string {
  let s = p.replace(/\\/g, '/');
  let prefix = '';
  const drive = /^([A-Za-z]):(\/|$)/.exec(s);
  if (drive) {
    prefix = `${drive[1]!.toLowerCase()}:`;
    s = s.slice(2);
  }
  const abs = s.startsWith('/');
  const parts: string[] = [];
  for (const part of s.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
      else if (!abs) parts.push('..');
      continue;
    }
    parts.push(part);
  }
  return prefix + (abs ? '/' : '') + parts.join('/') || (abs ? '/' : '.');
}

export const isAbsolute = (p: string) => /^([A-Za-z]:)?[\\/]/.test(p);

/** Resolves `~`, `~/x`, `$HOME/x` and relative paths against the context. */
export function resolvePath(p: string, ctx: PathContext): string {
  let s = p;
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = ctx.home + s.slice(1);
  else if (/^\$\{?HOME\}?([\\/]|$)/.test(s)) s = s.replace(/^\$\{?HOME\}?/, ctx.home);
  if (!isAbsolute(s)) s = `${ctx.cwd}/${s}`;
  return norm(s);
}

/** True if `p` is `dir` or lies inside it (both normalized). */
export function isInside(p: string, dir: string): boolean {
  const a = norm(p);
  const b = norm(dir);
  return a === b || a.startsWith(b.endsWith('/') ? b : `${b}/`);
}

/** Token and credential files in the home folder (relative to it). */
const HOME_CREDENTIALS = [
  '.aws/credentials',
  '.claude/.credentials.json',
  '.config/gh/hosts.yml',
  '.docker/config.json',
  '.kube/config',
  '.npmrc',
  '.pypirc',
  '.yarnrc.yml',
  '.config/gcloud/application_default_credentials.json',
  '.azure/accessTokens.json',
  '.azure/msal_token_cache.json',
  '.terraform.d/credentials.tfrc.json',
  '.config/hub',
];
/** Folders in the home folder that hold only keys and tokens. */
const HOME_CREDENTIAL_DIRS = ['.gnupg', '.password-store', '.config/gcloud/legacy_credentials', '.config/sops/age'];
const ENV_SAFE = new Set(['example', 'sample', 'template', 'dist', 'defaults']);
const KEY_EXT = /\.(pem|key|p12|pfx)$/i;

/** Which kind of secret file `resolved` is, or null. `resolved` — a normalized absolute path. */
export function secretKind(resolved: string, ctx: PathContext): string | null {
  const parts = resolved.split('/');
  const base = (parts[parts.length - 1] ?? '').toLowerCase();
  const parent = (parts[parts.length - 2] ?? '').toLowerCase();
  if (base === '.env' || base === '.envrc') return 'environment file';
  if (base.startsWith('.env.')) return ENV_SAFE.has(base.slice(5)) ? null : 'environment file';
  if (base.endsWith('.env') && base.length > 4) return 'environment file';
  if (parent === '.ssh' && base.startsWith('id_') && !base.endsWith('.pub')) return 'SSH private key';
  if (KEY_EXT.test(base)) return 'key or certificate';
  if (base === 'keys.txt' && (parent === 'age' || parent === '.age')) return 'age key file';
  if (isInside(resolved, `${ctx.home}/.config/ai-foundation/secrets`)) return 'AI Foundation secrets folder';
  if (base === '.git-credentials' || base === '.netrc' || base === '_netrc' || base === '.pgpass') return 'credentials file';
  if (/^\/proc\/[^/]+\/environ$/.test(resolved)) return 'process environment';
  if (ctx.accountTokens && (isInside(resolved, ctx.accountTokens.dir) || ctx.accountTokens.files.includes(resolved))) return 'Claude account token file';
  if (/\.(jks|keystore)$/i.test(base)) return 'key store';
  for (const f of HOME_CREDENTIALS) if (resolved === `${ctx.home}/${f}`) return 'credentials file';
  for (const d of HOME_CREDENTIAL_DIRS) if (isInside(resolved, `${ctx.home}/${d}`)) return 'credentials file';
  return null;
}

/** Folders a worker may write to besides its worktree (stage-3-plan §7, `worktree-scope`). */
export function scratchDirs(ctx: PathContext, env: NodeJS.ProcessEnv): string[] {
  const dirs = ['/tmp', norm(tmpdir()), `${ctx.home}/.claude/projects`];
  if (env.TMPDIR) dirs.push(norm(env.TMPDIR));
  return dirs;
}

/** A handoff file of any project in the data folder — the only part of it a worker may write (not the registry, config or knowledge). */
export function isHandoffPath(resolved: string, dataDir: string): boolean {
  const root = norm(dataDir);
  return isInside(resolved, root) && resolved.slice(root.length).split('/').includes('handoff');
}
