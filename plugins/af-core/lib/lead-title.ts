import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { shortSession, type HookInput } from './shared/hook-runtime.ts';
import { dataDir } from './shared/project-registry.ts';

/**
 * The lead's session title: `lead - <topic>` (the herdr sidebar shows `<folder> · <session title>`, so several leads of
 * one repository must differ by what they work on). The topic comes from, in order: the theme the lead session wrote
 * itself (`scripts/lead-title.ts`), the active pieces of the lead ledger (`## <branch>` sections not yet merged), the
 * handoff title that `AF_HANDOFF_FILE` pins, the first words of the session's first prompt (only that one prompt can
 * name the lead). Without any: `lead <terminal>`. SessionStart sets the first title; every UserPromptSubmit re-reads the
 * topic and answers only when the title changed, and asks a lead without a theme to set one. A title the user set
 * (`/rename`, `--name`) is never overridden. No model or network call: the lead is the AI that writes the theme.
 *
 * A theme is stored per session id in the data folder (a script run from Bash sees the session id, not
 * CLAUDE_PLUGIN_DATA). A new session takes the theme of the session it continues: after `/clear` the previous session of
 * this terminal, after a relay restart (a new terminal) the session whose id ends the pinned handoff's file name.
 * The theme and the prompt words stay in these files and the title; they are never logged.
 */

const SESSION_TITLE_SOURCES = new Set(['startup', 'resume', 'fork']);
const PIECES_MAX = 48;
const PROMPT_MAX = 40;
const THEME_MAX = 40;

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
  // A lead's handoff may be named after our own title: neither its `lead` prefix nor a bare `lead <terminal>` is a topic.
  const slug = file.replace(/-[0-9a-f]{8}$/, '');
  if (slug === 'session' || /^lead-t\d[0-9a-z]*$/.test(slug)) return undefined;
  return slug.replace(/^(lead-+)+/, '').replace(/-+/g, ' ').trim().slice(0, PROMPT_MAX) || undefined;
}

/** At most `max` characters, cut between words when the cut leaves at least half of them. */
function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space >= max / 2 && text[max] !== ' ' ? cut.slice(0, space) : cut).trim();
}

/** A theme as the title takes it: the first line, no control or format characters, no `lead -` of its own, capped. */
export function cleanTheme(raw: string): string | undefined {
  const line = raw.split(/[\r\n\u2028\u2029]+/).find((l) => l.trim()) ?? '';
  const text = line
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/ +/g, ' ')
    .trim()
    .replace(/^(lead\s*[-–—:]\s*)+/i, '');
  return cutAtWord(text, THEME_MAX) || undefined;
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
  return cutAtWord(text, PROMPT_MAX);
}

export const composeTitle = (terminal: string, topic: string | undefined) => (topic ? `lead - ${topic}` : `lead ${terminal}`);

// ---------- script paths ----------

/**
 * A plugin script as a lead runs it in `node <path>`: forward slashes, because the Bash tool on Windows (Git Bash)
 * drops the backslashes of an unquoted path.
 */
export const commandPath = (pluginRoot: string, script: string, p: path.PlatformPath = path) => p.join(pluginRoot, 'scripts', script).replaceAll('\\', '/');

// ---------- theme ----------

const safeId = (id: string) => id.replace(/[^\w-]/g, '_');
const themeDir = (env: NodeJS.ProcessEnv) => path.join(dataDir(env), 'lead-themes');
const themeFile = (sessionId: string, env: NodeJS.ProcessEnv) => path.join(themeDir(env), `${safeId(sessionId)}.txt`);

