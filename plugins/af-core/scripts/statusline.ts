#!/usr/bin/env node
/**
 * AI Foundation status line (af-core, setup skill): one line under the prompt — model, folder, git, context against
 * the handoff thresholds, rate limits, session time and cost, herdr role, account.
 *
 * Contract (Claude Code docs, "Customize your status line"): the session JSON arrives on stdin, stdout is the line.
 * Fields read: model.display_name, workspace.current_dir / project_dir, context_window.used_percentage and
 * total_input_tokens, rate_limits.five_hour / seven_day {used_percentage, resets_at}, cost.total_duration_ms /
 * total_cost_usd / total_lines_added / total_lines_removed, effort.level; `COLUMNS` for the width. Every field is
 * optional: a missing or odd one drops its segment. It never reads the transcript and never prints a token.
 *
 * Self-contained apart from `./claude-account.ts` (its sibling, loaded only for the account name): `af-core:setup` copies both files to
 * `<data>/statusline/`, so a plugin update never moves the path `settings.json` names. It does not import the shared
 * config loader; the few keys it needs are read from harness.json directly (defaults pinned to DEFAULT_CONFIG by a test).
 *
 * Exit: always 0. A failure prints a short fallback line (principle 6).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const TOKEN_VAR = 'CLAUDE_CODE_OAUTH_TOKEN';

const expandHome = (p: string, home: string) => (p === '~' ? home : p.startsWith('~/') || p.startsWith('~\\') ? path.join(home, p.slice(2)) : p);
function within(dir: string, folder: string): boolean {
  const rel = path.relative(path.resolve(folder), path.resolve(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
const configFile = (env: NodeJS.ProcessEnv) => path.join(env.AF_DATA_DIR ?? path.join(homedir(), 'ai-foundation-data'), 'config', 'harness.json');

export interface Thresholds {
  warnTokens: number;
  strongTokens: number;
  worktreeDir: string;
}

/** Same values as DEFAULT_CONFIG in shared/harness-config.ts (a test keeps them equal). */
export const DEFAULTS: Thresholds = { warnTokens: 150_000, strongTokens: 230_000, worktreeDir: '~/.herdr/worktrees' };

/** What the render needs from outside the stdin JSON. All of it is optional. */
export interface Ctx {
  now: number;
  columns: number;
  thresholds: Thresholds;
  /** `branch` and the number of changed paths. */
  git?: { branch: string; changes: number };
  role?: 'lead' | 'worker';
  /** Account name from the folder map, only when the session runs on a launcher token. */
  account?: string;
}

const RESET = '\x1b[0m';
const c = (code: string, s: string) => `\x1b[${code}m${s}${RESET}`;
const GRAY = '90';

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Visible width: ANSI removed, wide symbols (emoji) count two columns, as the docs ask. */
export function width(s: string): number {
  let n = 0;
  for (const ch of s.replace(/\x1b\[[0-9;]*m/g, '')) n += /\p{Extended_Pictographic}/u.test(ch) ? 2 : 1;
  return n;
}

export function tokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n));
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

type Level = 'ok' | 'mid' | 'high' | 'crit';
const LEVEL_COLOR: Record<Level, string> = { ok: '32', mid: '33', high: '31', crit: '31;1' };
const LEVEL_ICON: Record<Level, string> = { ok: '🟢', mid: '🟡', high: '🔴', crit: '🚨' };
const ORDER: Level[] = ['ok', 'mid', 'high', 'crit'];
const worse = (a: Level, b: Level): Level => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);

/** Context level: the worse of the percentage tiers (Windows monitor: 50 / 90 / 95) and the handoff thresholds. */
export function contextLevel(pct: number | undefined, used: number | undefined, t: Thresholds): Level {
  let l: Level = pct === undefined ? 'ok' : pct >= 95 ? 'crit' : pct >= 90 ? 'high' : pct >= 50 ? 'mid' : 'ok';
  if (used !== undefined) l = worse(l, used >= t.strongTokens ? 'high' : used >= t.warnTokens ? 'mid' : 'ok');
  return l;
}

