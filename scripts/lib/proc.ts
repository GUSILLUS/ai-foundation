import { spawnSync } from 'node:child_process';

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Launch error (e.g. the program was not found). */
  error?: Error;
}

export interface RunOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/**
 * Run a program with arguments. On Windows commands like `claude` are often `.cmd` shims
 * that do not run without a shell, so there we build the command line ourselves and pass it to the shell.
 * `node` (process.execPath) needs no shell on any OS.
 */
export function run(command: string, args: string[], opts: RunOptions): RunResult {
  const useShell = process.platform === 'win32' && command !== process.execPath;
  const common = {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    encoding: 'utf8' as const,
    timeout: opts.timeoutMs ?? 120_000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  };
  const r = useShell
    ? spawnSync([command, ...args].map(quoteWin).join(' '), { ...common, shell: true })
    : spawnSync(command, args, common);
  return {
    code: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    ...(r.error ? { error: r.error } : {}),
  };
}

function quoteWin(arg: string): string {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}
