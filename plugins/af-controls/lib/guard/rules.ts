/**
 * Guard rules (stage-3-plan §7). Each rule looks at one tool call and returns a denial or nothing.
 * A denial reason starts with the rule id; the runtime prefixes `[af-controls/guard]`.
 */
import { readFileSync } from 'node:fs';
import { expandHome, loadHarnessConfig } from '../shared/harness-config.ts';
import type { HarnessConfig } from '../shared/harness-config.ts';
import { herdrTerminal } from '../shared/hook-runtime.ts';
import { DENY_RULES, MANAGED_KEYS } from '../shared/managed-settings.ts';
import { dataDir } from '../shared/project-registry.ts';
import { isWorker, terminalInfo, type TerminalInfo } from './herdr.ts';
import { isInside, norm, pathContext, resolvePath, scratchDirs, secretKind, type PathContext } from './paths.ts';
import { commandWords, pathCandidates, programName, splitSegments, stripHeredocs } from './shell.ts';

export interface Call {
  tool: string;
  input: Record<string, unknown>;
  cwd: string;
  env: NodeJS.ProcessEnv;
  ctx: PathContext;
  config: HarnessConfig;
  /** Lazily fetched herdr info of this terminal; undefined outside herdr or when hc fails. */
  terminal: () => TerminalInfo | undefined;
}

export interface Denial {
  rule: string;
  reason: string;
}

/** `{ degrade }` — the rule could not decide (herdr unreachable); the call proceeds with a warning. */
export type RuleResult = Denial | { degrade: string } | null;
export type Rule = (call: Call) => RuleResult;

const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export function makeCall(tool: string, input: Record<string, unknown>, cwd: string, env: NodeJS.ProcessEnv): Call {
  let cached: TerminalInfo | undefined | null = null;
  return {
    tool,
    input,
    cwd,
    env,
    ctx: pathContext(cwd, env),
    config: loadHarnessConfig(env),
    terminal: () => {
      if (cached === null) {
        const id = herdrTerminal(env);
        cached = id ? terminalInfo(id, env) : undefined;
      }
      return cached;
    },
  };
}

export const targetPath = (call: Call): string | undefined => {
  const v = call.input[call.tool === 'NotebookEdit' ? 'notebook_path' : 'file_path'];
  return typeof v === 'string' && v ? v : undefined;
};

/** Segments of a Bash command with keywords and wrappers dropped; heredoc bodies removed. */
function bashCommands(call: Call): string[][] {
  const cmd = call.input.command;
  return typeof cmd === 'string' ? splitSegments(stripHeredocs(cmd)).map(commandWords).filter((w) => w.length > 0) : [];
}

const a = (kind: string) => (/^[aeiou]/i.test(kind) ? `an ${kind}` : `a ${kind}`);

const ASK_ME = 'Ask the user to run it themselves with `!` and tell you only what you need (never the value).';

// ---------- secrets-file ----------

export const secretsFile: Rule = (call) => {
  if (!FILE_TOOLS.has(call.tool)) return null;
  const p = targetPath(call);
  if (!p) return null;
  const kind = secretKind(resolvePath(p, call.ctx), call.ctx);
  return kind
    ? { rule: 'secrets-file', reason: `secrets-file: ${call.tool} of ${a(kind)} is denied — secrets must not reach the context. For the variable structure use .env.example; otherwise ask the user.` }
    : null;
};

// ---------- secrets-bash ----------

export const secretsBash: Rule = (call) => {
  if (call.tool !== 'Bash') return null;
  for (const words of bashCommands(call)) {
    for (const w of pathCandidates(words)) {
      if (/\s/.test(w)) continue; // a message or a pattern with spaces, not a path
      const kind = secretKind(resolvePath(w, call.ctx), call.ctx);
      if (kind) return { rule: 'secrets-bash', reason: `secrets-bash: the command touches ${a(kind)} (${programName(words[0])}). ${ASK_ME}` };
    }
  }
  return null;
};

// ---------- secret-command ----------

export const secretCommand: Rule = (call) => {
  if (call.tool !== 'Bash') return null;
  for (const words of bashCommands(call)) {
    const prog = programName(words[0]);
    for (const prefix of call.config.guard.secretCommands) {
      if (prefix.length === 0 || prefix[0] !== prog) continue;
      const rest = words.slice(1).filter((w) => !w.startsWith('-'));
      if (prefix.slice(1).every((p, i) => rest[i] === p)) {
        return { rule: 'secret-command', reason: `secret-command: \`${prefix.join(' ')}\` prints a secret. ${ASK_ME}` };
      }
    }
  }
  return null;
};

// ---------- managed-config ----------

function claudeDir(call: Call): string {
  return norm(call.env.CLAUDE_CONFIG_DIR ? resolvePath(call.env.CLAUDE_CONFIG_DIR, call.ctx) : `${call.ctx.home}/.claude`);
}

