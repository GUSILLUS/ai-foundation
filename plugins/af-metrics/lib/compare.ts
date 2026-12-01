import type { SessionStats } from './metrics.ts';
import { readLines } from './transcripts.ts';

/**
 * A/B of an MCP server: sessions with the server available vs without (ADR 0004 §7 — the code graph experiment).
 * Availability comes from the transcript, not from notes: `deferred_tools_delta` and `mcp_instructions_delta`
 * attachments list the server's tools/instructions as added or removed. Names and counters only.
 */

export type Arm = 'on' | 'off' | 'mixed';

const SAFE_SERVER = /^[\w.-]{1,100}$/;

export function isValidServer(name: string): boolean {
  return SAFE_SERVER.test(name);
}

/** Tool name prefixes of the server: Claude Code keeps hyphens, some builds normalize them to underscores. */
export function serverPrefixes(server: string): string[] {
  return [...new Set([`mcp__${server}__`, `mcp__${server.replace(/-/g, '_')}__`])];
}

/**
 * Per session: `on` — the server was added and never removed; `mixed` — removed after being added
 * (switched off mid-session, excluded from the comparison); sessions without any mention are `off`.
 */
export async function collectAvailability(files: string[], server: string, sessionIds: Set<string>): Promise<Map<string, Arm>> {
  const prefixes = serverPrefixes(server);
  const matches = (v: unknown) => typeof v === 'string' && (v === server || prefixes.some((p) => v.startsWith(p)));
  const added = new Set<string>();
  const removedAfterAdd = new Set<string>();
  const seen = new Set<string>();
  for (const file of files) {
    for await (const line of readLines(file)) {
      if (line.kind !== 'record') continue;
      const r = line.record;
      if (r.type !== 'attachment' || typeof r.sessionId !== 'string' || !sessionIds.has(r.sessionId)) continue;
      if (typeof r.uuid === 'string') {
        if (seen.has(r.uuid)) continue;
        seen.add(r.uuid);
      }
      const a = r.attachment as Record<string, unknown> | null;
      if (!a || (a.type !== 'deferred_tools_delta' && a.type !== 'mcp_instructions_delta')) continue;
      const list = (k: string) => (Array.isArray(a[k]) ? (a[k] as unknown[]) : []);
      if (list('addedNames').some(matches)) added.add(r.sessionId);
      if (list('removedNames').some(matches) && added.has(r.sessionId)) removedAfterAdd.add(r.sessionId);
    }
  }
  const out = new Map<string, Arm>();
  for (const id of sessionIds) out.set(id, removedAfterAdd.has(id) ? 'mixed' : added.has(id) ? 'on' : 'off');
  return out;
}

export interface ArmStats {
  sessions: number;
  /** Sessions with at least one edit — the base for "explore before edit". */
  sessionsWithEdits: number;
  median: { costUSD: number | null; tokens: number | null; toolCalls: number | null; resultChars: number | null; exploreCalls: number | null; exploreChars: number | null };
  editTurns: number;
  editRounds: number;
  editRoundRate: number | null;
  /** Calls of the server's tools (in `off` this must be 0). */
  serverCalls: number;
  /** `on` sessions where the server was never called. */
  unusedSessions: number;
}

export interface Comparison {
  server: string;
  project: string | null;
  since: string | null;
  arms: { on: ArmStats; off: ArmStats };
  excludedMixed: number;
  excludedNoPrompts: number;
  minPerArm: number;
  verdict: string;
}

export const MIN_PER_ARM = 4;

export function buildComparison(sessions: SessionStats[], arms: Map<string, Arm>, opts: { server: string; project?: string | null; since?: string | null }): Comparison {
  const project = opts.project ?? null;
  const pool = sessions.filter((s) => !project || s.project === project);
  const withPrompts = pool.filter((s) => s.humanPrompts > 0);
  const label = `mcp__${opts.server}`;
  const labels = new Set([label, `mcp__${opts.server.replace(/-/g, '_')}`]);
  const callsOf = (s: SessionStats) => Object.entries(s.toolCalls).reduce((n, [k, v]) => n + (labels.has(k) ? v : 0), 0);
  const pick = (arm: Arm) => withPrompts.filter((s) => (arms.get(s.sessionId) ?? 'off') === arm);
  const on = armStats(pick('on'), callsOf);
  const off = armStats(pick('off'), callsOf);
  return {
    server: opts.server,
    project,
    since: opts.since ?? null,
    arms: { on, off },
    excludedMixed: pick('mixed').length,
    excludedNoPrompts: pool.length - withPrompts.length,
    minPerArm: MIN_PER_ARM,
    verdict: verdict(on, off),
  };
}

