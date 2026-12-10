/**
 * Weekly report (Stage 3 plan §11a, principle 10): one file per finished week — session totals from
 * transcripts, hook events and review finding acceptance — written without a command. The daily
 * digest (lib/friction.ts) starts scripts/weekly-report.ts in the background when last week's file is missing.
 * Aggregates only: no prompts, paths or code.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { acceptance, type FindingLine } from './findings.ts';
import { summarizeEvents } from './friction.ts';
import type { SessionStats } from './metrics.ts';
import { totals, weekLabel } from './report.ts';
import { dataDir } from './shared/project-registry.ts';
import type { HookEvent } from './shared/hook-runtime.ts';

const DAY = 86_400_000;

/** Monday (UTC, YYYY-MM-DD) of the last finished week before `now`. */
export function lastFinishedWeek(now: Date): string {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const monday = today - ((now.getUTCDay() + 6) % 7) * DAY;
  return new Date(monday - 7 * DAY).toISOString().slice(0, 10);
}

/** [start, end) of a week as ISO timestamps. */
export function weekRange(week: string): { from: string; to: string } {
  const start = Date.parse(`${week}T00:00:00.000Z`);
  return { from: new Date(start).toISOString(), to: new Date(start + 7 * DAY).toISOString() };
}

export function weeklyReportPath(week: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(dataDir(env), 'metrics', `weekly-${week}.md`);
}

export interface WeeklyInput {
  week: string;
  sessions: SessionStats[];
  events: HookEvent[];
  findings: FindingLine[];
}

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);
const inWeek = (ts: string, r: { from: string; to: string }) => ts >= r.from && ts < r.to;

export function formatWeekly({ week, sessions, events, findings }: WeeklyInput): string {
  const range = weekRange(week);
  const out = [`# Weekly report — ${weekLabel(week)}`, ''];

  const s = sessions.filter((x) => inWeek(x.start, range));
  const t = totals(s);
  out.push(
    '## Sessions',
    '',
    `- Sessions: ${t.sessions}, human prompts: ${t.humanPrompts}, active hours: ${t.activeHours}`,
    `- Cost (Claude Code estimate): $${t.costUSD.toFixed(2)}${t.sessionsWithoutCost ? ` (${t.sessionsWithoutCost} session(s) without cost)` : ''}`,
    `- Edit turns: ${t.editTurns}, edit rounds: ${t.editRounds} (${pct(t.editRoundRate)})`,
    `- Denials: ${t.rejections}, tool errors: ${t.toolErrors}, compactions: ${t.compactions}`,
    '',
  );

  const rows = summarizeEvents(events.filter((e) => inWeek(e.ts, range)));
  out.push('## Hook events', '');
  if (rows.length === 0) out.push('None.', '');
  else {
    out.push('| Project | Kind | Rule | Count |', '| --- | --- | --- | ---: |');
    for (const r of rows) out.push(`| ${r.project} | ${r.kind} | ${r.rule} | ${r.count} |`);
    out.push('');
  }

  const f = findings.filter((l) => inWeek(l.t, range));
  out.push('## Review findings', '');
  if (f.length === 0) out.push('None.', '');
  else {
    out.push('| Pass | findings | acted | not acted | false | open | acceptance | false rate |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const r of acceptance(f, (l) => l.pass)) {
      out.push(`| ${r.key} | ${r.total} | ${r.yes} | ${r.no} | ${r.false} | ${r.unknown} | ${pct(r.acceptance)} | ${pct(r.falseRate)} |`);
    }
    out.push('', 'Over ~30% false and a report stops being read (ADR 0003).', '');
  }
  return out.join('\n');
}

/** Start scripts/weekly-report.ts detached: the hook never waits for it. Returns false when it could not start. */
export function startWeeklyReport(week: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const script = path.join(import.meta.dirname, '..', 'scripts', 'weekly-report.ts');
    const child = spawn(process.execPath, [script, '--week', week], { detached: true, stdio: 'ignore', windowsHide: true, env });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
