/**
 * Guard rules (stage-3-plan §7). Each rule looks at one tool call and returns a denial or nothing.
 * A denial reason starts with the rule id; the runtime prefixes `[af-controls/guard]`.
 */
import { readFileSync } from 'node:fs';
import { expandHome, loadHarnessConfig } from '../shared/harness-config.ts';
import type { HarnessConfig } from '../shared/harness-config.ts';
import { herdrTerminal } from '../shared/hook-runtime.ts';
import { MANAGED_KEYS } from '../shared/managed-settings.ts';
import { dataDir } from '../shared/project-registry.ts';
import { isWorker, terminalInfo, type TerminalInfo } from './herdr.ts';
import { commitFolders } from './folders.ts';
import { checkCommit, parseGitCommit } from './review-gate.ts';
import { comparable, isHandoffPath, isInside, norm, normFor, pathContext, resolvePath, samePath, scratchDirs, secretKind, type PathContext } from './paths.ts';
import { allCommands, allRawSegments, allScripts, commandWords, isSpacedPath, onlyNames, pathCandidates, programName, redirectTargets, splitRedirects, splitSegments, stripHeredocs } from './shell.ts';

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

/** Commands of a Bash call (keywords and wrappers dropped, heredoc bodies removed, `sh -c` / `eval` scripts included). */
function bashCommands(call: Call): string[][] {
  const cmd = call.input.command;
  return typeof cmd === 'string' ? allCommands(cmd) : [];
}

function rawSegments(call: Call): string[][] {
  const cmd = call.input.command;
  return typeof cmd === 'string' ? allRawSegments(cmd) : [];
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
  const script = String(call.input.command);
  for (const words of bashCommands(call)) {
    for (const w of onlyNames(words, script) ? splitRedirects(words).targets : pathCandidates(words)) {
      if (/\s/.test(w) && !isSpacedPath(w, words)) continue; // text that mentions a file, not a path
      const kind = secretKind(resolvePath(w, call.ctx), call.ctx);
      if (kind) return { rule: 'secrets-bash', reason: `secrets-bash: the command touches ${a(kind)} (${programName(words[0])}). ${ASK_ME}` };
    }
  }
  return null;
};

// ---------- secret-command ----------

/**
 * Whether `words` (program first) match a secret-command prefix: the program, every flag word of the
 * prefix present anywhere, and its other words as a contiguous run of the positional words.
 */
export function matchesPrefix(words: string[], prefix: string[]): boolean {
  if (prefix.length === 0 || programName(words[0]) !== prefix[0]) return false;
  const args = words.slice(1);
  const flags = new Set(args.filter((w) => w.startsWith('-')).map((w) => w.split('=')[0]!));
  const positional = args.filter((w) => !w.startsWith('-'));
  const want = prefix.slice(1);
  if (!want.filter((w) => w.startsWith('-')).every((f) => flags.has(f))) return false;
  const run = want.filter((w) => !w.startsWith('-'));
  if (run.length === 0) return true;
  for (let k = 0; k + run.length <= positional.length; k++) if (run.every((w, n) => positional[k + n] === w)) return true;
  return false;
}

/** An exception matches the program and the first positional words exactly. */
function matchesAllow(words: string[], allow: string[]): boolean {
  if (allow.length === 0 || programName(words[0]) !== allow[0]) return false;
  const positional = words.slice(1).filter((w) => !w.startsWith('-'));
  return allow.slice(1).every((w, n) => positional[n] === w);
}

export const secretCommand: Rule = (call) => {
  if (call.tool !== 'Bash') return null;
  const { secretCommands, secretCommandsAllow } = call.config.guard;
  for (const words of bashCommands(call)) {
    if (secretCommandsAllow.some((a) => matchesAllow(words, a))) continue;
    if ((programName(words[0]) === 'pass' || programName(words[0]) === 'gopass') && words.length === 1) continue; // bare: lists entry names
    const hit = secretCommands.find((p) => matchesPrefix(words, p));
    if (hit) return { rule: 'secret-command', reason: `secret-command: \`${hit.join(' ')}\` prints a secret. ${ASK_ME}` };
  }
  return null;
};

