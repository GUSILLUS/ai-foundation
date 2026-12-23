import path from 'node:path';
import { projectLabel } from './metrics.ts';
import { getPath, readLines } from './transcripts.ts';

/**
 * Response style measurement (Stage 3 plan, step 1): the `af-core` output style `i-have-adhd` against the replies
 * before and after the date it shipped. A reply is the last assistant text of a human turn — the text the user reads.
 * Reply text lives only in memory while one reply is checked; the result holds counts, shares and lengths only.
 */

/** Style rule 10, forbidden openers: checked on the first non-empty line. */
const OPENER = /^(?:great question|let me\b|i['’]ll\b|sure!|looking at your\b|to answer your question\b)/i;
/** Style rule 10, forbidden closers: checked in the last paragraph. */
const CLOSER = /let me know if|hope this helps|happy to clarify|feel free to ask/i;
const NUMBERED = /^(\s*)\d{1,3}[.)]\s+\S/;
const BULLET = /^(\s*)[-*+]\s+\S/;
const FENCE = /^\s*(```|~~~)/;
const HUMAN_PROMPT_SOURCES = new Set(['typed', 'suggestion_accepted']);

export interface ReplyTraits {
  chars: number;
  opener: boolean;
  closer: boolean;
  numberedList: boolean;
  /** A list with more than five items in one run (style rule 9). */
  longList: boolean;
  /** The first line is a code block or holds an inline code span — a command, path or snippet (rule 1, rough proxy). */
  actionFirst: boolean;
}

/** Style traits of one reply. Only booleans and the length leave this function. */
export function replyTraits(text: string): ReplyTraits {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const first = (lines.find((l) => l.trim() !== '') ?? '').trim();
  const firstPlain = first.replace(/^(?:#{1,6}\s+|>\s*|[*_]{1,3})+/, '').trim();
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const last = paragraphs[paragraphs.length - 1] ?? '';
  const lists = listRuns(lines);
  return {
    chars: text.length,
    opener: OPENER.test(firstPlain),
    closer: CLOSER.test(last),
    numberedList: lists.some((r) => r.kind === 'numbered'),
    longList: lists.some((r) => r.items > 5),
    actionFirst: FENCE.test(first) || /`[^`\n]+`/.test(first),
  };
}

interface ListRun {
  kind: 'numbered' | 'bullet';
  items: number;
}

/**
 * Top-level list runs outside code fences. A run goes on across blank lines and indented lines (nested items,
 * continuations) and ends at any other unindented line or a switch between numbered and bulleted items.
 */
function listRuns(lines: string[]): ListRun[] {
  const runs: ListRun[] = [];
  let cur: ListRun | null = null;
  let fenced = false;
  for (const line of lines) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      cur = null;
      continue;
    }
    if (fenced) continue;
    if (line.trim() === '') continue;
    const n = NUMBERED.exec(line);
    const b = n ? null : BULLET.exec(line);
    const m = n ?? b;
    const indent = m ? (m[1] as string).length : (/^\s*/.exec(line)?.[0].length ?? 0);
    if (m && indent < 2) {
      const kind = n ? 'numbered' : 'bullet';
      if (!cur || cur.kind !== kind) runs.push((cur = { kind, items: 0 }));
      cur.items++;
    } else if (indent < 2) {
      cur = null;
    }
  }
  return runs;
}

export interface Reply {
  /** Timestamp of the reply's last record (ISO). */
  at: string;
  project: string;
  traits: ReplyTraits;
}

interface TurnState {
  project: string;
  labelled: boolean;
  open: boolean;
  /** Last main-thread assistant message with text in the open turn: its id, text parts and time. */
  lastId: string | null;
  parts: string[];
  at: string;
}

