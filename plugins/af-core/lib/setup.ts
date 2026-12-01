import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Machine setup: the Claude Code user settings AI Foundation relies on.
 * Only the keys below are read and written; every other value in settings.json
 * (including `env`, which may hold tokens) is kept as is and never printed.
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
}

export function checkSettings(file: string, recommended = RECOMMENDED): SetupState {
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
  return { file, exists, invalid, checks };
}

/** Writes the recommended values for keys not `ok`. A backup `settings.json.bak` is made first. Returns the changed keys. */
export function applySettings(file: string, recommended = RECOMMENDED): string[] {
  const state = checkSettings(file, recommended);
  if (state.invalid) throw new Error('settings.json is not a JSON object — fix it by hand; nothing was written');
  const todo = state.checks.filter((c) => c.status !== 'ok');
  if (!todo.length) return [];
  const settings: Record<string, unknown> = state.exists ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  for (const c of todo) setPath(settings, c.key, c.wanted);
  if (state.exists) copyFileSync(file, `${file}.bak`);
  writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  return todo.map((c) => c.key);
}

export function formatState(s: SetupState): string {
  const L: string[] = [];
  if (s.invalid) L.push('settings.json does not parse as a JSON object — setup will not write it.', '');
  L.push('| Setting | Status | Current | Recommended | Why |', '| --- | --- | --- | --- | --- |');
  for (const c of s.checks) L.push(`| \`${c.key}\` | ${c.status} | ${c.current ?? '—'} | ${c.wanted} | ${c.why} |`);
  const todo = s.checks.filter((c) => c.status !== 'ok').length;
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