function getPath(o: unknown, key: string): unknown {
  let cur = o;
  for (const part of key.split('.')) {
    if (typeof cur !== 'object' || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

const managedDeny = (s: unknown): string[] => {
  const deny = getPath(s, 'permissions.deny');
  const ours = new Set(DENY_RULES.map((r) => r.rule));
  return Array.isArray(deny) ? deny.filter((r): r is string => typeof r === 'string' && ours.has(r)).sort() : [];
};

/** Whether new settings text changes a managed key or drops one of our deny rules. Unparseable new text counts as a change. */
export function touchesManaged(before: unknown, afterText: string): boolean {
  let after: unknown;
  try {
    after = JSON.parse(afterText);
  } catch {
    return true;
  }
  for (const key of MANAGED_KEYS) if (JSON.stringify(getPath(before, key)) !== JSON.stringify(getPath(after, key))) return true;
  const kept = new Set(managedDeny(after));
  return managedDeny(before).some((r) => !kept.has(r));
}

const MANAGED_WORDS = [...MANAGED_KEYS.map((k) => k.split('.').pop()!), ...DENY_RULES.map((r) => r.rule)];

export const managedConfig: Rule = (call) => {
  if (!['Edit', 'Write', 'MultiEdit'].includes(call.tool)) return null;
  const p = targetPath(call);
  if (!p) return null;
  const target = resolvePath(p, call.ctx);
  const dir = claudeDir(call);
  if (isInside(target, `${dir}/plugins/cache`)) {
    return { rule: 'managed-config', reason: 'managed-config: files under ~/.claude/plugins/cache are installed plugin copies and are replaced on update. Change the plugin source and reinstall instead.' };
  }
  if (target !== `${dir}/settings.json`) return null;
  const deny = { rule: 'managed-config', reason: 'managed-config: this edit changes settings that AI Foundation setup manages (auto-compact window, transcript retention, deny rules). Run `/af-core:setup` or ask the user.' };
  if (call.tool === 'Write') {
    let before: unknown = {};
    try {
      before = JSON.parse(readFileSync(target, 'utf8'));
    } catch {
      before = {};
    }
    return touchesManaged(before, typeof call.input.content === 'string' ? call.input.content : '') ? deny : null;
  }
  const edits = call.tool === 'MultiEdit' && Array.isArray(call.input.edits) ? (call.input.edits as Array<Record<string, unknown>>) : [call.input];
  const text = edits.map((e) => `${String(e.old_string ?? '')}\n${String(e.new_string ?? '')}`).join('\n');
  return MANAGED_WORDS.some((w) => text.includes(w)) ? deny : null;
};

// ---------- worktree-scope ----------

/** The worktree root when `cwd` is inside `<worktreeDir>/<repo>/<name>`. */
export function worktreeOf(cwd: string, call: Call): string | null {
  const root = resolvePath(expandHome(call.config.worktreeDir, call.ctx.home), call.ctx);
  if (!isInside(cwd, root) || norm(cwd) === root) return null;
  const parts = norm(cwd).slice(root.length + 1).split('/');
  return parts.length >= 2 ? `${root}/${parts[0]}/${parts[1]}` : null;
}

export const worktreeScope: Rule = (call) => {
  if (!EDIT_TOOLS.has(call.tool) || !herdrTerminal(call.env)) return null;
  const wt = worktreeOf(call.ctx.cwd, call);
  if (!wt) return null;
  const p = targetPath(call);
  if (!p) return null;
  const target = resolvePath(p, call.ctx);
  if (isInside(target, wt)) return null;
  if (scratchDirs(call.ctx, call.env, dataDir(call.env)).some((d) => isInside(target, d))) return null;
  return { rule: 'worktree-scope', reason: `worktree-scope: this session works in the worktree ${wt}; ${p} is outside it. Change files only inside your worktree; report anything else to the lead.` };
};

// ---------- sleep-poll ----------

export const sleepPoll: Rule = (call) => {
  if (call.tool !== 'Bash' || call.input.run_in_background === true || typeof call.input.command !== 'string') return null;
  const segs = splitSegments(stripHeredocs(call.input.command));
  let inLoop = false;
  for (const s of segs) {
    if (s[0] === 'while' || s[0] === 'until') inLoop = true;
    else if (s[0] === 'done') inLoop = false;
    if (inLoop && programName(commandWords(s)[0]) === 'sleep') {
      return { rule: 'sleep-poll', reason: 'sleep-poll: a foreground polling loop with sleep blocks the session. Run it with run_in_background, or wait with a command built for it (`hc wait`, `gh run watch`).' };
    }
  }
  return null;
};

// ---------- hc-run / hc-send ----------

const CLAUDE_ROLES = new Set(['worker', 'reviewer', 'scout', 'researcher', 'debugger', 'verifier']);
const HC_VALUE_FLAGS = new Set(['--name', '--cwd', '--label', '--on', '--env', '-n', '-l']);

export interface HcRun {
  flags: Set<string>;
  labels: Record<string, string>;
  program?: string;
}

export function parseHcRun(words: string[]): HcRun {
  const flags = new Set<string>();
  const labels: Record<string, string> = {};
  let program: string | undefined;
  for (let i = 2; i < words.length; i++) {
    const w = words[i]!;
    if (w.startsWith('-')) {
      const eq = w.indexOf('=');
      const name = eq > 0 ? w.slice(0, eq) : w;
      let value: string | undefined;
      if (eq > 0) value = w.slice(eq + 1);
      else if (HC_VALUE_FLAGS.has(w)) value = words[++i];
      flags.add(name);
      if ((name === '--label' || name === '-l') && value) {
        const le = value.indexOf('=');
        if (le > 0) labels[value.slice(0, le)] = value.slice(le + 1);
      }
      continue;
    }
    program = w;
    break;
  }
  return { flags, labels, ...(program ? { program } : {}) };
}

const isClaudeProgram = (p: string | undefined) => !!p && (programName(p) === 'claude' || CLAUDE_ROLES.has(p));

export const hcRun: Rule = (call) => {
  if (call.tool !== 'Bash') return null;
  for (const words of bashCommands(call)) {
    if (programName(words[0]) !== 'hc' || words[1] !== 'run') continue;
    const r = parseHcRun(words);
    if (!isClaudeProgram(r.program)) continue;
    const deny = (why: string): Denial => ({ rule: 'hc-run', reason: `hc-run: ${why} Start workers as: hc run --bg --rm --outlive-parent --name <name> --cwd <worktree> --label herdr.space=wt-<repo>-<type>-<name> --label herdr.tab=tb-<name> worker "<task>".` });
    if (!r.flags.has('--rm')) return deny('a Claude terminal needs --rm, or dead panes pile up.');
    if (r.flags.has('--no-parent')) return deny('--no-parent loses the report path to the lead.');
    if (r.flags.has('--on')) return deny('workers run on this machine only (--on is not used).');
    const space = r.labels['herdr.space'];
    if (space === undefined) continue; // invisible in the app but harmless; herdr.tab alone is checked below
    if (r.labels['herdr.tab'] === undefined) return deny('herdr.space without herdr.tab leaves the terminal invisible in the herdr app.');
    if (/[$`]/.test(space)) return deny('the herdr.space label must be a literal id, not a shell expansion — resolve it first.');
    if (/^wt-[A-Za-z0-9._-]+$/.test(space)) continue;
    // A helper tab in the lead's own space: the label must be the lead's real space id.
    const t = call.terminal();
    if (!t) return { degrade: 'hc-run: could not read this terminal from herdr to check the herdr.space label' };
    if (t.labels['herdr.space'] !== space) return deny(`herdr.space=${space} is neither a worktree space (wt-…) nor this terminal's own space.`);
  }
  return null;
};

export const hcSend: Rule = (call) => {
  if (call.tool !== 'Bash') return null;
  for (const words of bashCommands(call)) {
    if (programName(words[0]) !== 'hc' || words[1] !== 'send') continue;
    const msg = words.slice(2).filter((w) => !w.startsWith('-'))[1];
    if (msg !== undefined && /^\/[A-Za-z][\w:-]*(\s|$)/.test(msg)) {
      return { rule: 'hc-send', reason: 'hc-send: a slash command sent with hc send arrives as chat text, not as a command. To close a worker use the lead\'s close step (`node <af-core>/scripts/worker.ts close <branch>`), not /exit.' };
    }
  }
  return null;
};

// ---------- agent-in-herdr ----------

export const agentInHerdr: Rule = (call) => {
  if (call.tool !== 'Agent' || !call.config.guard.agentInHerdr || !herdrTerminal(call.env)) return null;
  const t = call.terminal();
  if (!t) return { degrade: 'agent-in-herdr: could not read this terminal from herdr' };
  if (isWorker(t)) return null;
  return {
    rule: 'agent-in-herdr',
    reason: 'agent-in-herdr: in a herdr lead session work goes to visible terminals, not hidden subagents. For a change: a worktree and `hc run --bg --rm --outlive-parent … worker "<task>"`; for a read-only look: `hc run --bg --rm --name <n> --label herdr.space=<this space> --label herdr.tab=tb-<n> scout "<question>"`.',
  };
};

/** In order; the first denial wins. */
export const RULES: Rule[] = [secretsFile, secretsBash, secretCommand, managedConfig, worktreeScope, sleepPoll, hcRun, hcSend, agentInHerdr];