// ---------- secret-env ----------

const SECRET_VAR = /\$\{?[A-Za-z0-9_]*(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL|ACCESS_?KEY)[A-Za-z0-9_]*\}?/i;
const ENV_FLAGS_ONLY = /^(-[0iv]+|--null|--ignore-environment|--debug|-u|--unset)$/;

/** Dumps of the environment (`env`, `printenv`, `export -p`, bare `set`) and printing a secret-looking variable. */
export const secretEnv: Rule = (call) => {
  if (call.tool !== 'Bash') return null;
  const deny = (what: string): Denial => ({
    rule: 'secret-env',
    reason: `secret-env: ${what} — environment variables hold tokens and must not reach the context. Check one variable by name with \`[ -n "$NAME" ] && echo set\`, or ${ASK_ME.charAt(0).toLowerCase()}${ASK_ME.slice(1)}`,
  });
  for (const seg of rawSegments(call)) {
    // a dump is judged without redirections (`env 2>/dev/null`); what is printed, with every word
    const words = splitRedirects(seg).plain;
    const prog = programName(words[0]);
    const rest = words.slice(1);
    if (prog === 'env') {
      let k = 0;
      while (k < rest.length && (ENV_FLAGS_ONLY.test(rest[k]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[k]!))) k += rest[k] === '-u' || rest[k] === '--unset' ? 2 : 1;
      if (k >= rest.length) return deny('`env` without a command prints the whole environment');
    }
    if (prog === 'printenv' && (rest.length === 0 || rest.some((w) => SECRET_VAR.test(`$${w}`)))) return deny('`printenv` prints environment values');
    if ((prog === 'export' || prog === 'declare' || prog === 'typeset') && (rest.length === 0 || rest.every((w) => /^-[pxr]+$/.test(w)))) return deny(`\`${words.join(' ')}\` prints the environment`);
    if (prog === 'set' && rest.length === 0) return deny('bare `set` prints every variable');
    if ((prog === 'echo' || prog === 'printf' || prog === 'print') && seg.slice(1).some((w) => SECRET_VAR.test(w))) return deny('this prints a variable whose name says it holds a secret');
  }
  return null;
};

// ---------- account-token ----------

