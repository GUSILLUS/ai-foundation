import path from 'node:path';
import { getPath, readLines } from './transcripts.ts';

/**
 * Metrics baseline from transcripts (ADR 0002, items 3–5).
 *
 * Only assistant, user, system and cost-state records are read, and only the fields from the ADR definitions.
 * From tool inputs — the skill name, subagent type and the path of the changed file;
 * the path lives only in memory as a key for "re-edited files" and is never printed.
 */

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
/** Search and reading — what the card and knowledge base should reduce (ADR 0004, item 9). */
const EXPLORE_TOOLS = new Set(['Read', 'Grep', 'Glob']);
/** Knowledge record: `…/ai-foundation-data/projects/<client>/<project|_shared>/knowledge/<path>.md`. */
const KNOWLEDGE_PATH = /ai-foundation-data[\\/]projects[\\/][^\\/]+[\\/]([^\\/]+)[\\/]knowledge[\\/](.+)\.md$/;
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const SAFE = /^[\w.:+@<>-]{1,80}$/;
/** Our hook's name in a denial reason: `[af-plugin/hook]`, and the guard's rule after it: `[af-controls/guard] secrets-bash: …`. */
const HOOK_MARKER = /\[(af-[a-z0-9-]{1,40}\/[a-z0-9-]{1,40})\](?: ([a-z][a-z0-9-]{1,40}):)?/;

/** `af-controls/guard secrets-bash` from a guard denial, `af-controls/env-guard` from an older one, or null. */
export function hookName(text: string): string | null {
  const m = HOOK_MARKER.exec(text);
  if (!m) return null;
  return m[2] ? `${m[1]} ${m[2]}` : (m[1] as string);
}

/** Tool result text: a string or an array of `{type: 'text', text}` blocks. */
function resultText(block: Record<string, unknown>): string {
  const c = block.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n');
  return '';
}
/** promptSource values that mean human input — for versions without origin.kind. */
const HUMAN_PROMPT_SOURCES = new Set(['typed', 'suggestion_accepted']);

export interface TokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  thinking: number;
}

export interface SessionStats {
  sessionId: string;
  project: string;
  entrypoint: string;
  start: string;
  end: string;
  versions: string[];
  humanPrompts: number;
  /** Rule by which a human prompt was recognized: origin, promptSource or fallback (neither field). */
  promptBasis: Record<string, number>;
  otherPrompts: Record<string, number>;
  /** user records without tool results dropped as service records: meta, compact-summary, sidechain. */
  excludedUserRecords: Record<string, number>;
  /** Diagnostics of unlabeled prompts: rule, Claude Code version and content shape (no text). */
  fallbackPrompts: Record<string, number>;
  responses: number;
  subagentResponses: number;
  tokensByModel: Record<string, TokenTotals>;
  costUSD: number | null;
  activeMs: number;
  toolCalls: Record<string, number>;
  skills: Record<string, number>;
  subagents: Record<string, number>;
  toolErrors: Record<string, number>;
  apiErrors: Record<string, number>;
  hookErrors: number;
  rejections: Record<string, number>;
  compactions: Record<string, number>;
  turns: number;
  editTurns: number;
  editRounds: number;
  filesEdited: number;
  filesReedited: number;
  /** Tool result volume in characters (text blocks), by tool. */
  toolResultChars: Record<string, number>;
  /** Main-session Read/Grep/Glob before the first successful edit; null — no edits in the session. */
  exploreBeforeEdit: { calls: number; chars: number } | null;
  /** Knowledge records read: `project: branch/record` or `client: …` — without client or project names. */
  knowledgeReads: Record<string, number>;
}

interface PendingTool {
  name: string;
  turn: number;
  fileKey?: string;
  readPath?: string;
}

interface SessionState {
  stats: SessionStats;
  /** Whether the project label was taken from cwd (otherwise — the transcript folder name). */
  labelled: boolean;
  turn: number;
  tools: Map<string, PendingTool>;
  editTurnSet: Set<number>;
  fileTurns: Map<string, Set<number>>;
  costByProcess: Map<string, number>;
  firstEditDone: boolean;
  explore: { calls: number; chars: number };
}

export interface CollectOptions {
  /** Sessions that started earlier are ignored (ISO date). */
  since?: string;
}