function contextSegment(input: Record<string, unknown>, t: Thresholds): { text: string; level: Level } {
  const cw = obj(input.context_window);
  const pct = num(cw.used_percentage);
  const used = num(cw.total_input_tokens);
  if (pct === undefined && !used) return { text: `🧠 ${c('94', '—')}`, level: 'ok' };
  const level = contextLevel(pct, used, t);
  const p = Math.max(0, Math.min(100, pct ?? 0));
  const filled = Math.round((p / 100) * 8);
  const bar = '█'.repeat(filled) + '▁'.repeat(8 - filled);
  const col = LEVEL_COLOR[level];
  const parts = [`${LEVEL_ICON[level]}${c(col, bar)}`];
  if (pct !== undefined) parts.push(`${Math.round(pct)}%`);
  if (used !== undefined && used > 0) {
    const mark = used >= t.strongTokens ? c('31;1', ' HANDOFF NOW') : used >= t.warnTokens ? c('33', ' handoff due') : '';
    parts.push(`${tokens(used)}${c(GRAY, `/${tokens(t.warnTokens)}`)}${mark}`);
  }
  return { text: `🧠 ${parts.join(' ')}`, level };
}

function quotaSegment(input: Record<string, unknown>, now: number): string | undefined {
  const rl = obj(input.rate_limits);
  const out: string[] = [];
  for (const [key, label, icon] of [['five_hour', '5h', '⚡'], ['seven_day', '7d', '📊']] as const) {
    const w = obj(rl[key]);
    const pct = num(w.used_percentage);
    if (pct === undefined || pct <= 0) continue;
    let reset = '';
    const at = num(w.resets_at);
    if (pct >= 50 && at !== undefined && at * 1000 > now) reset = c(GRAY, ` ↻${duration(at * 1000 - now)}`);
    out.push(c(pct >= 80 ? '31' : pct >= 50 ? '33' : '32', `${icon} ${label}:${Math.round(pct)}%`) + reset);
  }
  return out.length ? out.join(' ') : undefined;
}

function sessionSegment(input: Record<string, unknown>): string | undefined {
  const cost = obj(input.cost);
  const out: string[] = [];
  const ms = num(cost.total_duration_ms);
  if (ms !== undefined && ms > 0) out.push(c(ms >= 30 * 60_000 ? '33' : '32', `⏱ ${duration(ms)}`));
  const usd = num(cost.total_cost_usd);
  if (usd !== undefined && usd > 0) out.push(c(usd >= 5 ? '33' : '32', `💰 $${usd < 10 ? usd.toFixed(2) : usd.toFixed(0)}`));
  const add = num(cost.total_lines_added) ?? 0;
  const del = num(cost.total_lines_removed) ?? 0;
  if (add > 0 || del > 0) {
    const net = add - del;
    out.push(c(net > 0 ? '32' : net < 0 ? '31' : '33', `📝 ${net >= 0 ? '+' : ''}${net}`));
  }
  return out.length ? out.join(' ') : undefined;
}

/** Folder shown: the current folder relative to the project folder, else its name. */
export function folderName(input: Record<string, unknown>): string {
  const ws = obj(input.workspace);
  const cur = str(ws.current_dir) ?? str(input.cwd);
  const proj = str(ws.project_dir);
  if (cur && proj && (cur === proj || cur.startsWith(proj.endsWith('/') ? proj : proj + '/'))) return cur.slice(proj.length).replace(/^\/+/, '') || path.basename(proj);
  return path.basename(cur ?? proj ?? '') || 'unknown';
}

/**
 * The line. Segments carry a priority; when the line is wider than `columns - 4`, the lowest-priority segments go
 * first (account and role, then session, then quota, then git); model, folder and context stay.
 */
