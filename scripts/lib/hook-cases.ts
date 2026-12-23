/**
 * Decision-case corpus runner (stage-3-plan §7, "Case corpus"; ADR 0008 T4).
 *
 * A corpus is a JSONL file, one case per line:
 *   {"name":"…","stdin":{…}|"raw text","expect":"allow|deny|degraded|context|block","rule":"…","text":"…",
 *    "env":{"HC_TERMINAL_ID":"t1"},"hc":{"get":{…}},"files":{"@HOME@/.claude/settings.json":"…"}}
 * Placeholders `@HOME@` and `@TMP@` in stdin, env and files are replaced by a sandbox home and temp folder.
 * The sandbox is created outside `/tmp` (in `$XDG_CACHE_HOME` or `~/.cache` on POSIX): the guard treats
 * `/tmp` as scratch space, so a home under it would make every `@HOME@` path look allowed.
 * `hc` — canned JSON per `hc` subcommand, served by a stub `hc` on PATH (POSIX only; such cases are
 * skipped on Windows). Each case runs the hook as a child process with a fresh sandbox.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

export interface HookCase {
  name: string;
  stdin: unknown;
  expect: 'allow' | 'deny' | 'degraded' | 'context' | 'block';
  rule?: string;
  text?: string;
  env?: Record<string, string>;
  hc?: Record<string, unknown>;
  files?: Record<string, string>;
}

export interface CaseResult {
  name: string;
  ok: boolean;
  skipped?: string;
  detail: string;
}

export function readCases(file: string): HookCase[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((l, i) => [l.trim(), i + 1] as const)
    .filter(([l]) => l && !l.startsWith('//'))
    .map(([l, n]) => {
      try {
        return JSON.parse(l) as HookCase;
      } catch {
        throw new Error(`${path.basename(file)}:${n}: not valid JSON`);
      }
    });
}

function substitute<T>(v: T, home: string, tmp: string): T {
  const s = JSON.stringify(v).replaceAll('@HOME@', home.replace(/\\/g, '/')).replaceAll('@TMP@', tmp.replace(/\\/g, '/'));
  return JSON.parse(s) as T;
}

/** Where sandboxes go: never under `/tmp` on POSIX (see the header). */
export function sandboxRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === 'win32') return tmpdir();
  const root = path.join(env.XDG_CACHE_HOME || path.join(homedir(), '.cache'), 'af-hook-cases');
  if (root === '/tmp' || root.startsWith('/tmp/')) throw new Error(`hook case sandbox ${root} is under /tmp, which the guard always allows; set XDG_CACHE_HOME elsewhere`);
  mkdirSync(root, { recursive: true });
  return root;
}

export function runCase(hook: string, c: HookCase): CaseResult {
  if (c.hc && process.platform === 'win32') return { name: c.name, ok: true, skipped: 'hc stub is POSIX-only', detail: '' };
  const sandbox = mkdtempSync(path.join(sandboxRoot(), 'af-case-'));
  try {
    const home = path.join(sandbox, 'home');
    const tmp = path.join(sandbox, 'tmp');
    mkdirSync(home, { recursive: true });
    mkdirSync(tmp, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('HC_') || k.startsWith('HERDR_') || k === 'CLAUDE_CONFIG_DIR') delete env[k];
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      // os.tmpdir() reads TMPDIR on POSIX and TEMP on Windows. The guard allows it as scratch space, and the Windows
      // sandbox itself lies under %TEMP%: without this every `@HOME@` path there looks allowed.
      TMPDIR: tmp,
      TEMP: tmp,
      TMP: tmp,
      AF_DATA_DIR: path.join(sandbox, 'data'),
      CLAUDE_PLUGIN_DATA: path.join(sandbox, 'plugin-data'),
    });
    if (c.hc) {
      const bin = path.join(sandbox, 'bin');
      const stub = path.join(sandbox, 'hc-stub');
      mkdirSync(bin);
      mkdirSync(stub);
      for (const [sub, out] of Object.entries(c.hc)) writeFileSync(path.join(stub, `${sub}.json`), JSON.stringify(out));
      writeFileSync(path.join(bin, 'hc'), `#!/bin/sh\ncat "${stub}/$1.json" 2>/dev/null || exit 1\n`);
      chmodSync(path.join(bin, 'hc'), 0o755);
      env.PATH = `${bin}${path.delimiter}${env.PATH ?? ''}`;
    }
    Object.assign(env, substitute(c.env ?? {}, home, tmp));
    for (const [file, content] of Object.entries(substitute(c.files ?? {}, home, tmp))) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    const stdin = typeof c.stdin === 'string' ? c.stdin : JSON.stringify(substitute(c.stdin, home, tmp));
    const r = spawnSync(process.execPath, [hook], { input: stdin, env, encoding: 'utf8', timeout: 15_000 });
    const raw = (r.stdout ?? '').trim();
    let out: Record<string, any> | null = null;
    try {
      out = raw ? JSON.parse(raw) : null;
    } catch {
      return { name: c.name, ok: false, detail: `stdout is not JSON: ${raw.slice(0, 200)}` };
    }
    if (r.status !== 0) return { name: c.name, ok: false, detail: `exit ${r.status}; ${r.stderr}` };
    const got = outcomeOf(out);
    if (got.kind !== c.expect) return { name: c.name, ok: false, detail: `expected ${c.expect}, got ${got.kind}: ${raw}` };
    if (c.rule && got.kind === 'deny' && !got.text.includes(`] ${c.rule}:`)) return { name: c.name, ok: false, detail: `expected rule ${c.rule}: ${got.text}` };
    if (c.text && !got.text.includes(c.text)) return { name: c.name, ok: false, detail: `expected text "${c.text}" in: ${got.text}` };
    return { name: c.name, ok: true, detail: '' };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

function outcomeOf(out: Record<string, any> | null): { kind: HookCase['expect']; text: string } {
  if (!out) return { kind: 'allow', text: '' };
  const hso = out.hookSpecificOutput ?? {};
  if (hso.permissionDecision === 'deny') return { kind: 'deny', text: String(hso.permissionDecisionReason ?? '') };
  if (out.decision === 'block') return { kind: 'block', text: String(out.reason ?? '') };
  const msg = String(out.systemMessage ?? '');
  if (/\] check skipped: /.test(msg)) return { kind: 'degraded', text: msg };
  return { kind: 'context', text: `${hso.additionalContext ?? ''}\n${msg}` };
}

/** Rule coverage of a corpus: every rule with a deny case must have an allow twin naming it in `rule`. */
export function missingTwins(cases: HookCase[]): string[] {
  const denied = new Set(cases.filter((c) => c.expect === 'deny' && c.rule).map((c) => c.rule!));
  const allowed = new Set(cases.filter((c) => c.expect === 'allow' && c.rule).map((c) => c.rule!));
  return [...denied].filter((r) => !allowed.has(r)).sort();
}
