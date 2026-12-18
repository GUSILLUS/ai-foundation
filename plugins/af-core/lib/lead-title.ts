import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { HookInput } from './shared/hook-runtime.ts';

/**
 * The lead's session title: `lead - <topic>` (the herdr sidebar shows `<folder> · <session title>`, so several leads of
 * one repository must differ by what they work on). The topic comes from, in order: the active pieces of the lead
 * ledger (`## <branch>` sections not yet merged), the handoff title that `AF_HANDOFF_FILE` pins, the first words of the
 * session's first prompt (only that one prompt can name the lead). Without any: `lead <terminal>`. SessionStart sets the first title; every UserPromptSubmit
 * re-reads the topic and answers only when the title changed. A title the user set (`/rename`, `--name`) is never
 * overridden. The prompt words stay in the session's state file and the title; they are never logged.
 */

const SESSION_TITLE_SOURCES = new Set(['startup', 'resume', 'fork']);
const PIECES_MAX = 48;
const PROMPT_MAX = 40;

const filled = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** Names of the ledger's active pieces: `## <type>/<name>` headings whose `- state:` is not `merged`, as `<name>`. */
export function ledgerPieces(text: string): string[] {
  const out: string[] = [];
  for (const section of text.split(/^## /m).slice(1)) {
    const lines = section.split(/\r?\n/);
    const heading = (lines[0] ?? '').trim();
    const state = lines.find((l) => /^-\s*state:/i.test(l))?.replace(/^-\s*state:\s*/i, '').trim().toLowerCase() ?? '';
    if (!heading || state.startsWith('merged')) continue;
    const name = heading.includes('/') ? heading.slice(heading.indexOf('/') + 1) : heading;
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** `a, b, +2` within `PIECES_MAX` characters. */
export function piecesTopic(pieces: string[]): string | undefined {
  if (pieces.length === 0) return undefined;
  let topic = '';
  let used = 0;
  for (const p of pieces) {
    const next = topic ? `${topic}, ${p}` : p;
    if (topic && next.length > PIECES_MAX) break;
    topic = next.slice(0, PIECES_MAX);
    used += 1;
  }
  return used < pieces.length ? `${topic}, +${pieces.length - used}` : topic;
}

/** The handoff title slug of a pinned handoff file (`<title-slug>-<session8>.md`). */
export function handoffTopic(env: NodeJS.ProcessEnv): string | undefined {
  if (!env.AF_HANDOFF_FILE) return undefined;
  const file = path.basename(env.AF_HANDOFF_FILE).replace(/\.md(\.done)?$/, '');
  return file.replace(/-[0-9a-f]{8}$/, '').replace(/-+/g, ' ').trim().slice(0, PROMPT_MAX) || undefined;
}

/** The first words of a prompt as a topic: code, links and markup dropped; nothing for a slash command or a stub. */
export function promptTopic(prompt: string): string | undefined {
  const text = prompt
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[`*_#>\[\]()|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length < 4 || text.startsWith('/')) return undefined;
  if (text.length <= PROMPT_MAX) return text;
  const cut = text.slice(0, PROMPT_MAX);
  const space = cut.lastIndexOf(' ');
  return (space >= 20 && text[PROMPT_MAX] !== ' ' ? cut.slice(0, space) : cut).trim();
}

export const composeTitle = (terminal: string, topic: string | undefined) => (topic ? `lead - ${topic}` : `lead ${terminal}`);

// ---------- state ----------

interface TitleState {
  terminal: string;
  ledger: string;
  /** The last title we emitted. */
  title?: string;
  /** The user set their own title: never touch it again. */
  custom?: boolean;
  promptTopic?: string;
  /** The first prompt was seen: only it can name the lead. */
  prompted?: boolean;
}

export function titleStateFile(sessionId: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CLAUDE_PLUGIN_DATA ?? path.join(tmpdir(), 'af-core'), 'lead-title', `${sessionId.replace(/[^\w-]/g, '_')}.json`);
}

function load(file: string): TitleState | undefined {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<TitleState>;
    return typeof v.terminal === 'string' && typeof v.ledger === 'string' ? (v as TitleState) : undefined;
  } catch {
    return undefined;
  }
}

function save(file: string, s: TitleState): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(s));
  } catch {
    // best-effort: without state the title is simply re-sent
  }
}

function readLedger(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

const topicOf = (s: TitleState, env: NodeJS.ProcessEnv) => piecesTopic(ledgerPieces(readLedger(s.ledger))) ?? handoffTopic(env) ?? s.promptTopic;

/** A session title that is not the one we set was set by the user. */
const userTitle = (input: HookInput, s: TitleState) => filled(input.session_title) && input.session_title !== s.title;

/**
 * SessionStart of a lead: remembers the lead for the prompt hook and returns the first title (startup, resume, fork),
 * or undefined (clear, compact, a custom title).
 */
export function startLeadTitle(input: HookInput, terminal: string, ledger: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (typeof input.session_id !== 'string') return undefined;
  const file = titleStateFile(input.session_id, env);
  const prev = load(file);
  const state: TitleState = { ...prev, terminal, ledger };
  if (prev?.custom || userTitle(input, state)) {
    save(file, { ...state, custom: true });
    return undefined;
  }
  if (typeof input.source !== 'string' || !SESSION_TITLE_SOURCES.has(input.source)) {
    save(file, state);
    return undefined;
  }
  const title = composeTitle(terminal, topicOf(state, env));
  save(file, { ...state, title });
  return title;
}

/** UserPromptSubmit: the new title when the topic changed since the last one we set; undefined otherwise. Never throws. */
export function promptLeadTitle(input: HookInput, env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    if (typeof input.session_id !== 'string') return undefined;
    const file = titleStateFile(input.session_id, env);
    const state = load(file);
    if (!state || state.custom) return undefined; // not a lead, or the user's own title
    if (userTitle(input, state)) {
      save(file, { ...state, custom: true });
      return undefined;
    }
    const next = { ...state, prompted: true };
    if (!state.prompted && !topicOf(state, env) && typeof input.prompt === 'string') next.promptTopic = promptTopic(input.prompt);
    const title = composeTitle(state.terminal, topicOf(next, env));
    if (title === state.title) {
      if (!state.prompted) save(file, next);
      return undefined;
    }
    save(file, { ...next, title });
    return title;
  } catch {
    return undefined;
  }
}
