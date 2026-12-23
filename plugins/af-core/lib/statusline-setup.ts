/**
 * Status line setup: install and check the `statusLine` entry of the user's settings.json.
 *
 * Install copies `scripts/statusline.ts` and its sibling `scripts/claude-account.ts` to `<data>/statusline/` (a plugin
 * update never moves that path) and points `statusLine.command` at the copy. A `statusLine` the user set to something
 * else is never replaced without the explicit `replace` choice. Only that one key of settings.json is read or written.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const STATUSLINE_FILES = ['statusline.ts', 'claude-account.ts'] as const;
const SRC_DIR = path.join(import.meta.dirname, '..', 'scripts');

export type StatuslineStatus = 'ok' | 'missing' | 'differs';

export interface StatuslineState {
  /** The settings.json entry. `differs`: a statusLine that is not ours (or ours with another path). */
  setting: StatuslineStatus;
  /** The user's current command (or a description when it is not a command); null when not set. */
  current: string | null;
  command: string;
  /** The two copies in the statusline folder. */
  files: StatuslineStatus;
  dir: string;
}

export function statuslineDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.AF_DATA_DIR ?? path.join(homedir(), 'ai-foundation-data'), 'statusline');
}

export function statuslineCommand(env: NodeJS.ProcessEnv = process.env): string {
  return `node "${path.join(statuslineDir(env), 'statusline.ts').replace(/\\/g, '/')}"`;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function readSettings(file: string): Record<string, unknown> | undefined {
  try {
    const p = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return isObj(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

function fileStatus(): (dir: string, src: string) => StatuslineStatus {
  return (dir, src) => {
    let missing = 0;
    let same = 0;
    for (const name of STATUSLINE_FILES) {
      const dest = path.join(dir, name);
      if (!existsSync(dest)) {
        missing++;
        continue;
      }
      try {
        if (readFileSync(dest, 'utf8') === readFileSync(path.join(src, name), 'utf8')) same++;
      } catch {
        // counts as different
      }
    }
    return same === STATUSLINE_FILES.length ? 'ok' : missing === STATUSLINE_FILES.length ? 'missing' : 'differs';
  };
}

/** A command can be long or odd; the table shows at most this much of it. */
const SHOWN = 110;

export function checkStatusline(file: string, env: NodeJS.ProcessEnv = process.env, src: string = SRC_DIR): StatuslineState {
  const command = statuslineCommand(env);
  const dir = statuslineDir(env);
  const settings = existsSync(file) ? (readSettings(file) ?? {}) : {};
  const raw = settings.statusLine;
  let setting: StatuslineStatus;
  let current: string | null = null;
  if (raw === undefined) setting = 'missing';
  else {
    const cmd = isObj(raw) && raw.type === 'command' && typeof raw.command === 'string' ? raw.command : undefined;
    current = cmd !== undefined ? (cmd.length > SHOWN ? cmd.slice(0, SHOWN) + '…' : cmd) : '(not a command entry)';
    setting = cmd === command ? 'ok' : 'differs';
  }
  return { setting, current, command, files: fileStatus()(dir, src), dir };
}

/** Writes the two copies; returns the names written. */
export function installStatuslineFiles(env: NodeJS.ProcessEnv = process.env, src: string = SRC_DIR): string[] {
  const dir = statuslineDir(env);
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  for (const name of STATUSLINE_FILES) {
    const text = readFileSync(path.join(src, name), 'utf8');
    const dest = path.join(dir, name);
    let same = false;
    try {
      same = readFileSync(dest, 'utf8') === text;
    } catch {
      // not there yet
    }
    if (!same) {
      writeFileSync(dest, text);
      written.push(name);
    }
    chmodSync(dest, 0o644);
  }
  return written;
}

/** The `statusLine` value setup writes. */
export function statuslineValue(env: NodeJS.ProcessEnv = process.env): { type: 'command'; command: string } {
  return { type: 'command', command: statuslineCommand(env) };
}

export function formatStatusline(s: StatuslineState, tilde: (p: string) => string = (p) => p): string {
  const L = ['Status line:', '', '| Item | Status | Current | Recommended |', '| --- | --- | --- | --- |'];
  L.push(`| \`statusLine\` | ${s.setting} | ${s.current ?? '—'} | \`${tilde(s.command)}\` |`);
  L.push(`| copies in \`${tilde(s.dir)}\` | ${s.files} | — | ${STATUSLINE_FILES.join(', ')} |`);
  if (s.setting === 'differs')
    L.push('', 'Your `statusLine` is something else. `--apply` leaves it alone; `--apply --replace-statusline` replaces it (a backup `settings.json.bak` is made).');
  return L.join('\n') + '\n';
}
