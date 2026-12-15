// Generated from shared/notify.ts by `npm run sync`. Do not edit — make changes in shared/notify.ts.
/**
 * Desktop notification with sound for sessions the user is not watching (ADR 0008 T-item 7, pulled forward).
 *
 * Canonical source — shared/notify.ts; copies in plugins/<plugin>/lib/shared/ (npm run sync).
 *
 * - Opt-in per machine: `notify.enabled` in harness config (default off); each event group switchable.
 * - Platform: WSL and native Windows → `powershell.exe` Windows toast (WinRT, no modules; silent toast + the notify wav);
 *   macOS → `osascript` with a sound; Linux → `notify-send`, sound via `paplay` / `canberra-gtk-play`.
 *   A missing tool → silent skip.
 * - Inside herdr (`HC_TERMINAL_ID` or `HERDR_ENV`) herdr already beeps: toast without our sound.
 * - Same event + session within 60 s → one notification (a marker file's mtime).
 * - Fire-and-forget: a detached child, never awaited. Text is fixed by the caller's code — never prompt text,
 *   transcript content, tool input or secrets.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadHarnessConfig } from './harness-config.ts';

export type NotifyGroup = 'handoff' | 'attention' | 'stop';

export interface Notice {
  group: NotifyGroup;
  /** Short event label for the title and the dedupe key, e.g. `handoff saved`. */
  event: string;
  /** Fixed short text from our code. */
  body: string;
  session?: string;
  /** The session's folder: its basename names the project in the title. */
  cwd?: string;
}

export interface Command {
  cmd: string;
  args: string[];
}

export type NotifyResult = 'sent' | 'disabled' | 'duplicate' | 'unavailable' | 'failed';

export interface NotifyDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: number;
  /** Starts a detached child; throws on failure. Tests pass a stub. */
  start?: (c: Command, env: NodeJS.ProcessEnv) => void;
  /** Reads a file as text, or undefined (WSL detection). */
  readText?: (file: string) => string | undefined;
  /** True if the file exists (tool lookup). */
  exists?: (file: string) => boolean;
}

export const DEDUPE_MS = 60_000;
export const WSL_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
/** AppUserModelID of Windows PowerShell: registered on every Windows, so a toast shows without our own app id. */
const PS_APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';
const FREEDESKTOP_SOUND = '/usr/share/sounds/freedesktop/stereo/complete.oga';

const defaultReadText = (f: string) => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return undefined;
  }
};

export function isWsl(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, readText: (f: string) => string | undefined = defaultReadText): boolean {
  if (platform !== 'linux') return false;
  if (env.WSL_DISTRO_NAME) return true;
  return /microsoft/i.test(readText('/proc/version') ?? '');
}

export const inHerdr = (env: NodeJS.ProcessEnv) => Boolean(env.HC_TERMINAL_ID || env.HERDR_ENV);

/** First match of `name` on PATH (with PATHEXT on Windows), or undefined. */
export function which(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, exists: (f: string) => boolean = existsSync): string | undefined {
  const sep = platform === 'win32' ? ';' : ':';
  const exts = platform === 'win32' ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)] : [''];
  const dirs = (env.PATH ?? env.Path ?? '').split(sep).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const f = platform === 'win32' ? path.win32.join(dir, name + ext) : path.posix.join(dir, name + ext);
      if (exists(f)) return f;
    }
  }
  return undefined;
}

/** Every character outside a plain set becomes an XML numeric entity: safe inside XML and a PowerShell single-quoted string. */
export function xmlSafe(s: string): string {
  return [...s.replace(/[\u0000-\u001f\u007f]/g, ' ')].map((ch) => (/[A-Za-z0-9 .,:;!?()/_+=-]/.test(ch) ? ch : `&#${ch.codePointAt(0)};`)).join('');
}

/**
 * The PowerShell script that shows one toast. The toast itself is always silent: the toast sound of the
 * PowerShell app id can be muted with no per-app setting to fix it (heard nothing in the live test). With `sound`,
 * the script then plays the Windows notify wav through `Media.SoundPlayer` — after the toast, in try/catch,
 * skipped when the file is missing, so a sound failure never hides the toast.
 */
