/**
 * `claude` launcher setup (ADR 0009): install and check the shim that picks the Claude account by folder.
 *
 * Install writes two files to `<data>/launcher/`: `claude-account.ts` (a copy of scripts/claude-account.ts) and
 * `claude`, a POSIX `sh` shim that runs it with `node`. Nothing goes to the plugin root. The PATH line for the shell
 * profile is shown, never written. The check stats the token files (exists, mode 0600, age) and never reads them.
 */
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { configFile, expandHome, findClaude, readAccountMap, SHIM_MARKER } from '../scripts/claude-account.ts';

export const LAUNCHER_SRC = path.join(import.meta.dirname, '..', 'scripts', 'claude-account.ts');
const DAY = 86_400_000;
/** `claude setup-token` makes a token valid for one year. */
export const TOKEN_DAYS = 365;

export function launcherDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.AF_DATA_DIR ?? path.join(homedir(), 'ai-foundation-data'), 'launcher');
}

/** The shim's path when it is installed and executable; herdr templates then name it instead of a bare `claude`. */
export function installedLauncher(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const file = path.join(launcherDir(env), 'claude');
  try {
    if (!statSync(file).isFile()) return undefined;
    accessSync(file, constants.X_OK);
    return file;
  } catch {
    return undefined;
  }
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The shim: `node` from PATH, else the one setup ran with; without node, the real `claude` with nothing changed. */
export function shimText(nodePath: string): string {
  return `#!/bin/sh
# ${SHIM_MARKER} (ADR 0009). Written by /af-core:setup; changes are overwritten.
# Picks the Claude account from the start folder (harness.json "accounts"), then runs the real claude.
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
for n in "$(command -v node 2>/dev/null)" ${shq(nodePath)}; do
  if [ -n "$n" ] && [ -x "$n" ]; then exec "$n" --no-warnings "$dir/claude-account.ts" "$@"; fi
done
echo "[af-core/claude-account] node not found; starting claude without the account map" >&2
IFS=:
for d in $PATH; do
  [ -n "$d" ] || continue
  [ "$(CDPATH= cd -- "$d" 2>/dev/null && pwd -P)" = "$dir" ] && continue
  if [ -f "$d/claude" ] && [ -x "$d/claude" ] && ! head -c 256 "$d/claude" | grep -q '${SHIM_MARKER}'; then exec "$d/claude" "$@"; fi
done
echo "[af-core/claude-account] the real claude was not found on PATH" >&2
exit 127
`;
}

export type FileStatus = 'ok' | 'missing' | 'differs';

export interface TokenCheck {
  account: string;
  file: string;
  status: 'ok' | 'missing' | 'not a file' | 'mode';
  /** Octal permission bits, e.g. `600`. */
  mode?: string;
  /** Day the file was last written (taken as the day the token was made) and the expiry one year later. */
  made?: string;
  expires?: string;
  daysLeft?: number;
}

export interface LauncherCheck {
  dir: string;
  files: FileStatus;
  /** `ok` — the first `claude` on PATH is this shim; `not-on-path` — the launcher folder is not on PATH; `after` — another `claude` comes first. */
  path: 'ok' | 'not-on-path' | 'after';
  firstClaude?: string;
  realClaude?: string;
  map: { status: 'ok' | 'missing' | 'invalid'; detail?: string; folders: Array<{ folder: string; account: string; problem?: string }> };
  tokens: TokenCheck[];
}

function fileStatus(file: string, wanted: string): FileStatus {
  if (!existsSync(file)) return 'missing';
  try {
    return readFileSync(file, 'utf8') === wanted ? 'ok' : 'differs';
  } catch {
    return 'differs';
  }
}

/** The first `claude` on PATH, whatever it is. */
function firstOnPath(pathVar: string): string | undefined {
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, 'claude');
    try {
      if (statSync(f).isFile()) return f;
    } catch {
      // not here
    }
  }
  return undefined;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function checkToken(account: string, file: string, now = Date.now()): TokenCheck {
  let st;
  try {
    st = statSync(file);
  } catch {
    return { account, file, status: 'missing' };
  }
  if (!st.isFile()) return { account, file, status: 'not a file' };
  const mode = (st.mode & 0o777).toString(8);
  const expiresMs = st.mtimeMs + TOKEN_DAYS * DAY;
  const base = { account, file, mode, made: day(st.mtimeMs), expires: day(expiresMs), daysLeft: Math.floor((expiresMs - now) / DAY) };
  return { ...base, status: process.platform !== 'win32' && (st.mode & 0o077) !== 0 ? 'mode' : 'ok' };
}

