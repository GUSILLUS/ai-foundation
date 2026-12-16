/**
 * Coherence of start-of-session instructions (ADR 0007 G9, Stage 3 plan §11a gap 4, 2h).
 *
 * When the set of installed or enabled plugins changes, the digest hook starts scripts/coherence-check.ts
 * in the background. It collects what other plugins put into the session start — the output of their
 * SessionStart hooks, run in a sandbox (temporary HOME and project folder), and their output styles —
 * next to ours (af-core rules and output style), and lists, per topic, the sentences on both sides.
 * Keyword matching only, no model: the report shows the exact sentences and the user decides.
 * The next session start names the report once when it found something.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDir, findRepoRoot } from './shared/project-registry.ts';

const HOUR = 3_600_000;
/** A check still "running" after this long is taken as crashed and started again. */
const RUNNING_STALE = HOUR;
/** A failed check is retried at most this often for the same plugin set. */
const FAILED_RETRY = 24 * HOUR;
const HOOK_TIMEOUT_MS = 5_000;
const MAX_TEXT = 20_000;
const SAFE = /^[\w.:+@-]{1,100}$/;

// ---------- plugin set ----------

export interface PluginEntry {
  /** `name@marketplace`. */
  id: string;
  name: string;
  version: string | null;
  enabled: boolean;
  /** Install folder; read only, never printed. */
  dir: string | null;
}

export function configDirOf(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude');
}

/**
 * `enabledPlugins` as Claude Code applies it: user `settings.json`, then the project's
 * `.claude/settings.json`, then `.claude/settings.local.json`; a boolean at a later level wins, so a
 * `false` there disables. Project root — the git working copy root above `cwd`, else `cwd`. An
 * unreadable or invalid file is skipped and the earlier value stands. Nothing else is read from them.
 */
export function enabledPluginsMap(configDir: string, cwd?: string): Record<string, boolean> {
  const files = [path.join(configDir, 'settings.json')];
  if (cwd) {
    const root = findRepoRoot(cwd) ?? path.resolve(cwd);
    files.push(path.join(root, '.claude', 'settings.json'), path.join(root, '.claude', 'settings.local.json'));
  }
  const out: Record<string, boolean> = {};
  for (const f of files) {
    try {
      const s = JSON.parse(readFileSync(f, 'utf8')) as unknown;
      if (!isObj(s) || !isObj(s.enabledPlugins)) continue;
      for (const [id, v] of Object.entries(s.enabledPlugins)) if (typeof v === 'boolean') out[id] = v;
    } catch {
      // missing or broken settings — this level adds nothing
    }
  }
  return out;
}

/**
 * Installed plugins with their enabled flag (`enabledPluginsMap`: user, then the project at `cwd`);
 * `null` when `installed_plugins.json` is missing or unreadable.
 */