export function render(input: Record<string, unknown>, ctx: Ctx): string {
  const model = str(obj(input.model).display_name) ?? 'Claude';
  const effort = str(obj(input.effort).level);
  const context = contextSegment(input, ctx.thresholds);
  const sep = ` ${c(GRAY, '|')} `;
  const git = ctx.git ? c(ctx.git.changes > 0 ? '31' : '32', `🌿 ${ctx.git.branch}${ctx.git.changes > 0 ? ` (${ctx.git.changes})` : ''}`) : undefined;
  const who = [ctx.role ? c('36', ctx.role === 'lead' ? '🧭 lead' : '🛠 worker') : undefined, ctx.account ? c('35', `🔑 ${ctx.account}`) : undefined].filter(Boolean).join(' ');
  const head = `${c(LEVEL_COLOR[context.level], `[${model}${effort ? ` ${effort}` : ''}]`)} ${c('93', `📁 ${folderName(input)}`)}`;
  // [text, droppable priority: higher goes first]
  const tail: [string | undefined, number][] = [
    [git, 1],
    [context.text, 0],
    [quotaSegment(input, ctx.now), 2],
    [sessionSegment(input), 3],
    [who || undefined, 4],
  ];
  const keep = tail.filter((s): s is [string, number] => s[0] !== undefined);
  const build = () => [head, ...keep.map((s) => s[0])].join(sep);
  const max = Math.max(20, ctx.columns - 4);
  while (width(build()) > max) {
    const drop = keep.reduce((best, s, i) => (s[1] > (keep[best]?.[1] ?? -1) ? i : best), -1);
    if (drop < 0 || keep[drop]![1] === 0) break;
    keep.splice(drop, 1);
  }
  return build();
}

// ---- gathering the outside context (cheap, every piece optional) ----

function readConfig(env: NodeJS.ProcessEnv): Record<string, unknown> {
  try {
    return obj(JSON.parse(readFileSync(configFile(env), 'utf8').replace(/^\uFEFF/, '')));
  } catch {
    return {};
  }
}

const pos = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);

export function thresholds(cfg: Record<string, unknown>): Thresholds {
  const h = obj(cfg.handoff);
  return { warnTokens: pos(h.warnTokens, DEFAULTS.warnTokens), strongTokens: pos(h.strongTokens, DEFAULTS.strongTokens), worktreeDir: str(cfg.worktreeDir) ?? DEFAULTS.worktreeDir };
}

/** Branch and changed-path count in one `git status`; undefined outside a repository or when git is slow. */
export function gitInfo(dir: string): Ctx['git'] {
  const r = spawnSync('git', ['--no-optional-locks', '-C', dir, 'status', '--porcelain=v2', '--branch'], { encoding: 'utf8', timeout: 400, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status !== 0 || typeof r.stdout !== 'string') return undefined;
  let head: string | undefined;
  let oid = '';
  let changes = 0;
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('# branch.head ')) head = line.slice(14);
    else if (line.startsWith('# branch.oid ')) oid = line.slice(13, 20);
    else if (line !== '' && !line.startsWith('#')) changes++;
  }
  if (!head) return undefined;
  return { branch: head === '(detached)' ? `detached@${oid}` : head, changes };
}

export async function gather(input: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): Promise<Ctx> {
  const cfg = readConfig(env);
  const t = thresholds(cfg);
  const dir = str(obj(input.workspace).current_dir) ?? str(input.cwd) ?? process.cwd();
  const ctx: Ctx = { now: Date.now(), columns: pos(Number(env.COLUMNS), 120), thresholds: t };
  try {
    ctx.git = gitInfo(dir);
  } catch {
    // no git segment
  }
  if (env.HC_TERMINAL_ID) {
    let real = dir;
    try {
      real = realpathSync(dir);
    } catch {
      // keep as given
    }
    const wt = path.resolve(expandHome(t.worktreeDir, home));
    ctx.role = within(real, wt) || within(dir, wt) ? 'worker' : 'lead';
  }
  // Only whether a launcher token is set — its value is never read.
  if (env[TOKEN_VAR]) {
    try {
      // Loaded only here: most sessions have no launcher token, and the import costs start-up time.
      const acc = await import('./claude-account.ts');
      const map = acc.readAccountMap(env);
      if ('map' in map) ctx.account = acc.matchFolder(acc.mainCheckout(dir) ?? dir, map.map.folders, home)?.account ?? acc.matchFolder(dir, map.map.folders, home)?.account;
    } catch {
      // no account segment
    }
  }
  return ctx;
}

async function main(): Promise<void> {
  let input: Record<string, unknown> = {};
  try {
    input = obj(JSON.parse(readFileSync(0, 'utf8')));
    process.stdout.write(render(input, await gather(input)) + '\n');
  } catch {
    process.stdout.write(`${c('94', '[Claude]')} ${c('93', `📁 ${path.basename(str(input.cwd) ?? process.cwd())}`)}\n`);
  }
}

const entry = process.argv[1];
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
if (entry && real(entry) === real(import.meta.filename)) await main();