/** Collects per-session stats from all files. Deduplication is global (ADR 0002, item 1). */
export async function collectSessions(files: string[], projectsDir: string, opts: CollectOptions = {}): Promise<SessionStats[]> {
  const seenUuid = new Set<string>();
  const seenMessage = new Set<string>();
  const seenTool = new Set<string>();
  const sessions = new Map<string, SessionState>();

  // Pre-pass: which sessions already label prompts with origin.kind (ADR 0002, "Human prompt").
  const labelledSessions = new Set<string>();
  for (const file of files) {
    for await (const line of readLines(file)) {
      if (line.kind !== 'record') continue;
      const r = line.record;
      if (r.type === 'user' && typeof r.sessionId === 'string' && typeof getPath(r, 'origin.kind') === 'string') labelledSessions.add(r.sessionId);
    }
  }

  for (const file of files) {
    const projectDir = path.relative(projectsDir, file).split(/[\\/]/)[0] ?? '<unknown>';
    for await (const line of readLines(file)) {
      if (line.kind !== 'record') continue;
      const r = line.record;
      const type = r.type;
      if (type !== 'user' && type !== 'assistant' && type !== 'system' && type !== 'cost-state') continue;
      if (typeof r.sessionId !== 'string') continue;
      if (typeof r.uuid === 'string') {
        if (seenUuid.has(r.uuid)) continue; // a history copy after /branch, fork or resume
        seenUuid.add(r.uuid);
      }
      const s = sessionFor(sessions, r, projectDir);
      if (typeof r.timestamp === 'string' && !Number.isNaN(Date.parse(r.timestamp))) {
        const ts = new Date(r.timestamp).toISOString();
        if (!s.stats.start || ts < s.stats.start) s.stats.start = ts;
        if (!s.stats.end || ts > s.stats.end) s.stats.end = ts;
      }
      if (typeof r.version === 'string' && SAFE.test(r.version) && !s.stats.versions.includes(r.version)) s.stats.versions.push(r.version);
      if (typeof r.entrypoint === 'string' && SAFE.test(r.entrypoint) && s.stats.entrypoint === 'unknown') s.stats.entrypoint = r.entrypoint;
      if (!s.labelled && typeof r.cwd === 'string' && r.cwd !== '') {
        s.stats.project = projectLabel(r.cwd);
        s.labelled = true;
      }

      if (type === 'user') onUser(s, r, labelledSessions.has(r.sessionId));
      else if (type === 'assistant') onAssistant(s, r, seenMessage, seenTool);
      else if (type === 'system') onSystem(s, r);
      else onCost(s, r);
    }
  }

  const out: SessionStats[] = [];
  for (const s of sessions.values()) {
    finalize(s);
    if (opts.since && s.stats.start && s.stats.start < opts.since) continue;
    out.push(s.stats);
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

function sessionFor(map: Map<string, SessionState>, r: Record<string, unknown>, projectDir: string): SessionState {
  const id = r.sessionId as string;
  let s = map.get(id);
  if (!s) {
    s = {
      stats: {
        sessionId: id,
        project: '<unknown>',
        entrypoint: 'unknown',
        start: '',
        end: '',
        versions: [],
        humanPrompts: 0,
        promptBasis: {},
        otherPrompts: {},
        excludedUserRecords: {},
        fallbackPrompts: {},
        responses: 0,
        subagentResponses: 0,
        tokensByModel: {},
        costUSD: null,
        activeMs: 0,
        toolCalls: {},
        skills: {},
        subagents: {},
        toolErrors: {},
        apiErrors: {},
        hookErrors: 0,
        rejections: {},
        compactions: {},
        turns: 0,
        editTurns: 0,
        editRounds: 0,
        filesEdited: 0,
        filesReedited: 0,
        toolResultChars: {},
        exploreBeforeEdit: null,
        knowledgeReads: {},
      },
      labelled: false,
      turn: 0,
      tools: new Map(),
      editTurnSet: new Set(),
      fileTurns: new Map(),
      costByProcess: new Map(),
      firstEditDone: false,
      explore: { calls: 0, chars: 0 },
    };
    s.stats.project = projectDir; // fallback label; refined from cwd
    map.set(id, s);
  }
  return s;
}

/** Project label — the last part of the working folder. Names stay local (ADR 0002, item 5). */
export function projectLabel(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

/** Message content shape without text: `string` or a list of block types, e.g. `text+image`. */
export function contentShape(r: Record<string, unknown>): string {
  const c = getPath(r, 'message.content');
  if (typeof c === 'string') return 'string';
  if (!Array.isArray(c)) return 'none';
  const types = [...new Set(c.map((b) => getPath(b, 'type')).map((t) => (typeof t === 'string' && SAFE.test(t) ? t : 'other')))];
  return types.join('+') || 'empty';
}

function contentBlocks(r: Record<string, unknown>): Record<string, unknown>[] {
  const c = getPath(r, 'message.content');
  return Array.isArray(c) ? c.filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null) : [];
}

function onUser(s: SessionState, r: Record<string, unknown>, sessionLabelled: boolean): void {
  const blocks = contentBlocks(r);
  const results = blocks.filter((b) => b.type === 'tool_result');

  if (results.length > 0) {
    const decision = getPath(r, 'permissionDecision.decision');
    if (decision === 'reject') {
      const parts = ['permissionDecision.source', 'permissionDecision.reasonCode', 'permissionDecision.classifierCategory']
        .map((p) => getPath(r, p))
        .map((v) => (typeof v === 'string' && SAFE.test(v) ? v : null))
        .filter(Boolean);
      if (getPath(r, 'permissionDecision.source') === 'hook') {
        // Our hooks write their name into the denial reason (shared/hook-runtime.ts): `[af-controls/guard] <rule>: …`;
        // older transcripts have `[af-controls/env-guard] …` without a rule.
        const name = hookName(results.map(resultText).join('\n'));
        if (name) parts.push(name);
      }
      bump(s.stats.rejections, parts.join(' / ') || 'unknown');
    }
    for (const res of results) {
      const id = typeof res.tool_use_id === 'string' ? res.tool_use_id : '';
      const tool = s.tools.get(id);
      if (tool) {
        const size = resultText(res).length;
        s.stats.toolResultChars[toolLabel(tool.name)] = (s.stats.toolResultChars[toolLabel(tool.name)] ?? 0) + size;
        if (!s.firstEditDone && r.isSidechain !== true && EXPLORE_TOOLS.has(tool.name)) {
          s.explore.calls++;
          s.explore.chars += size;
        }
        const k = tool.readPath && res.is_error !== true ? KNOWLEDGE_PATH.exec(tool.readPath) : null;
        if (k) bump(s.stats.knowledgeReads, `${k[1] === '_shared' ? 'client' : 'project'}: ${(k[2] as string).replace(/\\/g, '/')}`);
      }
      if (res.is_error === true) {
        bump(s.stats.toolErrors, tool?.name ?? 'unknown');
      } else if (tool && EDIT_TOOLS.has(tool.name) && decision !== 'reject' && r.isSidechain !== true) {
        s.editTurnSet.add(tool.turn);
        s.firstEditDone = true;
        if (tool.fileKey) {
          let turns = s.fileTurns.get(tool.fileKey);
          if (!turns) s.fileTurns.set(tool.fileKey, (turns = new Set()));
          turns.add(tool.turn);
        }
      }
      s.tools.delete(id);
    }
    return;
  }

  const kind = getPath(r, 'origin.kind');
  const originTag = typeof kind === 'string' && SAFE.test(kind) ? `(${kind})` : '';
  if (r.isSidechain === true) return bump(s.stats.excludedUserRecords, `sidechain${originTag}`);
  if (r.isMeta === true) return bump(s.stats.excludedUserRecords, `meta${originTag}`);
  if (r.isCompactSummary === true) return bump(s.stats.excludedUserRecords, `compact-summary${originTag}`);
  const source = r.promptSource;
  const basis = typeof kind === 'string' ? 'origin' : typeof source === 'string' ? 'promptSource' : 'fallback';
  // The fallback rule — only for sessions where origin.kind did not exist yet (old Claude Code versions).
  // In labeled sessions a record without labels was not created by a human: an interruption, an expanded command, etc.
  if (basis === 'fallback' && sessionLabelled) {
    bump(s.stats.otherPrompts, 'unlabeled');
    bump(s.stats.fallbackPrompts, `unlabeled · ${typeof r.version === 'string' && SAFE.test(r.version) ? r.version : 'no-version'} · ${contentShape(r)}`);
    return;
  }
  const human = basis === 'origin' ? kind === 'human' : basis === 'promptSource' ? HUMAN_PROMPT_SOURCES.has(source as string) : true;
  if (human) {
    s.stats.humanPrompts++;
    bump(s.stats.promptBasis, basis);
    if (basis === 'fallback') bump(s.stats.fallbackPrompts, `${typeof r.version === 'string' && SAFE.test(r.version) ? r.version : 'no-version'} · ${contentShape(r)}`);
    s.turn++;
  } else {
    bump(s.stats.otherPrompts, typeof kind === 'string' && SAFE.test(kind) ? kind : typeof source === 'string' && SAFE.test(source) ? source : 'other');
  }
}

function onAssistant(s: SessionState, r: Record<string, unknown>, seenMessage: Set<string>, seenTool: Set<string>): void {
  const model = getPath(r, 'message.model');
  const id = getPath(r, 'message.id');
  if (r.isApiErrorMessage === true || model === '<synthetic>') {
    const err = typeof r.error === 'string' && SAFE.test(r.error) ? r.error : 'unknown';
    if (typeof id !== 'string' || !seenMessage.has(id)) bump(s.stats.apiErrors, err);
    if (typeof id === 'string') seenMessage.add(id);
    return;
  }
  if (typeof id === 'string' && !seenMessage.has(id)) {
    seenMessage.add(id);
    if (r.isSidechain === true) s.stats.subagentResponses++;
    else s.stats.responses++;
    const m = typeof model === 'string' && SAFE.test(model) ? model : 'unknown';
    const t = (s.stats.tokensByModel[m] ??= { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, thinking: 0 });
    t.input += num(getPath(r, 'message.usage.input_tokens'));
    t.output += num(getPath(r, 'message.usage.output_tokens'));
    t.cacheRead += num(getPath(r, 'message.usage.cache_read_input_tokens'));
    t.cacheCreation += num(getPath(r, 'message.usage.cache_creation_input_tokens'));
    t.thinking += num(getPath(r, 'message.usage.output_tokens_details.thinking_tokens'));
  }
  for (const b of contentBlocks(r)) {
    if (b.type !== 'tool_use' || typeof b.id !== 'string' || typeof b.name !== 'string') continue;
    if (seenTool.has(b.id)) continue;
    seenTool.add(b.id);
    const name = b.name;
    bump(s.stats.toolCalls, toolLabel(name));
    const input = typeof b.input === 'object' && b.input !== null ? (b.input as Record<string, unknown>) : {};
    if (name === 'Skill' && typeof input.skill === 'string' && SAFE.test(input.skill)) bump(s.stats.skills, input.skill);
    if (AGENT_TOOLS.has(name)) bump(s.stats.subagents, typeof input.subagent_type === 'string' && SAFE.test(input.subagent_type) ? input.subagent_type : 'general-purpose');
    const pending: PendingTool = { name, turn: s.turn };
    if (name === 'Read' && typeof input.file_path === 'string') pending.readPath = input.file_path; // in memory only
    if (EDIT_TOOLS.has(name)) {
      const p = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : undefined;
      if (p) pending.fileKey = p; // a key in memory only
    }
    s.tools.set(b.id, pending);
  }
}

/** MCP tools are grouped by server: mcp__jira__get → mcp__jira. */
export function toolLabel(name: string): string {
  if (name.startsWith('mcp__')) {
    const server = name.split('__')[1];
    return server && SAFE.test(server) ? `mcp__${server}` : 'mcp__other';
  }
  return SAFE.test(name) ? name : 'other';
}

function onSystem(s: SessionState, r: Record<string, unknown>): void {
  if (r.subtype === 'turn_duration') s.stats.activeMs += num(r.durationMs);
  else if (r.subtype === 'compact_boundary') {
    const trigger = getPath(r, 'compactMetadata.trigger');
    bump(s.stats.compactions, typeof trigger === 'string' && SAFE.test(trigger) ? trigger : 'unknown');
  } else if (r.subtype === 'stop_hook_summary' && Array.isArray(r.hookErrors)) s.stats.hookErrors += r.hookErrors.length;
}

/** cost-state — cumulative snapshots of one process; take the max per process and sum processes. */
function onCost(s: SessionState, r: Record<string, unknown>): void {
  if (typeof r.totalCostUSD !== 'number') return;
  const key = String(r.startTime ?? '');
  s.costByProcess.set(key, Math.max(s.costByProcess.get(key) ?? 0, r.totalCostUSD));
}

function finalize(s: SessionState): void {
  const st = s.stats;
  st.turns = s.turn;
  const edits = [...s.editTurnSet].filter((t) => t > 0).sort((a, b) => a - b);
  st.editTurns = edits.length;
  st.editRounds = edits.filter((t) => s.editTurnSet.has(t - 1) && t - 1 > 0).length;
  st.filesEdited = s.fileTurns.size;
  st.filesReedited = [...s.fileTurns.values()].filter((turns) => turns.size >= 2).length;
  if (s.costByProcess.size > 0) st.costUSD = round([...s.costByProcess.values()].reduce((a, b) => a + b, 0));
  st.exploreBeforeEdit = s.firstEditDone ? { ...s.explore } : null;
  s.fileTurns.clear(); // paths never leave collection
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function round(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

function bump(map: Record<string, number>, key: string, by = 1): void {
  map[key] = (map[key] ?? 0) + by;
}