export function readPluginSet(configDir: string, cwd?: string): PluginEntry[] | null {
  let installed: unknown;
  try {
    installed = JSON.parse(readFileSync(path.join(configDir, 'plugins', 'installed_plugins.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!isObj(installed) || !isObj(installed.plugins)) return null;
  const enabledMap = enabledPluginsMap(configDir, cwd);
  const out: PluginEntry[] = [];
  for (const [id, raw] of Object.entries(installed.plugins)) {
    if (!SAFE.test(id)) continue;
    const entries = Array.isArray(raw) ? raw : [raw];
    const e = (entries.find((x) => isObj(x) && x.scope === 'user') ?? entries[0]) as unknown;
    if (!isObj(e)) continue;
    out.push({
      id,
      name: id.split('@')[0] as string,
      version: typeof e.version === 'string' ? e.version : null,
      enabled: enabledMap[id] === true,
      dir: typeof e.installPath === 'string' ? e.installPath : null,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Short hash of ids, versions and enabled flags: changes when a plugin is installed, removed, updated, enabled or disabled. */
export function fingerprint(set: PluginEntry[]): string {
  const line = set.map((p) => `${p.id}=${p.version ?? '?'}${p.enabled ? '' : ':off'}`).join('\n');
  return createHash('sha256').update(line).digest('hex').slice(0, 16);
}

/** Our plugins — the reference side, not checked against themselves. */
export function isOurs(p: { name: string }): boolean {
  return /^af-/.test(p.name);
}

// ---------- texts that reach the session start ----------

export interface StartText {
  /** `af-core rules`, `superpowers SessionStart`, `figma output style x`. */
  source: string;
  text: string;
}

export interface Collected {
  ours: StartText[];
  theirs: StartText[];
  /** What could not be read — source and reason, no content. */
  problems: string[];
}

/** Body of a markdown file without YAML frontmatter. */
export function stripFrontmatter(md: string): string {
  return md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

/** af-core's own start texts: global rules and output styles. */
export function ourTexts(afCoreDir: string | null): StartText[] {
  if (!afCoreDir) return [];
  const out: StartText[] = [];
  const rules = path.join(afCoreDir, 'context', 'global-rules.md');
  if (existsSync(rules)) out.push({ source: 'af-core rules', text: readFileSync(rules, 'utf8') });
  for (const s of outputStyles(afCoreDir)) out.push({ source: `af-core output style ${s.name}`, text: s.text });
  return out;
}

function outputStyles(dir: string): { name: string; text: string }[] {
  const d = path.join(dir, 'output-styles');
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => ({ name: f.slice(0, -3), text: stripFrontmatter(readFileSync(path.join(d, f), 'utf8')) }));
}

interface CommandHook {
  command: string;
  args?: string[];
  matcher?: string;
}

/** SessionStart command hooks from `hooks/hooks.json` and the manifest's `hooks` (object or path). */
export function sessionStartHooks(dir: string): CommandHook[] {
  const sources: unknown[] = [];
  const tryJson = (f: string) => {
    try {
      sources.push(JSON.parse(readFileSync(f, 'utf8')));
    } catch {
      // unreadable hooks file — nothing from it
    }
  };
  if (existsSync(path.join(dir, 'hooks', 'hooks.json'))) tryJson(path.join(dir, 'hooks', 'hooks.json'));
  try {
    const m = JSON.parse(readFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), 'utf8')) as unknown;
    const h = isObj(m) ? m.hooks : undefined;
    for (const x of Array.isArray(h) ? h : h === undefined ? [] : [h]) {
      if (typeof x === 'string') tryJson(path.join(dir, x));
      else sources.push(x);
    }
  } catch {
    // no manifest
  }
  const out: CommandHook[] = [];
  for (const s of sources) {
    const hooks = isObj(s) && isObj(s.hooks) ? s.hooks : s;
    if (!isObj(hooks) || !Array.isArray(hooks.SessionStart)) continue;
    for (const group of hooks.SessionStart) {
      if (!isObj(group) || !Array.isArray(group.hooks)) continue;
      const matcher = typeof group.matcher === 'string' ? group.matcher : undefined;
      for (const h of group.hooks) {
        if (!isObj(h) || h.type !== 'command' || typeof h.command !== 'string') continue;
        const args = Array.isArray(h.args) && h.args.every((a) => typeof a === 'string') ? (h.args as string[]) : undefined;
        out.push({ command: h.command, args, matcher });
      }
    }
  }
  return out;
}

/** Whether a SessionStart matcher fires on a fresh start (`startup`). Empty and `*` match all. */
export function matchesStartup(matcher: string | undefined): boolean {
  if (!matcher || matcher === '*') return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test('startup');
  } catch {
    return matcher.split('|').includes('startup');
  }
}

/** The context a SessionStart hook adds: JSON `additionalContext` (any of the spellings) or plain stdout. */
export function hookContext(stdout: string): string {
  const s = stdout.trim();
  if (!s) return '';
  try {
    const j = JSON.parse(s) as unknown;
    if (isObj(j)) {
      const hso = isObj(j.hookSpecificOutput) ? j.hookSpecificOutput : {};
      for (const v of [hso.additionalContext, j.additionalContext, j.additional_context]) if (typeof v === 'string') return v;
      return '';
    }
  } catch {
    // plain text is added as context as it is
  }
  return s;
}

/**
 * Run one plugin's SessionStart hooks as a fresh start would, in a sandbox: temporary HOME, project
 * folder and plugin data, a minimal environment, a short timeout. Returns the context each one adds.
 */
export function runStartHooks(dir: string, label: string, problems: string[]): StartText[] {
  const hooks = sessionStartHooks(dir).filter((h) => matchesStartup(h.matcher));
  if (!hooks.length) return [];
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'af-coherence-'));
  const out: StartText[] = [];
  try {
    const project = path.join(sandbox, 'project');
    const data = path.join(sandbox, 'plugin-data');
    mkdirSync(project);
    mkdirSync(data);
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: sandbox,
      USERPROFILE: sandbox,
      TMPDIR: sandbox,
      CLAUDE_PLUGIN_ROOT: dir,
      CLAUDE_PLUGIN_DATA: data,
      CLAUDE_PROJECT_DIR: project,
    };
    const sub = (v: string) => v.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, dir).replace(/\$\{CLAUDE_PLUGIN_DATA\}/g, data).replace(/\$\{CLAUDE_PROJECT_DIR\}/g, project);
    const input = JSON.stringify({ session_id: 'af-coherence', hook_event_name: 'SessionStart', source: 'startup', cwd: project, transcript_path: path.join(sandbox, 't.jsonl') });
    hooks.forEach((h, i) => {
      const opts = { cwd: project, env, input, encoding: 'utf8' as const, timeout: HOOK_TIMEOUT_MS, maxBuffer: 1 << 20, windowsHide: true };
      const r = h.args ? spawnSync(sub(h.command), h.args.map(sub), opts) : spawnSync(sub(h.command), { ...opts, shell: true });
      const name = hooks.length > 1 ? `${label} SessionStart #${i + 1}` : `${label} SessionStart`;
      if (r.error || r.status !== 0) {
        problems.push(`${name}: ${r.error ? (r.error as NodeJS.ErrnoException).code ?? 'did not run' : `exit ${r.status}`}`);
        return;
      }
      const text = hookContext(r.stdout ?? '');
      if (text) out.push({ source: name, text: text.slice(0, MAX_TEXT) });
    });
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
  return out;
}

/** Their texts: every enabled plugin that is not ours — SessionStart output and output styles. */
export function collectTexts(set: PluginEntry[], afCoreDir: string | null): Collected {
  const problems: string[] = [];
  const theirs: StartText[] = [];
  for (const p of set) {
    if (!p.enabled || isOurs(p)) continue;
    if (!p.dir || !existsSync(p.dir)) {
      problems.push(`${p.name}: install folder not found`);
      continue;
    }
    try {
      theirs.push(...runStartHooks(p.dir, p.name, problems));
      for (const s of outputStyles(p.dir)) theirs.push({ source: `${p.name} output style ${s.name}`, text: s.text.slice(0, MAX_TEXT) });
    } catch {
      problems.push(`${p.name}: could not be read`);
    }
  }
  const ours = ourTexts(afCoreDir);
  if (!ours.length) problems.push('af-core: rules not found — nothing to compare with');
  return { ours, theirs, problems };
}

// ---------- topics ----------

export interface Topic {
  id: string;
  title: string;
  re: RegExp;
  /** Reported even when our texts say nothing: the other plugin claims the agent's flow (principle 10). */
  oneSided?: boolean;
}

/** Topics where two start texts can pull the agent in different directions (ADR 0007 G9). */
export const TOPICS: Topic[] = [
  { id: 'language', title: 'Reply language', re: /\b(language|English|reply in|respond in)\b/i },
  { id: 'style', title: 'Response style', re: /\b(preamble|announce|concise|brevity|verbose|recap|closing|pleasantr\w*|tone)\b/i },
  { id: 'questions', title: 'Clarifying questions', re: /\b(clarifying questions?|ambiguous|one question|ask (?:the user|one)|assumption)\b/i },
  { id: 'subagents', title: 'Subagents', re: /\b(sub-?agents?|Task tool|Agent tool|dispatch(?:ing)? (?:an? )?(?:\w+ )?agents?|parallel agents)\b/i },
  { id: 'commits', title: 'Commits and branches', re: /\b(commit|push|pull request|branch)\w*\b/i },
  { id: 'review', title: 'Review', re: /\breview\w*\b/i },
  { id: 'workflow', title: 'Mandatory workflow before acting', re: /\b(MUST (?:use|invoke)|before (?:any|every) (?:response|action)|not negotiable|do not have a choice)\b/i, oneSided: true },
];

/** Sentences and list items of a text, markup trimmed; code blocks and very short lines dropped. */
export function sentences(text: string): string[] {
  const noCode = text.replace(/```[\s\S]*?```/g, ' ');
  const out: string[] = [];
  for (const line of noCode.split(/\r?\n/)) {
    const l = line
      .replace(/\*\*|__|`/g, '')
      .replace(/^\s*(?:[-*>]|\d+\.|#+)\s*/, '')
      .replace(/^\||\|\s*$/g, '')
      .trim();
    if (!l || /^[-|: ]+$/.test(l) || /^<\/?[\w-]+>$/.test(l)) continue;
    for (const s of l.split(/(?<=[.!?])\s+(?=[A-Z"(])/)) {
      const t = s.trim();
      if (t.length >= 15) out.push(t.length > 300 ? `${t.slice(0, 297)}...` : t);
    }
  }
  return out;
}

export interface Hit {
  source: string;
  sentences: string[];
}

export interface TopicMatch {
  topic: Topic;
  ours: Hit[];
  theirs: Hit[];
}

const PER_SOURCE = 3;

function hits(texts: StartText[], re: RegExp): Hit[] {
  const out: Hit[] = [];
  for (const t of texts) {
    const s = sentences(t.text).filter((x) => re.test(x));
    if (s.length) out.push({ source: t.source, sentences: s.slice(0, PER_SOURCE) });
  }
  return out;
}

/** Topics on which both our texts and another plugin's text say something. */
export function matchTopics(c: Pick<Collected, 'ours' | 'theirs'>, topics: Topic[] = TOPICS): TopicMatch[] {
  const out: TopicMatch[] = [];
  for (const topic of topics) {
    const theirs = hits(c.theirs, topic.re);
    if (!theirs.length) continue;
    const ours = hits(c.ours, topic.re);
    if (ours.length || topic.oneSided) out.push({ topic, ours, theirs });
  }
  return out;
}

export function formatCoherence(c: Collected, matches: TopicMatch[], at: Date, enabled: string[]): string {
  const L: string[] = [];
  L.push(`# Start-of-session coherence — ${at.toISOString().slice(0, 10)}`, '');
  L.push('Sentences from other plugins and from AI Foundation on the same topic, side by side (keyword match, not a verdict). Decide per topic: keep both, change ours, or disable the other plugin (`/af-metrics:plugin-audit`).', '');
  L.push(`Enabled plugins checked: ${enabled.length ? enabled.join(', ') : 'none'}.`);
  L.push(`Start texts read: ${c.theirs.length ? c.theirs.map((t) => `${t.source} (${t.text.length} chars)`).join(', ') : 'none'}.`, '');
  if (!matches.length) L.push('No shared topics found.', '');
  for (const m of matches) {
    L.push(`## ${m.topic.title}`, '');
    if (!m.ours.length) L.push('**Ours** — nothing in the rules; AI Foundation principle 10: our flow is the main one, no third-party plugin covers it.', '');
    for (const [side, list] of [['Ours', m.ours], ['Theirs', m.theirs]] as const) {
      for (const h of list) {
        L.push(`**${side} — ${h.source}**`, '');
        for (const s of h.sentences) L.push(`> ${s}`, '');
      }
    }
  }
  if (c.problems.length) {
    L.push('## Not read', '');
    for (const p of c.problems) L.push(`- ${p}`);
    L.push('');
  }
  L.push('MCP server instructions are not covered: they arrive only when a server connects.', '');
  return L.join('\n');
}

// ---------- state and trigger ----------

export interface CoherenceState {
  fingerprint: string;
  status: 'running' | 'done' | 'failed';
  /** ISO time of the last status change. */
  at: string;
  file?: string;
  topics?: number;
  /** The done report was named at a session start. */
  shown?: boolean;
}

export function statePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(dataDir(env), 'metrics', 'coherence-state.json');
}

/** One report per plugin set and day: projects with different enables never overwrite each other's. */
export function reportPath(at: Date, env: NodeJS.ProcessEnv = process.env, fp?: string): string {
  return path.join(dataDir(env), 'metrics', `coherence-${at.toISOString().slice(0, 10)}${fp ? `-${fp.slice(0, 8)}` : ''}.md`);
}

/** Entries older than this are dropped on write. */
const STATE_KEEP = 30 * 24 * HOUR;

function isState(v: unknown): v is CoherenceState {
  return isObj(v) && typeof v.fingerprint === 'string' && typeof v.status === 'string' && typeof v.at === 'string';
}

/**
 * Every plugin set's state, keyed by fingerprint: the set differs per project (project-level enables),
 * so sessions moving between projects keep each set's run and "shown" apart. A pre-0.6.2 file (one
 * state object) reads as a single entry.
 */
function readStates(env: NodeJS.ProcessEnv): Record<string, CoherenceState> {
  try {
    const s = JSON.parse(readFileSync(statePath(env), 'utf8')) as unknown;
    if (isState(s)) return { [s.fingerprint]: s };
    const out: Record<string, CoherenceState> = {};
    if (isObj(s) && isObj(s.sets)) for (const [fp, v] of Object.entries(s.sets)) if (isState(v) && v.fingerprint === fp) out[fp] = v;
    return out;
  } catch {
    return {};
  }
}

/** The state of plugin set `fp`; without `fp`, the most recently changed one. */
export function readState(env: NodeJS.ProcessEnv = process.env, fp?: string): CoherenceState | null {
  const all = readStates(env);
  if (fp) return all[fp] ?? null;
  return Object.values(all).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}

/** Written through a temporary file and a rename, so a reader never sees half a file. */
export function writeAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/** Sets this entry, keeps the other sets' entries younger than 30 days. */
export function writeState(s: CoherenceState, env: NodeJS.ProcessEnv = process.env): void {
  const now = Date.parse(s.at);
  const sets: Record<string, CoherenceState> = {};
  for (const [fp, v] of Object.entries(readStates(env))) if (fp !== s.fingerprint && now - Date.parse(v.at) < STATE_KEEP) sets[fp] = v;
  sets[s.fingerprint] = s;
  writeAtomic(statePath(env), JSON.stringify({ sets }) + '\n');
}

export type StartCheck = (fp: string, env: NodeJS.ProcessEnv, cwd?: string) => boolean;

/**
 * Start scripts/coherence-check.ts detached: the hook never waits for it. `cwd` — the project whose
 * enables the hook saw. Returns false when it could not start.
 */
export function startCoherenceCheck(fp: string, env: NodeJS.ProcessEnv = process.env, cwd?: string): boolean {
  try {
    const script = path.join(import.meta.dirname, '..', 'scripts', 'coherence-check.ts');
    const child = spawn(process.execPath, [script, '--fingerprint', fp, ...(cwd ? ['--cwd', cwd] : [])], { detached: true, stdio: 'ignore', windowsHide: true, env });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * SessionStart, every start: a changed plugin set starts the check in the background; a finished check
 * with shared topics is named once. `cwd` — the hook input's, for project-level enables. `null` —
 * nothing to say. Never throws.
 */
export function coherenceNote(env: NodeJS.ProcessEnv, now: Date, start: StartCheck = startCoherenceCheck, cwd?: string): string | null {
  try {
    const set = readPluginSet(configDirOf(env), cwd);
    if (!set) return null;
    const fp = fingerprint(set);
    const state = readState(env, fp);
    const age = state ? now.getTime() - Date.parse(state.at) : Infinity;
    const rerun = !state || (state.status === 'running' && !(age < RUNNING_STALE)) || (state.status === 'failed' && !(age < FAILED_RETRY));
    if (rerun) {
      writeState({ fingerprint: fp, status: 'running', at: now.toISOString() }, env);
      if (!start(fp, env, cwd)) writeState({ fingerprint: fp, status: 'failed', at: now.toISOString() }, env);
      return null;
    }
    if (state.status !== 'done' || state.shown) return null;
    writeState({ ...state, shown: true }, env);
    if (!state.topics || !state.file) return null;
    return `plugin set changed: ${state.topics} topic(s) where other plugins' start text meets ours → ${state.file}`;
  } catch {
    return null;
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