export function toastScript(title: string, body: string, sound: boolean): string {
  const xml = `<toast><visual><binding template="ToastGeneric"><text>${xmlSafe(title)}</text><text>${xmlSafe(body)}</text></binding></visual><audio silent="true"/></toast>`;
  const play = [
    "try { $w = Join-Path $env:SystemRoot 'Media\\Windows Notify System Generic.wav'; if (Test-Path -LiteralPath $w) { (New-Object Media.SoundPlayer $w).PlaySync() } } catch { }",
  ];
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
    '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
    `$x.LoadXml('${xml}')`,
    '$t = New-Object Windows.UI.Notifications.ToastNotification $x',
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${PS_APP_ID}').Show($t)`,
    ...(sound ? play : []),
  ].join('\n');
}

const encoded = (script: string) => Buffer.from(script, 'utf16le').toString('base64');

/** Commands that show the notification on this platform; empty when no tool is available. */
export function commandsFor(
  title: string,
  body: string,
  sound: boolean,
  deps: Pick<NotifyDeps, 'env' | 'platform' | 'readText' | 'exists'> = {},
): Command[] {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;
  if (platform === 'win32' || isWsl(env, platform, deps.readText)) {
    let ps = which('powershell.exe', env, platform, exists);
    if (!ps && platform === 'win32' && env.SystemRoot) ps = path.win32.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (!ps && platform !== 'win32') ps = WSL_POWERSHELL;
    if (!ps || !exists(ps)) return [];
    return [{ cmd: ps, args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded(toastScript(title, body, sound))] }];
  }
  if (platform === 'darwin') {
    const line = `display notification (item 2 of argv) with title (item 1 of argv)${sound ? ' sound name "Glass"' : ''}`;
    return [{ cmd: 'osascript', args: ['-e', 'on run argv', '-e', line, '-e', 'end run', title, body] }];
  }
  if (platform === 'linux') {
    const out: Command[] = [];
    const ns = which('notify-send', env, platform, exists);
    if (ns) out.push({ cmd: ns, args: ['--app-name=Claude Code', '--', title, body] });
    if (sound) {
      const pa = which('paplay', env, platform, exists);
      const cg = which('canberra-gtk-play', env, platform, exists);
      if (pa && exists(FREEDESKTOP_SOUND)) out.push({ cmd: pa, args: [FREEDESKTOP_SOUND] });
      else if (cg) out.push({ cmd: cg, args: ['-i', 'complete'] });
    }
    return out;
  }
  return [];
}

const safePart = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || '_';

/** True when the same event of the session was notified less than DEDUPE_MS ago; otherwise records it now. */
export function recentlyNotified(session: string | undefined, event: string, env: NodeJS.ProcessEnv, now: number): boolean {
  const root = path.join(env.CLAUDE_PLUGIN_DATA || path.join(tmpdir(), 'af-hook-state'), 'state');
  const file = path.join(root, safePart(session || 'no-session'), `notify-${safePart(event)}`);
  try {
    if (existsSync(file) && now - statSync(file).mtimeMs < DEDUPE_MS) return true;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '');
    return false;
  } catch {
    return false; // no state folder: notify rather than stay silent
  }
}

function startDetached(c: Command, env: NodeJS.ProcessEnv): void {
  const child = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.on('error', () => {}); // an async spawn error must not crash the hook
  child.unref();
}

export function titleFor(n: Notice): string {
  const project = n.cwd ? path.basename(path.resolve(n.cwd)) : '';
  return project ? `${project}: ${n.event}` : `Claude Code: ${n.event}`;
}

/** Shows one notification when config allows it. Never throws; `failed` only when starting the tool threw. */
export function notify(n: Notice, deps: NotifyDeps = {}): NotifyResult {
  try {
    const env = deps.env ?? process.env;
    const cfg = loadHarnessConfig(env).notify;
    if (!cfg.enabled || !cfg.events[n.group]) return 'disabled';
    const sound = cfg.sound && !inHerdr(env);
    const commands = commandsFor(titleFor(n), n.body, sound, deps);
    if (commands.length === 0) return 'unavailable';
    if (recentlyNotified(n.session, `${n.group}-${n.event}`, env, deps.now ?? Date.now())) return 'duplicate';
    const childEnv = { ...env };
    delete childEnv.HC_TERMINAL_ID;
    delete childEnv.HC_SCOPE;
    const start = deps.start ?? startDetached;
    for (const c of commands) start(c, childEnv);
    return 'sent';
  } catch {
    return 'failed';
  }
}