export function checkLauncher(env: NodeJS.ProcessEnv = process.env, opts: { nodePath?: string; src?: string; home?: string; now?: number } = {}): LauncherCheck {
  const dir = launcherDir(env);
  const home = opts.home ?? homedir();
  const src = readFileSync(opts.src ?? LAUNCHER_SRC, 'utf8');
  const a = fileStatus(path.join(dir, 'claude-account.ts'), src);
  const b = fileStatus(path.join(dir, 'claude'), shimText(opts.nodePath ?? process.execPath));
  const files: FileStatus = a === 'ok' && b === 'ok' ? 'ok' : a === 'missing' && b === 'missing' ? 'missing' : 'differs';

  const pathVar = env.PATH ?? '';
  const first = firstOnPath(pathVar);
  const onPath = pathVar.split(path.delimiter).some((d) => d && path.resolve(d) === path.resolve(dir));
  const pathState: LauncherCheck['path'] = first && path.dirname(path.resolve(first)) === path.resolve(dir) ? 'ok' : onPath ? 'after' : 'not-on-path';

  const read = readAccountMap(env);
  let map: LauncherCheck['map'];
  const tokens: TokenCheck[] = [];
  if ('error' in read) {
    map = { status: existsSync(configFile(env)) && !read.error.startsWith('no "accounts"') ? 'invalid' : 'missing', detail: read.error, folders: [] };
  } else {
    const folders = Object.entries(read.map.folders).map(([folder, account]) => ({
      folder,
      account,
      problem: read.map.tokens[account] === undefined ? `account "${account}" has no token file` : undefined,
    }));
    map = { status: folders.some((f) => f.problem) ? 'invalid' : 'ok', folders };
    for (const [account, file] of Object.entries(read.map.tokens)) tokens.push(checkToken(account, path.resolve(expandHome(file, home)), opts.now));
  }
  return { dir, files, path: pathState, firstClaude: first, realClaude: findClaude(pathVar, dir), map, tokens };
}

/** Writes the launcher copy and the shim. Returns the files written. */
export function installLauncher(env: NodeJS.ProcessEnv = process.env, opts: { nodePath?: string; src?: string } = {}): string[] {
  const dir = launcherDir(env);
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  const put = (name: string, text: string, mode: number) => {
    const file = path.join(dir, name);
    if (fileStatus(file, text) !== 'ok') {
      writeFileSync(file, text);
      written.push(name);
    }
    chmodSync(file, mode);
  };
  put('claude-account.ts', readFileSync(opts.src ?? LAUNCHER_SRC, 'utf8'), 0o644);
  put('claude', shimText(opts.nodePath ?? process.execPath), 0o755);
  return written;
}

export function formatLauncher(c: LauncherCheck, home: string = homedir()): string {
  const tilde = (p: string) => (p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p);
  const L: string[] = ['Claude account by folder (ADR 0009):', '', '| Item | Status | Detail |', '| --- | --- | --- |'];
  L.push(`| launcher files | ${c.files} | ${tilde(c.dir)}/claude, claude-account.ts |`);
  const pathDetail =
    c.path === 'ok' ? `first claude on PATH is the launcher; real one: ${c.realClaude ? tilde(c.realClaude) : 'not found'}` : c.path === 'after' ? `another claude comes first: ${c.firstClaude ? tilde(c.firstClaude) : '?'}` : 'launcher folder is not on PATH';
  L.push(`| PATH | ${c.path} | ${pathDetail} |`);
  L.push(`| map | ${c.map.status} | ${c.map.detail ? tilde(c.map.detail) : `${c.map.folders.length} folder rule(s), ${c.tokens.length} account(s)`} |`);
  for (const f of c.map.folders) L.push(`| folder \`${f.folder}\` | ${f.problem ? 'invalid' : 'ok'} | ${f.problem ?? `account ${f.account}`} |`);
  for (const t of c.tokens) {
    const detail =
      t.status === 'missing' || t.status === 'not a file'
        ? `${tilde(t.file)} — save it with the command in the setup skill`
        : `${tilde(t.file)}, mode ${t.mode}${t.status === 'mode' ? ' (run chmod 600)' : ''}, made ${t.made}, expires about ${t.expires} (${t.daysLeft} days)`;
    L.push(`| token \`${t.account}\` | ${t.status} | ${detail} |`);
  }
  const todo: string[] = [];
  if (c.files !== 'ok') todo.push('install or update the launcher files (`--install-launcher`)');
  if (c.path !== 'ok') todo.push(`put the launcher first on PATH: add \`export PATH="${tilde(c.dir).replace(/^~/, '$HOME')}:$PATH"\` at the end of the shell profile, then open a new shell`);
  if (c.map.status !== 'ok') todo.push('add or fix the `accounts` key in harness.json');
  for (const t of c.tokens) if (t.status !== 'ok') todo.push(t.status === 'mode' ? `chmod 600 ${tilde(t.file)}` : `save the "${t.account}" token`);
  for (const t of c.tokens) if (t.status === 'ok' && t.daysLeft !== undefined && t.daysLeft < 30) todo.push(`renew the "${t.account}" token (${t.daysLeft} days left)`);
  L.push('', todo.length ? `To do: ${todo.join('; ')}.` : 'The launcher is in place.');
  return L.join('\n') + '\n';
}
