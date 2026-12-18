import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { checkStatusline, installStatuslineFiles, statuslineValue } from './statusline-setup.ts';
import { DENY_RULES, type DenyRule } from './shared/managed-settings.ts';

/**
 * Machine setup: the Claude Code user settings AI Foundation relies on.
 * Only the keys below are read and written; every other value in settings.json
 * (including `env`, which may hold tokens) is kept as is and never printed.
 * Besides the scalar keys, setup adds AI Foundation's `permissions.deny` rules (shared/managed-settings.ts);
 * the user's own deny rules are kept.
 */

export interface Recommended {
  /** Dotted path in settings.json. */
  key: string;
  value: string | number;
  /** `exact` — must equal; `atLeast` — a number not lower than `value` (a higher one is kept). */
  mode: 'exact' | 'atLeast';
  why: string;
}

export const RECOMMENDED: Recommended[] = [
  {
    key: 'env.CLAUDE_CODE_AUTO_COMPACT_WINDOW',
    value: '300000',
    mode: 'exact',
    why: 'auto-compact at a 300k window instead of the 1M default: cheaper turns; af-handoff keeps a snapshot across compaction',
  },
  {
    key: 'cleanupPeriodDays',
    value: 365,
    mode: 'atLeast',
    why: 'keep transcripts for a year: af-metrics baselines and audits read them (the default deletes them after 30 days)',
  },
];

export type Status = 'ok' | 'missing' | 'differs';

export interface Check {
  key: string;
  status: Status;
  /** Current value of this key only; `null` if not set. */
  current: string | number | null;
  wanted: string | number;
  why: string;
}

export interface SetupState {
  file: string;
  exists: boolean;
  /** settings.json exists but is not a JSON object — nothing is written. */
  invalid: boolean;
  checks: Check[];
  deny: DenyState;
}

export interface DenyState {
  /** `differs` — `permissions.deny` exists but is not an array: setup will not touch it. */
  status: Status;
  present: number;
  missing: DenyRule[];
}

function denyState(settings: Record<string, unknown>, rules: DenyRule[]): DenyState {
  const raw = getPath(settings, 'permissions.deny');
  if (raw !== undefined && !Array.isArray(raw)) return { status: 'differs', present: 0, missing: rules };
  const have = new Set(Array.isArray(raw) ? raw.filter((r): r is string => typeof r === 'string') : []);
  const missing = rules.filter((r) => !have.has(r.rule));
  return { status: missing.length ? 'missing' : 'ok', present: rules.length - missing.length, missing };
}

export function checkSettings(file: string, recommended = RECOMMENDED, denyRules = DENY_RULES): SetupState {
  const exists = existsSync(file);
  let settings: Record<string, unknown> = {};
  let invalid = false;
  if (exists) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (isObj(parsed)) settings = parsed;
      else invalid = true;
    } catch {
      invalid = true;
    }
  }
  const checks = recommended.map((r): Check => {
    const raw = getPath(settings, r.key);
    const current = typeof raw === 'string' || typeof raw === 'number' ? raw : null;
    let status: Status;
    if (raw === undefined) status = 'missing';
    else if (r.mode === 'atLeast') status = typeof raw === 'number' && raw >= (r.value as number) ? 'ok' : 'differs';
    else status = String(raw) === String(r.value) ? 'ok' : 'differs';
    return { key: r.key, status, current, wanted: r.value, why: r.why };
  });
  return { file, exists, invalid, checks, deny: denyState(settings, denyRules) };
}

/** Writes the recommended values for keys not `ok`. A backup `settings.json.bak` is made first. Returns the changed keys. */
export function applySettings(file: string, recommended = RECOMMENDED, denyRules = DENY_RULES, statusline?: { env: NodeJS.ProcessEnv; replace: boolean; src?: string }): string[] {
  const state = checkSettings(file, recommended, denyRules);
  if (state.invalid) throw new Error('settings.json is not a JSON object — fix it by hand; nothing was written');
  if (state.deny.status === 'differs') throw new Error('permissions.deny in settings.json is not an array — fix it by hand; nothing was written');
  const todo = state.checks.filter((c) => c.status !== 'ok');
  const addDeny = state.deny.missing.map((r) => r.rule);
  const sl = statusline ? checkStatusline(file, statusline.env, statusline.src) : undefined;
  const setSl = sl !== undefined && (sl.setting === 'missing' || (sl.setting === 'differs' && statusline!.replace));
  const copied = sl && sl.files !== 'ok' && (sl.setting === 'ok' || setSl) ? installStatuslineFiles(statusline!.env, statusline!.src) : [];
  if (!todo.length && !addDeny.length && !setSl) return copied.length ? ['statusline files'] : [];
  const settings: Record<string, unknown> = state.exists ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  for (const c of todo) setPath(settings, c.key, c.wanted);
  if (addDeny.length) {
    const cur = getPath(settings, 'permissions.deny');
    setPath(settings, 'permissions.deny', [...(Array.isArray(cur) ? cur : []), ...addDeny]);
  }
  if (setSl) settings.statusLine = statuslineValue(statusline!.env);
  if (state.exists) copyFileSync(file, `${file}.bak`);
  writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  return [...todo.map((c) => c.key), ...(addDeny.length ? [`permissions.deny (+${addDeny.length})`] : []), ...(setSl ? ['statusLine'] : []), ...(copied.length ? ['statusline files'] : [])];
}

export function formatState(s: SetupState): string {
  const L: string[] = [];
  if (s.invalid) L.push('settings.json does not parse as a JSON object — setup will not write it.', '');
  L.push('| Setting | Status | Current | Recommended | Why |', '| --- | --- | --- | --- | --- |');
  for (const c of s.checks) L.push(`| \`${c.key}\` | ${c.status} | ${c.current ?? '—'} | ${c.wanted} | ${c.why} |`);
  const total = s.deny.present + s.deny.missing.length;
  L.push(`| \`permissions.deny\` | ${s.deny.status} | ${s.deny.status === 'differs' ? 'not an array' : `${s.deny.present} of ${total}`} | ${total} AI Foundation rules | block destructive commands before they run; your own rules are kept |`);
  if (s.deny.status === 'missing') {
    L.push('', 'Deny rules to add:');
    for (const r of s.deny.missing) L.push(`- \`${r.rule}\` — ${r.why}`);
  }
  if (s.deny.status === 'differs') L.push('', '`permissions.deny` is not an array — fix it by hand; setup will not write the file.');
  const todo = s.checks.filter((c) => c.status !== 'ok').length + (s.deny.status === 'missing' ? 1 : 0);
  L.push('', todo ? `${todo} setting(s) to apply. Changes take effect in the next session.` : 'All recommended settings are in place.');
  return L.join('\n') + '\n';
}

function getPath(o: Record<string, unknown>, key: string): unknown {
  let cur: unknown = o;
  for (const part of key.split('.')) {
    if (!isObj(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function setPath(o: Record<string, unknown>, key: string, value: unknown): void {
  const parts = key.split('.');
  let cur = o;
  for (const part of parts.slice(0, -1)) {
    if (!isObj(cur[part])) cur[part] = {};
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1] as string] = value;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