function armStats(list: SessionStats[], callsOf: (s: SessionStats) => number): ArmStats {
  const tokens = (s: SessionStats) => Object.values(s.tokensByModel).reduce((n, t) => n + t.input + t.output + t.cacheRead + t.cacheCreation, 0);
  const sum = (o: Record<string, number>) => Object.values(o).reduce((n, v) => n + v, 0);
  const edited = list.filter((s) => s.exploreBeforeEdit !== null);
  const editTurns = list.reduce((n, s) => n + s.editTurns, 0);
  const editRounds = list.reduce((n, s) => n + s.editRounds, 0);
  const calls = list.map(callsOf);
  return {
    sessions: list.length,
    sessionsWithEdits: edited.length,
    median: {
      costUSD: median(list.map((s) => s.costUSD).filter((v): v is number => v !== null), 2),
      tokens: median(list.map(tokens)),
      toolCalls: median(list.map((s) => sum(s.toolCalls))),
      resultChars: median(list.map((s) => sum(s.toolResultChars))),
      exploreCalls: median(edited.map((s) => s.exploreBeforeEdit?.calls ?? 0)),
      exploreChars: median(edited.map((s) => s.exploreBeforeEdit?.chars ?? 0)),
    },
    editTurns,
    editRounds,
    editRoundRate: editTurns ? Math.round((editRounds / editTurns) * 1000) / 1000 : null,
    serverCalls: calls.reduce((n, v) => n + v, 0),
    unusedSessions: calls.filter((v) => v === 0).length,
  };
}

/** ADR 0004 §7: keep if fewer tokens and search calls without more edits. Medians; needs MIN_PER_ARM sessions per arm. */
function verdict(on: ArmStats, off: ArmStats): string {
  if (on.sessions < MIN_PER_ARM || off.sessions < MIN_PER_ARM) {
    return `not enough data: ${on.sessions} session(s) with the server, ${off.sessions} without; need ${MIN_PER_ARM} in each`;
  }
  const lower = (a: number | null, b: number | null) => a !== null && b !== null && a < b;
  const fewerTokens = lower(on.median.tokens, off.median.tokens);
  const fewerSearch = lower(on.median.exploreCalls, off.median.exploreCalls);
  const noMoreEdits = on.editRoundRate === null || off.editRoundRate === null || on.editRoundRate <= off.editRoundRate;
  if (fewerTokens && fewerSearch && noMoreEdits) return 'keep: fewer tokens and search calls before the first edit, edit rounds not higher';
  const why = [!fewerTokens && 'tokens not lower', !fewerSearch && 'search before edit not lower', !noMoreEdits && 'more edit rounds'].filter(Boolean).join(', ');
  return `drop: ${why}`;
}

export function median(values: number[], digits = 0): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  const m = v.length % 2 ? (v[mid] as number) : ((v[mid - 1] as number) + (v[mid] as number)) / 2;
  const f = 10 ** digits;
  return Math.round(m * f) / f;
}

export function formatComparison(c: Comparison): string {
  const { on, off } = c.arms;
  const n = (v: number | null, prefix = '') => (v === null ? '—' : `${prefix}${v.toLocaleString('en-US')}`);
  const pct = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
  const L = [
    `# MCP A/B — ${c.server}`,
    '',
    `Scope: ${c.project ? `project ${c.project}` : 'all projects'}${c.since ? `, since ${c.since.slice(0, 10)}` : ''}. Arms come from transcripts (server tools added / never added). Medians per session.`,
    '',
    `**Verdict:** ${c.verdict}.`,
    '',
    '| Measure | With server | Without |',
    '| --- | ---: | ---: |',
    `| Sessions (with edits) | ${on.sessions} (${on.sessionsWithEdits}) | ${off.sessions} (${off.sessionsWithEdits}) |`,
    `| Cost, median | ${n(on.median.costUSD, '$')} | ${n(off.median.costUSD, '$')} |`,
    `| Tokens, median | ${n(on.median.tokens)} | ${n(off.median.tokens)} |`,
    `| Tool calls, median | ${n(on.median.toolCalls)} | ${n(off.median.toolCalls)} |`,
    `| Tool result chars, median | ${n(on.median.resultChars)} | ${n(off.median.resultChars)} |`,
    `| Read/Grep/Glob before first edit, median calls | ${n(on.median.exploreCalls)} | ${n(off.median.exploreCalls)} |`,
    `| … their result chars, median | ${n(on.median.exploreChars)} | ${n(off.median.exploreChars)} |`,
    `| Edit rounds | ${on.editRounds} of ${on.editTurns} (${pct(on.editRoundRate)}) | ${off.editRounds} of ${off.editTurns} (${pct(off.editRoundRate)}) |`,
    `| Server calls | ${on.serverCalls} (unused in ${on.unusedSessions} session(s)) | ${off.serverCalls} |`,
    '',
  ];
  const notes: string[] = [];
  if (c.excludedMixed) notes.push(`${c.excludedMixed} session(s) excluded: the server was switched off mid-session.`);
  if (c.excludedNoPrompts) notes.push(`${c.excludedNoPrompts} session(s) without human prompts excluded.`);
  if (off.serverCalls) notes.push('Server calls in the "without" arm — availability detection missed something; check the transcripts.');
  if (notes.length) L.push(...notes.map((x) => `- ${x}`), '');
  L.push(`Rule (ADR 0004 §7): keep if, with at least ${c.minPerArm} sessions per arm, the median tokens and searches before the first edit are lower and edit rounds are not higher.`);
  return L.join('\n') + '\n';
}