/** Collects one reply per human turn: the last main-thread assistant message that holds text. */
export async function collectReplies(files: string[], projectsDir: string): Promise<Reply[]> {
  // Pre-pass, as in metrics.ts: sessions that label prompts with origin.kind; there an unlabeled record is not human.
  const labelledSessions = new Set<string>();
  for (const file of files) {
    for await (const line of readLines(file)) {
      if (line.kind !== 'record') continue;
      const r = line.record;
      if (r.type === 'user' && typeof r.sessionId === 'string' && typeof getPath(r, 'origin.kind') === 'string') labelledSessions.add(r.sessionId);
    }
  }

  const seenUuid = new Set<string>();
  const sessions = new Map<string, TurnState>();
  const out: Reply[] = [];
  const close = (s: TurnState) => {
    if (s.open && s.lastId !== null && s.parts.length > 0) out.push({ at: s.at, project: s.project, traits: replyTraits(s.parts.join('\n\n')) });
    s.open = false;
    s.lastId = null;
    s.parts = [];
    s.at = '';
  };

  for (const file of files) {
    const projectDir = path.relative(projectsDir, file).split(/[\\/]/)[0] ?? '<unknown>';
    for await (const line of readLines(file)) {
      if (line.kind !== 'record') continue;
      const r = line.record;
      if ((r.type !== 'user' && r.type !== 'assistant') || typeof r.sessionId !== 'string') continue;
      if (r.isSidechain === true) continue;
      if (typeof r.uuid === 'string') {
        if (seenUuid.has(r.uuid)) continue; // a history copy after /branch, fork or resume
        seenUuid.add(r.uuid);
      }
      let s = sessions.get(r.sessionId);
      if (!s) sessions.set(r.sessionId, (s = { project: projectDir, labelled: false, open: false, lastId: null, parts: [], at: '' }));
      if (!s.labelled && typeof r.cwd === 'string' && r.cwd !== '') {
        s.project = projectLabel(r.cwd);
        s.labelled = true;
      }
      if (r.type === 'user') {
        if (isHumanPrompt(r, labelledSessions.has(r.sessionId))) {
          close(s);
          s.open = true;
        }
        continue;
      }
      if (!s.open || r.isApiErrorMessage === true || getPath(r, 'message.model') === '<synthetic>') continue;
      const text = textOf(r);
      if (text === '') continue;
      const id = getPath(r, 'message.id');
      const key = typeof id === 'string' ? id : `uuid:${String(r.uuid)}`;
      if (key !== s.lastId) {
        s.lastId = key;
        s.parts = [];
      }
      s.parts.push(text);
      if (typeof r.timestamp === 'string' && !Number.isNaN(Date.parse(r.timestamp))) s.at = new Date(r.timestamp).toISOString();
    }
  }
  for (const s of sessions.values()) close(s);
  return out.filter((r) => r.at !== '').sort((a, b) => a.at.localeCompare(b.at));
}

/** Human prompt by the same rules as metrics.ts (ADR 0002, "Human prompt"). */
function isHumanPrompt(r: Record<string, unknown>, sessionLabelled: boolean): boolean {
  const c = getPath(r, 'message.content');
  if (Array.isArray(c) && c.some((b) => getPath(b, 'type') === 'tool_result')) return false;
  if (r.isMeta === true || r.isCompactSummary === true) return false;
  const kind = getPath(r, 'origin.kind');
  if (typeof kind === 'string') return kind === 'human';
  if (typeof r.promptSource === 'string') return HUMAN_PROMPT_SOURCES.has(r.promptSource);
  return !sessionLabelled;
}

function textOf(r: Record<string, unknown>): string {
  const c = getPath(r, 'message.content');
  if (typeof c === 'string') return c.trim();
  if (!Array.isArray(c)) return '';
  return c
    .map((b) => (getPath(b, 'type') === 'text' && typeof getPath(b, 'text') === 'string' ? (getPath(b, 'text') as string) : ''))
    .filter((t) => t.trim() !== '')
    .join('\n\n')
    .trim();
}

export interface PeriodStats {
  turns: number;
  chars: { median: number | null; p90: number | null };
  /** Shares 0…1 of `turns`; null when the period has no turns. */
  shares: { opener: number | null; closer: number | null; numberedList: number | null; longList: number | null; actionFirst: number | null };
  counts: { opener: number; closer: number; numberedList: number; longList: number; actionFirst: number };
}

export interface StyleReport {
  generatedAt: string;
  analyzer: string;
  /** Replies at or after this time are "after" (ISO). */
  cutoff: string;
  since: string | null;
  anonymized: boolean;
  periods: { before: PeriodStats; after: PeriodStats };
  /** Turns per project and period: counts only. */
  byProject: Record<string, { before: number; after: number }>;
}