const TOKEN_VAR = 'CLAUDE_CODE_OAUTH_TOKEN';
/** Uses of the variable that never print it: unset, `env -u`, an empty assignment, `${X:+…}`, a `-n` / `-z` test. */
const TOKEN_SAFE = [
  new RegExp(`\\bunset\\s+(-v\\s+)?${TOKEN_VAR}\\b`, 'g'),
  new RegExp(`(-u\\s*|--unset[=\\s])${TOKEN_VAR}\\b`, 'g'),
  new RegExp(`(^|[\\s;&|(])${TOKEN_VAR}=(?=\\s|$)`, 'g'),
  new RegExp(`\\$\\{${TOKEN_VAR}:?\\+[^}$]*\\}`, 'g'),
  new RegExp(`(\\[\\[?|\\btest)\\s+-[nz]\\s+"?\\$\\{?${TOKEN_VAR}\\}?"?`, 'g'),
];
/** Reads of the variable: a shell expansion, or a script's environment accessor (`env.X`, `env['X']`, `environ[`, `getenv(`, `ENV[`). */
const TOKEN_READ = new RegExp(`(\\$\\{?!?|\\benv\\s*(\\??\\.|\\[\\s*['"\`])\\s*|environ\\s*(\\.get\\s*\\(|\\[)\\s*['"]|getenv\\s*\\(\\s*['"]|\\bENV\\s*(\\[|\\.fetch\\s*\\()\\s*['"])${TOKEN_VAR}\\b`);
/** Programs that, given the variable's name, can print its value. */
const NAME_READERS = new Set(['node', 'deno', 'bun', 'python', 'python3', 'ruby', 'perl', 'php', 'awk', 'gawk', 'sh', 'bash', 'zsh', 'dash', 'fish', 'declare', 'typeset', 'export', 'readonly', 'jq']);
/** Whole-environment dumps inside a script: `process.env` without a property, `os.environ` without `[` / `.get(`. */
const ENV_DUMP = [/\bprocess\.env\b(?!\s*(\??\.\s*[A-Za-z_$]|\[))/, /\bos\.environ\b(?!\s*(\[|\.get\s*\())/];

/**
 * ADR 0009: a session started by the account launcher holds a Claude account token in `CLAUDE_CODE_OAUTH_TOKEN`, and
 * Claude Code passes it to tool processes. While it is set, a Bash command may not read it (an expansion or an
 * environment accessor, except the forms in TOKEN_SAFE), hand its name to an interpreter or `declare -p`, dump a
 * script's whole environment, or run `ps` with the environment shown (BSD `e`). Text that only mentions the name
 * (a commit message, a heredoc without expansion) passes. `env`, `printenv`, `echo $…TOKEN` and `/proc/<pid>/environ`
 * are denied by `secret-env` and `secrets-bash` in any session.
 */
export const accountToken: Rule = (call) => {
  if (call.tool !== 'Bash' || !call.env[TOKEN_VAR]) return null;
  const cmd = call.input.command;
  if (typeof cmd !== 'string') return null;
  const deny = (what: string): Denial => ({
    rule: 'account-token',
    reason: `account-token: ${what} — this session runs on a Claude account token (${TOKEN_VAR}) that must not reach the context. Check it with \`[ -n "$${TOKEN_VAR}" ] && echo set\`, or ${ASK_ME.charAt(0).toLowerCase()}${ASK_ME.slice(1)}`,
  });
  const rest = TOKEN_SAFE.reduce((t, re) => t.replace(re, ' '), cmd);
  if (TOKEN_READ.test(rest)) return deny(`the command reads ${TOKEN_VAR}`);
  if (ENV_DUMP.some((re) => re.test(cmd))) return deny('the script reads the whole environment');
  for (const words of rawSegments(call)) {
    if (NAME_READERS.has(programName(words[0])) && TOKEN_SAFE.reduce((t, re) => t.replace(re, ' '), words.slice(1).join(' ')).includes(TOKEN_VAR)) return deny(`\`${programName(words[0])}\` is given the name ${TOKEN_VAR}`);
  }
  for (const words of bashCommands(call)) {
    if (programName(words[0]) === 'ps' && words.slice(1).some((w) => !w.startsWith('-') && /^[a-zA-Z]+$/.test(w) && w.includes('e'))) return deny('`ps` with `e` prints the environment of processes');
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

/**
 * Settings keys the agent may not change in any Claude Code settings file (user, project or local):
 * the ones `setup` manages, and everything that would let a session widen its own powers —
 * hooks (turning the guard off), permissions, plugins and marketplaces, helper commands Claude Code runs.
 * `permissions.deny` and `permissions.ask` may grow (that only narrows a session) but not lose an entry.
 */
export const PROTECTED_SETTINGS = [
  ...MANAGED_KEYS,
  'permissions.allow',
  'permissions.defaultMode',
  'permissions.additionalDirectories',
  'permissions.disableBypassPermissionsMode',
  'hooks',
  'disableAllHooks',
  'allowManagedHooksOnly',
  'enabledPlugins',
  'extraKnownMarketplaces',
  'enableAllProjectMcpServers',
  'enabledMcpjsonServers',
  'disabledMcpjsonServers',
  'apiKeyHelper',
  'awsCredentialExport',
  'awsAuthRefresh',
  'otelHeadersHelper',
];

/** Values that decide what a config file grants: settings keys, or the MCP servers of `.claude.json` / `.mcp.json`. */
function grants(kind: ConfigKind, v: unknown): unknown[] {
  if (kind === 'settings') return PROTECTED_SETTINGS.map((k) => getPath(v, k));
  if (kind === 'mcp') return [getPath(v, 'mcpServers')];
  // ~/.claude.json: user-level servers and every project's own
  const projects = getPath(v, 'projects');
  const per = typeof projects === 'object' && projects !== null ? Object.entries(projects).map(([k, p]) => [k, getPath(p, 'mcpServers')]) : [];
  return [getPath(v, 'mcpServers'), per.filter(([, m]) => m !== undefined)];
}

type ConfigKind = 'settings' | 'mcp' | 'claude-json';

/** What kind of protected file `target` is: a whole-file lock (`locked`), a JSON file checked by key, or nothing. */
function protectedFile(call: Call, target: string): { locked: string } | { kind: ConfigKind } | null {
  const dir = claudeDir(call);
  if (isInside(target, `${dir}/plugins/cache`)) return { locked: 'files under ~/.claude/plugins/cache are installed plugin copies and are replaced on update. Change the plugin source and reinstall instead.' };
  if (isInside(target, `${dir}/hooks`)) return { locked: 'scripts in ~/.claude/hooks are installed by herdr and other installers; editing them changes what runs on every session.' };
  if (samePath(target, normFor(`${dataDir(call.env)}/config/harness.json`, call.ctx))) return { locked: 'the harness config decides what the guard denies; only the user changes it.' };
  const file = comparable(target);
  if (samePath(target, `${dir}/settings.json`) || samePath(target, `${dir}/settings.local.json`) || /\/\.claude\/settings(\.local)?\.json$/.test(file)) return { kind: 'settings' };
  if (samePath(target, `${call.ctx.home}/.claude.json`) || (call.env.CLAUDE_CONFIG_DIR && samePath(target, `${dir}/.claude.json`))) return { kind: 'claude-json' };
  if (/\/\.mcp\.json$/.test(file)) return { kind: 'mcp' };
  return null;
}

const KEY_WORDS: Record<ConfigKind, string[]> = {
  settings: [...PROTECTED_SETTINGS.map((k) => k.split('.').pop()!), 'permissions', 'deny', 'ask'],
  mcp: ['mcpServers'],
  'claude-json': ['mcpServers'],
};

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

const parse = (t: string | undefined): { ok: true; v: unknown } | { ok: false } => {
  if (t === undefined || t.trim() === '') return { ok: true, v: {} };
  try {
    return { ok: true, v: JSON.parse(t.replace(/^\uFEFF/, '')) };
  } catch {
    return { ok: false };
  }
};

/** The file text after an Edit / MultiEdit, or undefined when an edit does not apply. */
export function applyEdits(text: string, edits: Array<Record<string, unknown>>): string | undefined {
  let out = text;
  for (const e of edits) {
    const oldS = typeof e.old_string === 'string' ? e.old_string : undefined;
    const newS = typeof e.new_string === 'string' ? e.new_string : '';
    if (oldS === undefined) return undefined;
    if (oldS === '') {
      if (out !== '') return undefined;
      out = newS;
      continue;
    }
    if (!out.includes(oldS)) return undefined;
    out = e.replace_all === true ? out.split(oldS).join(newS) : out.replace(oldS, () => newS);
  }
  return out;
}

/** Whether new text changes what the file grants. Text that does not parse counts as a change. */
export function changesGrants(kind: ConfigKind, beforeText: string | undefined, afterText: string): boolean {
  const before = parse(beforeText);
  const after = parse(afterText);
  if (!after.ok) return true;
  if (!before.ok) return KEY_WORDS[kind].some((w) => afterText.includes(w)); // nothing valid to compare with
  if (JSON.stringify(grants(kind, before.v)) !== JSON.stringify(grants(kind, after.v))) return true;
  if (kind !== 'settings') return false;
  const list = (v: unknown, k: string) => {
    const l = getPath(v, k);
    return Array.isArray(l) ? l.map((x) => JSON.stringify(x)) : [];
  };
  return ['permissions.deny', 'permissions.ask'].some((k) => {
    const kept = new Set(list(after.v, k));
    return list(before.v, k).some((x) => !kept.has(x));
  });
}

const managedDenial = (target: string, why: string): Denial => ({
  rule: 'managed-config',
  reason: `managed-config: ${target} — ${why} Show the user the exact change and let them apply it (or use /permissions, /hooks, /plugin, /mcp, /af-core:setup).`,
});

const WHY_GRANTS = 'this change would alter hooks, permissions, plugins, MCP servers or settings AI Foundation manages, which a session must not do to itself.';

/** Programs that write or remove every file named in their arguments. */
const WRITERS = new Set(['tee', 'mv', 'rm', 'truncate', 'chmod', 'chown', 'touch', 'unlink', 'shred']);
/** Programs that write only their last path argument (the destination); the others are read. */
const COPIERS = new Set(['cp', 'ln', 'install', 'rsync', 'scp']);

/** Paths a Bash command writes: redirection targets, every path of a writer, the destination of a copier, `dd of=`. */
function writtenPaths(words: string[]): string[] {
  const prog = programName(words[0]);
  const inPlace = (prog === 'sed' || prog === 'perl') && words.some((w) => /^-[A-Za-z]*i/.test(w) || w.startsWith('--in-place'));
  const out = redirectTargets(words);
  if (WRITERS.has(prog) || inPlace) out.push(...pathCandidates(words));
  else if (COPIERS.has(prog)) out.push(...pathCandidates(splitRedirects(words).plain).slice(-1)); // a redirection is not the destination
  else if (prog === 'dd') out.push(...words.filter((w) => w.startsWith('of=')).map((w) => w.slice(3)));
  return out;
}

export const managedConfig: Rule = (call) => {
  if (call.tool === 'Bash') {
    for (const words of bashCommands(call)) {
      for (const t of writtenPaths(words)) {
        const target = resolvePath(t, call.ctx);
        const prot = protectedFile(call, target);
        if (prot) return managedDenial(t, 'locked' in prot ? prot.locked : `shell writes to this file bypass the check on what it grants; ${WHY_GRANTS}`);
      }
    }
    return null;
  }
  if (!['Edit', 'Write', 'MultiEdit'].includes(call.tool)) return null;
  const p = targetPath(call);
  if (!p) return null;
  const target = resolvePath(p, call.ctx);
  const prot = protectedFile(call, target);
  if (!prot) return null;
  if ('locked' in prot) return managedDenial(p, prot.locked);
  const before = readText(target);
  let after: string | undefined;
  if (call.tool === 'Write') after = typeof call.input.content === 'string' ? call.input.content : '';
  else {
    const edits = call.tool === 'MultiEdit' && Array.isArray(call.input.edits) ? (call.input.edits as Array<Record<string, unknown>>) : [call.input];
    after = before === undefined ? undefined : applyEdits(before, edits);
    if (after === undefined) {
      // cannot replay the edit: judge by the words it touches
      const text = edits.map((e) => `${String(e.old_string ?? '')}\n${String(e.new_string ?? '')}`).join('\n');
      return KEY_WORDS[prot.kind].some((w) => text.includes(w)) ? managedDenial(p, WHY_GRANTS) : null;
    }
  }
  return changesGrants(prot.kind, before, after) ? managedDenial(p, WHY_GRANTS) : null;
};

// ---------- worktree-scope ----------

/** The worktree root when `cwd` is inside `<worktreeDir>/<repo>/<name>`. */
export function worktreeOf(cwd: string, call: Call): string | null {
  const root = resolvePath(expandHome(call.config.worktreeDir, call.ctx.home), call.ctx);
  if (!isInside(cwd, root) || samePath(cwd, root)) return null;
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
  if (scratchDirs(call.ctx, call.env).some((d) => isInside(target, d)) || isHandoffPath(target, normFor(dataDir(call.env), call.ctx))) return null;
  return { rule: 'worktree-scope', reason: `worktree-scope: this session works in the worktree ${wt}; ${p} is outside it. Change files only inside your worktree; report anything else to the lead.` };
};

// ---------- sleep-poll ----------

export const sleepPoll: Rule = (call) => {
  if (call.tool !== 'Bash' || call.input.run_in_background === true || typeof call.input.command !== 'string') return null;
  for (const script of allScripts(call.input.command)) {
  let inLoop = false;
  for (const s of splitSegments(stripHeredocs(script))) {
    if (s[0] === 'while' || s[0] === 'until' || s[0] === 'for') inLoop = true;
    else if (s[0] === 'done') inLoop = false;
    if (inLoop && programName(commandWords(s)[0]) === 'sleep') {
      return { rule: 'sleep-poll', reason: 'sleep-poll: a foreground loop that sleeps until something happens blocks the session. Start the long command with run_in_background (you are woken when it exits), wait on a condition with the Monitor tool, or use a command built for waiting (`hc wait <t>`, `gh run watch`).' };
    }
  }
  }
  return null;
};

// ---------- hc-run / hc-send ----------

const CLAUDE_ROLES = new Set(['worker', 'reviewer', 'scout', 'researcher', 'debugger', 'verifier']);
/** `hc run` options that take a value (hc 0.1.23 `hc run --help`). */
const HC_VALUE_FLAGS = new Set(['--name', '--cwd', '--on', '--label', '--parent', '--timeout']);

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
    if (w === '--') {
      program = programAfterEnv(words.slice(i + 1));
      break;
    }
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
    program = programAfterEnv(words.slice(i));
    break;
  }
  return { flags, labels, ...(program ? { program } : {}) };
}

/** The program of `env A=1 claude …` or `A=1 claude …`: env, its options and assignments skipped. */
function programAfterEnv(argv: string[]): string | undefined {
  let k = 0;
  if (programName(argv[0]) === 'env') k++;
  while (k < argv.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[k]!) || (k > 0 && argv[k]!.startsWith('-')))) k++;
  return argv[k];
}

const isClaudeProgram = (p: string | undefined) => !!p && (programName(p) === 'claude' || CLAUDE_ROLES.has(p));

export const hcRun: Rule = (call) => {
  if (call.tool !== 'Bash') return null;
  for (const words of bashCommands(call)) {
    if (programName(words[0]) !== 'hc' || words[1] !== 'run') continue;
    const r = parseHcRun(words);
    const deny = (why: string): Denial => ({ rule: 'hc-run', reason: `hc-run: ${why} Start workers as: hc run --bg --rm --outlive-parent --name <name> --cwd <worktree> --label herdr.space=wt-<repo>-<type>-<name> --label herdr.tab=tb-<name> worker "<task>".` });
    if (isClaudeProgram(r.program)) {
      if (!r.flags.has('--rm')) return deny('a Claude terminal started without --rm stays behind as a dead pane after its Claude exits.');
      if (r.flags.has('--no-parent')) return deny('a Claude worker with --no-parent has no lead: its reports and exit notes reach nobody and hc wait --children cannot see it. Use --outlive-parent instead.');
      if (r.flags.has('--on')) return deny('a Claude worker on another machine shows only in that machine\'s herdr app; start workers on this machine, or tell the user first.');
    }
    // Labels decide where a terminal shows in the herdr app — for every program, not only Claude.
    const space = r.labels['herdr.space'];
    if (space === undefined) continue;
    if (r.labels['herdr.tab'] === undefined) return deny('herdr.space without herdr.tab leaves the terminal without a tab in the herdr app.');
    if (/[$`]/.test(space)) return deny('the herdr.space label must be a literal id, not a shell expansion — read it first with `hc get $HC_TERMINAL_ID`.');
    if (/^wt-[A-Za-z0-9._-]+$/.test(space)) continue;
    // A helper tab in the lead's own space: the label must be the lead's real space id.
    const t = call.terminal();
    if (!t) return { degrade: 'hc-run: could not read this terminal from herdr to check the herdr.space label' };
    if (t.labels['herdr.space'] !== space) return deny(`herdr.space=${space} is neither a worktree space (wt-…) nor this terminal's own space, so the app would lump it into an unnamed space.`);
  }
  return null;
};

export const hcSend: Rule = (call) => {
  if (call.tool !== 'Bash') return null;
  for (const words of bashCommands(call)) {
    if (programName(words[0]) !== 'hc' || words[1] !== 'send') continue;
    const positional: string[] = [];
    for (let k = 2; k < words.length; k++) {
      const w = words[k]!;
      if (w === '--if' || w === '--timeout') k++; // options with a value (hc 0.1.23)
      else if (!w.startsWith('-')) positional.push(w);
    }
    const msg = positional[1];
    if (msg !== undefined && /^\/[A-Za-z][\w:-]*(\s|$)/.test(msg)) {
      return { rule: 'hc-send', reason: 'hc-send: a slash command sent with hc send arrives as chat text, not as a command. To close a worker use the lead\'s close step (`node <af-core>/scripts/worker.ts close <branch>`), not /exit.' };
    }
  }
  return null;
};

// ---------- agent-in-herdr ----------

export const agentInHerdr: Rule = (call) => {
  if (call.tool !== 'Agent' || !call.config.guard.agentInHerdr) return null;
  // Only hc terminals (herdr-app terminals, `hc run`) take part; a herdr TUI pane has no hc id and is a plain session.
  if (!herdrTerminal(call.env)) return null;
  const t = call.terminal();
  if (!t) return { degrade: 'agent-in-herdr: could not read this terminal from herdr' };
  if (isWorker(t)) return null;
  // An hc terminal without a parent: a lead, in a git repository or not (af-core gives both a scout command at start).
  return {
    rule: 'agent-in-herdr',
    reason: 'agent-in-herdr: in a herdr lead session work goes to visible terminals, not hidden subagents. This denial is not a reason to do the work alone: start scouts instead, several of them in parallel for independent questions — `node <af-core>/scripts/worker.ts scout --name <n> --task "<question>"` (the full path is in the session start context), then `hc wait --children any` and verify the answers. For a change in a git repository: a worker, as the lead rules say.',
  };
};

export const reviewGate: Rule = (call) => {
  if (call.tool !== 'Bash' || !call.config.review.gate) return null;
  if (!bashCommands(call).some((words) => parseGitCommit(words, call.cwd))) return null; // folders are followed only for a commit
  let degraded: RuleResult = null;
  try {
    for (const { words, dirs } of commitFolders(String(call.input.command), call.cwd, call.ctx.home, call.env)) {
      for (const dir of dirs) {
        const commit = parseGitCommit(words, dir);
        if (!commit) break;
        const r = checkCommit(commit, dir, call.env); // loads the review code on demand
        if (!r) continue;
        if ('deny' in r) return { rule: 'review-gate', reason: r.deny };
        degraded = r;
      }
    }
  } catch (e) {
    return { degrade: `review-gate: internal error (${e instanceof Error ? e.name : 'unknown'})` };
  }
  return degraded;
};

/** In order; the first denial wins. */
export const RULES: Rule[] = [secretsFile, secretsBash, secretCommand, secretEnv, accountToken, managedConfig, worktreeScope, sleepPoll, hcRun, hcSend, agentInHerdr, reviewGate];