export function readTheme(sessionId: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    return cleanTheme(readFileSync(themeFile(sessionId, env), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Stores the theme of a session; returns it as stored, undefined when nothing is left of it. Throws when unwritable. */
export function writeTheme(sessionId: string, raw: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const theme = cleanTheme(raw);
  if (!theme) return undefined;
  mkdirSync(themeDir(env), { recursive: true });
  writeFileSync(themeFile(sessionId, env), `${theme}\n`);
  return theme;
}

/** The theme of the session a pinned handoff came from: its file is `<slug>-<session8>.md` (a fork's ends in a time). */
function handoffTheme(env: NodeJS.ProcessEnv): string | undefined {
  const session8 = path.basename(env.AF_HANDOFF_FILE ?? '').match(/-([0-9a-f]{8})\.md(?:\.done)?$/)?.[1];
  if (!session8) return undefined;
  try {
    const name = readdirSync(themeDir(env)).find((n) => n.endsWith('.txt') && shortSession(n) === session8);
    return name ? readTheme(name.slice(0, -'.txt'.length), env) : undefined;
  } catch {
    return undefined;
  }
}

// ---------- state ----------

interface TitleState {
  terminal: string;
  ledger: string;
  /** The last title we emitted. */
  title?: string;
  /** The user set their own title: never touch it again. */
  custom?: boolean;
  promptTopic?: string;
  /** The theme taken from the previous session, until the first prompt has named it to the lead. */
  carried?: string;
  /** The first prompt was seen: only it can name the lead. */
  prompted?: boolean;
}

const stateDir = (env: NodeJS.ProcessEnv) => path.join(env.CLAUDE_PLUGIN_DATA ?? path.join(tmpdir(), 'af-core'), 'lead-title');

export function titleStateFile(sessionId: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(stateDir(env), `${safeId(sessionId)}.json`);
}

/** The latest lead session of a terminal: the one `/clear` there continues. */
interface TerminalRecord {
  session: string;
  ledger: string;
}

const terminalFile = (terminal: string, env: NodeJS.ProcessEnv) => path.join(stateDir(env), `terminal-${safeId(terminal)}.json`);

function previousSession(terminal: string, ledger: string, env: NodeJS.ProcessEnv): string | undefined {
  try {
    const r = JSON.parse(readFileSync(terminalFile(terminal, env), 'utf8')) as Partial<TerminalRecord>;
    return typeof r.session === 'string' && r.ledger === ledger ? r.session : undefined;
  } catch {
    return undefined;
  }
}

function load(file: string): TitleState | undefined {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<TitleState>;
    return typeof v.terminal === 'string' && typeof v.ledger === 'string' ? (v as TitleState) : undefined;
  } catch {
    return undefined;
  }
}

function save(file: string, s: TitleState | TerminalRecord): void {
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

const topicOf = (s: TitleState, sessionId: string, env: NodeJS.ProcessEnv) =>
  readTheme(sessionId, env) ?? piecesTopic(ledgerPieces(readLedger(s.ledger))) ?? handoffTopic(env) ?? s.promptTopic;

/** A session title that is not the one we set was set by the user. */
const userTitle = (input: HookInput, s: TitleState) => filled(input.session_title) && input.session_title !== s.title;

/**
 * A new session of a lead with a ledger takes the theme of the session it continues. After `/clear` Claude Code may keep
 * the previous title: that one is still ours, not the user's.
 */
function continueLead(input: HookInput, sessionId: string, state: TitleState, env: NodeJS.ProcessEnv): void {
  const previous = input.source === 'clear' ? previousSession(state.terminal, state.ledger, env) : undefined;
  save(terminalFile(state.terminal, env), { session: sessionId, ledger: state.ledger });
  const before = previous ? load(titleStateFile(previous, env)) : undefined;
  if (before && !before.custom && before.title === input.session_title) state.title = before.title;
  if (readTheme(sessionId, env)) return;
  // AF_HANDOFF_FILE stays set after a `/clear` in a relayed session, so there only the previous session counts.
  const theme = input.source === 'clear' ? previous && readTheme(previous, env) : handoffTheme(env);
  try {
    if (theme) state.carried = writeTheme(sessionId, theme, env);
  } catch {
    // best-effort: without it the fallback topic applies
  }
}

/**
 * SessionStart of a lead: remembers the lead for the prompt hook and returns the first title (startup, resume, fork),
 * or undefined (clear, compact, a custom title).
 */
export function startLeadTitle(input: HookInput, terminal: string, ledger: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (typeof input.session_id !== 'string') return undefined;
  const file = titleStateFile(input.session_id, env);
  const prev = load(file);
  const state: TitleState = { ...prev, terminal, ledger };
  if (ledger) continueLead(input, input.session_id, state, env);
  if (prev?.custom || userTitle(input, state)) {
    save(file, { ...state, custom: true });
    return undefined;
  }
  if (typeof input.source !== 'string' || !SESSION_TITLE_SOURCES.has(input.source)) {
    save(file, state);
    return undefined;
  }
  const title = composeTitle(terminal, topicOf(state, input.session_id, env));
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
    if (!state.prompted && !topicOf(state, input.session_id, env) && typeof input.prompt === 'string') next.promptTopic = promptTopic(input.prompt);
    const title = composeTitle(state.terminal, topicOf(next, input.session_id, env));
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

/**
 * The theme line of a lead's prompt; call after `promptLeadTitle`, which notices a user's title. A lead without a theme
 * is asked to write one; one with a theme carried from the previous session is told it once, so a new subject gets a new
 * theme.
 */
export function themeReminder(input: HookInput, script: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (typeof input.session_id !== 'string') return undefined;
  const file = titleStateFile(input.session_id, env);
  const state = load(file);
  if (!state?.ledger || state.custom) return undefined;
  const theme = readTheme(input.session_id, env);
  const set = `run \`node ${script} "<theme, 2-5 words>"\``;
  if (!theme) return `Lead title: no theme yet. Once the subject is clear, ${set} (again when the subject changes); do not ask the user.`;
  if (!state.carried) return undefined;
  const { carried, ...rest } = state;
  save(file, rest);
  if (theme !== carried) return undefined; // the lead already wrote its own
  return `Lead title: the theme "${theme}" comes from the previous session. If the subject differs, ${set}; do not ask the user.`;
}
