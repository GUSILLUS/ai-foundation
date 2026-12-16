/**
 * Friction log (docs/stage-3-plan.md §4): tool failures and permission denials go to the shared
 * event log next to the denials and degradations the hook runtime already writes; once a day a
 * session start shows a one-line digest of the last 24 hours — hook events and review findings —
 * and starts last week's report in the background when it is missing (lib/weekly.ts).
 *
 * Nothing from the tool input or the error text is stored: only the class.
 * Hook entry points — hooks/friction.ts, hooks/digest.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eventsPath, logEvent, shortSession, sweepState } from './shared/hook-runtime.ts';
import type { HookEvent, HookInput, HookOutcome } from './shared/hook-runtime.ts';
import { acceptance, readFindings, type FindingLine } from './findings.ts';
import { coherenceNote, type StartCheck } from './coherence.ts';
import { lastFinishedWeek, startWeeklyReport, weeklyReportPath } from './weekly.ts';
import { weekLabel } from './report.ts';

export type FrictionClass = 'interrupt' | 'user' | 'hook-deny' | 'error' | 'permission';

/** Class of a PostToolUseFailure; `null` — a denial by one of our hooks, already in the log. */
export function classifyFailure(input: HookInput): FrictionClass | null {
  if (input.is_interrupt === true) return 'interrupt';
  const error = typeof input.error === 'string' ? input.error : '';
  if (/\[af-[a-z-]+\//.test(error)) return null;
  if (/\buser\b[^.]{0,40}\b(reject|denied|declin|doesn't want|does not want)/i.test(error)) return 'user';
  if (/\b(rejected|denied|declined) by the user\b/i.test(error)) return 'user';
  if (/\bhook\b/i.test(error) && /\b(block|den(y|ied))/i.test(error)) return 'hook-deny';
  return 'error';
}

function frictionEvent(input: HookInput, rule: FrictionClass): Omit<HookEvent, 'ts' | 'project'> {
  const ev: Omit<HookEvent, 'ts' | 'project'> = { plugin: 'af-metrics', hook: 'friction', kind: 'friction', rule };
  if (typeof input.session_id === 'string' && input.session_id) ev.session = shortSession(input.session_id);
  if (typeof input.tool_name === 'string' && input.tool_name) ev.tool = input.tool_name;
  return ev;
}

/** PostToolUseFailure and PermissionDenied: append one friction event, never change the session. */
export function makeFrictionHandler(env: NodeJS.ProcessEnv = process.env, now: () => Date = () => new Date()) {
  return (input: HookInput): HookOutcome => {
    const event = input.hook_event_name;
    let rule: FrictionClass | null;
    if (event === 'PermissionDenied') rule = 'permission';
    else if (event === 'PostToolUseFailure') rule = classifyFailure(input);
    else return { kind: 'degrade', reason: `unexpected event ${String(event)}`, rule: 'unsupported-event' };
    if (rule) logEvent(frictionEvent(input, rule), typeof input.cwd === 'string' ? input.cwd : undefined, env, now());
    return { kind: 'pass' };
  };
}

// ---------- digest ----------

/** Events from the log and its rotated copy; bad lines are skipped. */
export function readEvents(env: NodeJS.ProcessEnv = process.env): HookEvent[] {
  const file = eventsPath(env);
  const out: HookEvent[] = [];
  for (const f of [file.replace(/\.jsonl$/, '.1.jsonl'), file]) {
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const v = JSON.parse(line) as HookEvent;
        if (v && typeof v.ts === 'string' && typeof v.kind === 'string') out.push(v);
      } catch {
        // skip
      }
    }
  }
  return out;
}

const countBy = (events: HookEvent[]) => {
  const m = new Map<string, number>();
  for (const e of events) m.set(e.rule || 'unknown', (m.get(e.rule || 'unknown') ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};
const detail = (events: HookEvent[]) => countBy(events).map(([k, n]) => `${k} ${n}`).join(', ');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const pct = (v: number) => `${Math.round(v * 100)}%`;

/**
 * Review part of the digest: findings logged in the last 24 h by outcome, and acceptance over 7 days
 * once anything in them is decided; `null` when no findings were logged in the last 24 h.
 */
export function reviewPart(findings: FindingLine[], now: Date): string | null {
  const t = now.getTime();
  const within = (days: number) => findings.filter((l) => {
    const at = Date.parse(l.t);
    return Number.isFinite(at) && at > t - days * 86_400_000 && at <= t;
  });
  const day = within(1);
  if (!day.length) return null;
  const n = { yes: 0, no: 0, false: 0, unknown: 0 };
  for (const l of day) n[Object.hasOwn(n, l.acted) ? l.acted : 'unknown']++;
  const outcome = [[n.yes, 'acted'], [n.no, 'not acted'], [n.false, 'false'], [n.unknown, 'open']]
    .filter(([c]) => c)
    .map(([c, label]) => `${label} ${c}`)
    .join(', ');
  const week = acceptance(within(7), () => 'all')[0];
  const rate = week?.acceptance !== undefined ? `; 7 days: acceptance ${pct(week.acceptance)}, false ${pct(week.falseRate ?? 0)}` : '';
  return `${plural(day.length, 'review finding', 'review findings')} (${outcome})${rate}`;
}

/** One digest line for the events and review findings of the last 24 h, or `null` when there is nothing to report. */
export function digestLine(events: HookEvent[], now: Date, findings: FindingLine[] = []): string | null {
  const since = now.getTime() - 86_400_000;
  const recent = events.filter((e) => {
    const t = Date.parse(e.ts);
    return Number.isFinite(t) && t > since && t <= now.getTime();
  });
  const denies = recent.filter((e) => e.kind === 'deny');
  const degraded = recent.filter((e) => e.kind === 'degraded');
  const friction = recent.filter((e) => e.kind === 'friction');
  const parts: string[] = [];
  if (denies.length) parts.push(`${plural(denies.length, 'denial', 'denials')} (${detail(denies)})`);
  if (degraded.length) parts.push(`${degraded.length} degraded`);
  if (friction.length) parts.push(`${plural(friction.length, 'tool failure', 'tool failures')} (${detail(friction)})`);
  const review = reviewPart(findings, now);
  if (review) parts.push(review);
  return parts.length ? `last 24 h: ${parts.join('; ')}` : null;
}

function digestMarker(env: NodeJS.ProcessEnv): string {
  return path.join(env.CLAUDE_PLUGIN_DATA || path.join(tmpdir(), 'af-hook-state'), 'digest-day');
}

export interface DigestOptions {
  /** Starts the weekly report in the background (tests replace it). */
  startWeekly?: (week: string, env: NodeJS.ProcessEnv) => boolean;
  /** Starts the plugin coherence check in the background (tests replace it). */
  startCoherence?: StartCheck;
}

/**
 * Last week's report: missing → start it in the background and name the file.
 * Runs inside the once-a-day gate, so a report that keeps failing is retried at most daily.
 */
function weeklyNote(env: NodeJS.ProcessEnv, at: Date, start: DigestOptions['startWeekly']): string | null {
  const week = lastFinishedWeek(at);
  const file = weeklyReportPath(week, env);
  if (existsSync(file)) return null;
  return (start ?? startWeeklyReport)(week, env) ? `weekly report for ${weekLabel(week)} is being written → ${file}` : null;
}

/**
 * SessionStart: the plugin coherence check on every start (lib/coherence.ts); the digest once per calendar
 * day (UTC) per machine, only when non-zero; last week's report when missing.
 */
export function makeDigestHandler(env: NodeJS.ProcessEnv = process.env, now: () => Date = () => new Date(), opts: DigestOptions = {}) {
  return (input: HookInput): HookOutcome => {
    const at = now();
    const coherence = coherenceNote(env, at, opts.startCoherence, typeof input.cwd === 'string' ? input.cwd : undefined);
    const only = (): HookOutcome => (coherence ? { kind: 'context', text: '', notice: coherence } : { kind: 'pass' });
    const day = at.toISOString().slice(0, 10);
    const marker = digestMarker(env);
    try {
      if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === day) return only();
    } catch {
      return only();
    }
    sweepState(env);
    try {
      mkdirSync(path.dirname(marker), { recursive: true });
      writeFileSync(marker, day);
    } catch {
      // without a marker the digest may repeat today; harmless
    }
    const notice = [digestLine(readEvents(env), at, readFindings(env)), weeklyNote(env, at, opts.startWeekly), coherence].filter(Boolean).join(' · ');
    return notice ? { kind: 'context', text: '', notice } : { kind: 'pass' };
  };
}

// ---------- weekly summary (analyze-history --events) ----------

export interface EventSummaryRow {
  week: string;
  project: string;
  kind: HookEvent['kind'];
  rule: string;
  count: number;
}

/** ISO week start (Monday, UTC) of a timestamp, as YYYY-MM-DD. */
export function weekOf(ts: string): string | null {
  const t = Date.parse(ts);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/** Counts per week, project, kind and rule, newest week first. `since` — ISO timestamp. */
export function summarizeEvents(events: HookEvent[], since?: string): EventSummaryRow[] {
  const m = new Map<string, EventSummaryRow>();
  for (const e of events) {
    if (since && e.ts < since) continue;
    const week = weekOf(e.ts);
    if (!week) continue;
    const row = { week, project: e.project ?? 'unknown', kind: e.kind, rule: e.rule || 'unknown' };
    const key = JSON.stringify(row);
    const cur = m.get(key);
    if (cur) cur.count++;
    else m.set(key, { ...row, count: 1 });
  }
  return [...m.values()].sort((a, b) => b.week.localeCompare(a.week) || a.project.localeCompare(b.project) || a.kind.localeCompare(b.kind) || b.count - a.count || a.rule.localeCompare(b.rule));
}

export function formatEventSummary(rows: EventSummaryRow[]): string {
  if (rows.length === 0) return '# Hook events\n\nNo events in the log.\n';
  const lines = ['# Hook events', '', '| Week | Project | Kind | Rule | Count |', '| --- | --- | --- | --- | --- |'];
  for (const r of rows) lines.push(`| ${r.week} | ${r.project} | ${r.kind} | ${r.rule} | ${r.count} |`);
  return lines.join('\n') + '\n';
}