export function buildStyleReport(
  replies: Reply[],
  opts: { cutoff: string; since?: string; anonymize?: boolean; analyzer: string },
): StyleReport {
  const labels = new Map<string, string>();
  const project = (name: string) => {
    if (!opts.anonymize) return name;
    if (!labels.has(name)) labels.set(name, `project-${labels.size + 1}`);
    return labels.get(name)!;
  };
  const kept = opts.since ? replies.filter((r) => r.at >= opts.since!) : replies;
  const before = kept.filter((r) => r.at < opts.cutoff);
  const after = kept.filter((r) => r.at >= opts.cutoff);
  const byProject: Record<string, { before: number; after: number }> = {};
  for (const r of kept) {
    const row = (byProject[project(r.project)] ??= { before: 0, after: 0 });
    if (r.at < opts.cutoff) row.before++;
    else row.after++;
  }
  return {
    generatedAt: new Date().toISOString(),
    analyzer: opts.analyzer,
    cutoff: opts.cutoff,
    since: opts.since ?? null,
    anonymized: Boolean(opts.anonymize),
    periods: { before: periodStats(before), after: periodStats(after) },
    byProject: Object.fromEntries(Object.entries(byProject).sort(([a], [b]) => a.localeCompare(b))),
  };
}

export function periodStats(replies: Reply[]): PeriodStats {
  const keys = ['opener', 'closer', 'numberedList', 'longList', 'actionFirst'] as const;
  const counts = { opener: 0, closer: 0, numberedList: 0, longList: 0, actionFirst: 0 };
  for (const r of replies) for (const k of keys) if (r.traits[k]) counts[k]++;
  const n = replies.length;
  const share = (c: number) => (n === 0 ? null : Math.round((c / n) * 1e4) / 1e4);
  const lengths = replies.map((r) => r.traits.chars).sort((a, b) => a - b);
  return {
    turns: n,
    chars: { median: percentile(lengths, 0.5), p90: percentile(lengths, 0.9) },
    shares: { opener: share(counts.opener), closer: share(counts.closer), numberedList: share(counts.numberedList), longList: share(counts.longList), actionFirst: share(counts.actionFirst) },
    counts,
  };
}

/** Nearest-rank percentile of a sorted list; null for an empty one. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] as number;
}

export function formatStyleReport(r: StyleReport): string {
  const pct = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
  const num = (v: number | null) => (v === null ? '—' : String(v));
  const b = r.periods.before;
  const a = r.periods.after;
  const row = (label: string, x: string, y: string) => `| ${label} | ${x} | ${y} |`;
  const lines = [
    '# Response style: before and after',
    '',
    `Cutoff ${r.cutoff.slice(0, 10)}${r.since ? ` · since ${r.since.slice(0, 10)}` : ''} · generated ${r.generatedAt} · ${r.analyzer}${r.anonymized ? ' · projects anonymized' : ''}`,
    '',
    'A turn is a human prompt; its reply is the last main-thread assistant text of the turn. Counts, shares and lengths only.',
    '',
    `| Metric | Before | After |`,
    `|---|---|---|`,
    row('Turns', String(b.turns), String(a.turns)),
    row('Reply length, median chars', num(b.chars.median), num(a.chars.median)),
    row('Reply length, p90 chars', num(b.chars.p90), num(a.chars.p90)),
    row('Forbidden opener (rule 10)', pct(b.shares.opener), pct(a.shares.opener)),
    row('Forbidden closer (rule 10)', pct(b.shares.closer), pct(a.shares.closer)),
    row('Numbered list (rule 2)', pct(b.shares.numberedList), pct(a.shares.numberedList)),
    row('List over 5 items (rule 9)', pct(b.shares.longList), pct(a.shares.longList)),
    row('First line is code or a backticked command/path (rule 1, proxy)', pct(b.shares.actionFirst), pct(a.shares.actionFirst)),
    '',
    '## Turns by project',
    '',
    '| Project | Before | After |',
    '|---|---|---|',
    ...Object.entries(r.byProject).map(([p, c]) => `| ${p.replace(/\|/g, '\\|')} | ${c.before} | ${c.after} |`),
    '',
  ];
  return lines.join('\n');
}

