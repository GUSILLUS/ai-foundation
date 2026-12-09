import type { Installed, Source } from './audit-inventory.ts';
import type { Usage } from './audit-usage.ts';

/**
 * Verdict "keep / review / remove" for every plugin, standalone MCP server
 * and personal skill, agent or command. Thresholds — here and in tests; only a human removes.
 */

export const THRESHOLDS = {
  /** A shorter window is too little data to advise "remove". */
  minWindowDays: 14,
  /** "Rare": at most this many uses in the window. */
  rareUses: 2,
  /** "Expensive at start": from this many characters in the skill, agent, command listing and MCP instructions. */
  expensiveChars: 2000,
  /** MCP errors: from this many and from this share of calls. */
  minErrors: 5,
  errorRate: 0.2,
};

export type Verdict = 'keep' | 'review' | 'remove';

export interface Unit {
  kind: 'plugin' | 'mcp' | 'skill' | 'agent' | 'command';
  id: string;
  name: string;
  version: string | null;
  enabled: boolean | null;
  own: boolean;
  /** Composition: skills, agents, commands, MCP servers, hooks. */
  parts: { skills: number; agents: number; commands: number; mcpServers: number; lspServers: number; hooks: number };
  uses: number;
  /** Usage by component: `skill:x` → n. Unused ones are not listed. */
  usedParts: Record<string, number>;
  unusedParts: string[];
  mcpCalls: number;
  mcpErrors: number;
  /** LSP servers whose command does not resolve: `name (command)`. */
  lspMissing: string[];
  hookRejections: number;
  /** Estimated characters at start: skill, agent, command listing + MCP instructions from transcripts. */
  startupChars: number;
  hookEvents: string[];
  conflicts: string[];
  verdict: Verdict;
  reason: string;
  removeCommand: string | null;
}

export interface AuditReport {
  generatedAt: string;
  analyzer: string;
  window: { since: string | null; days: number; sessions: number; firstSession: string | null; lastSession: string | null };
  thresholds: typeof THRESHOLDS;
  found: Record<string, boolean>;
  problems: string[];
  units: Unit[];
  observed: {
    skillListingChars: Usage['skillListingChars'];
    hookContext: Usage['hookContext'];
    mcpInstructions: Usage['mcpInstructions'];
  };
  summary: Record<Verdict, number>;
}

export interface AuditOptions {
  since: string | null;
  now: Date;
  analyzer: string;
}

const DAY = 86_400_000;
const CONTEXT_EVENTS = new Set(['SessionStart', 'UserPromptSubmit']);
/** File tools the af-controls guard covers for secrets; Bash hooks (e.g. command rewriters) are common and not flagged. */
const OUR_GUARDED_TOOLS = ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'];

export function buildAudit(inst: Installed, usage: Usage, opts: AuditOptions): AuditReport {
  const from = opts.since ?? usage.firstSession;
  const days = from ? Math.max(0, Math.floor((opts.now.getTime() - Date.parse(from)) / DAY)) : 0;

  const units: Unit[] = [];
  for (const src of inst.sources) {
    if (src.kind === 'personal') {
      for (const s of src.skills) units.push(personalUnit('skill', s.name, s.listingChars, s.mentionsSubagents, usage));
      for (const a of src.agents) units.push(personalUnit('agent', a.name, a.listingChars, a.mentionsSubagents, usage));
      for (const c of src.commands) units.push(personalUnit('command', c.name, c.listingChars, c.mentionsSubagents, usage));
    } else units.push(sourceUnit(src, usage));
  }

  // Same short skill names in different sources — the model may pick the wrong one.
  const owners = new Map<string, string[]>();
  for (const src of inst.sources) {
    const label = src.kind === 'personal' ? 'personal' : src.name;
    for (const s of src.skills) owners.set(s.name, [...(owners.get(s.name) ?? []), label]);
  }
  for (const u of units) {
    const names = u.kind === 'skill' ? [u.name] : u.kind === 'plugin' ? skillNamesOf(inst, u.id) : [];
    for (const n of names) {
      const o = owners.get(n) ?? [];
      if (o.length > 1) u.conflicts.push(`skill "${n}" also exists in: ${o.filter((x) => x !== (u.kind === 'skill' ? 'personal' : u.name)).join(', ')}`);
    }
  }

  for (const u of units) decide(u, days);
  const order: Record<Verdict, number> = { remove: 0, review: 1, keep: 2 };
  units.sort((a, b) => order[a.verdict] - order[b.verdict] || b.startupChars - a.startupChars || a.id.localeCompare(b.id));

  const summary: Record<Verdict, number> = { keep: 0, review: 0, remove: 0 };
  for (const u of units) summary[u.verdict]++;
  return {
    generatedAt: opts.now.toISOString(),
    analyzer: opts.analyzer,
    window: { since: opts.since, days, sessions: usage.sessions, firstSession: usage.firstSession, lastSession: usage.lastSession },
    thresholds: THRESHOLDS,
    found: inst.found,
    problems: inst.problems,
    units,
    observed: { skillListingChars: usage.skillListingChars, hookContext: usage.hookContext, mcpInstructions: usage.mcpInstructions },
    summary,
  };
}

function skillNamesOf(inst: Installed, id: string): string[] {
  return inst.sources.find((s) => s.id === id)?.skills.map((s) => s.name) ?? [];
}

function emptyUnit(kind: Unit['kind'], id: string, name: string): Unit {
  return {
    kind, id, name, version: null, enabled: null, own: false,
    parts: { skills: 0, agents: 0, commands: 0, mcpServers: 0, lspServers: 0, hooks: 0 },
    uses: 0, usedParts: {}, unusedParts: [], mcpCalls: 0, mcpErrors: 0, lspMissing: [], hookRejections: 0,
    startupChars: 0, hookEvents: [], conflicts: [], verdict: 'keep', reason: '', removeCommand: null,
  };
}

function sourceUnit(src: Source, usage: Usage): Unit {
  const u = emptyUnit(src.kind === 'mcp' ? 'mcp' : 'plugin', src.id, src.name);
  u.version = src.version;
  u.enabled = src.enabled;
  u.own = src.kind === 'plugin' && src.name.startsWith('af-') && src.id.endsWith('@ai-foundation');
  u.parts = { skills: src.skills.length, agents: src.agents.length, commands: src.commands.length, mcpServers: src.mcpServers.length, lspServers: src.lspServers.length, hooks: src.hooks.length };
  const p = src.name;
  const isPlugin = src.kind === 'plugin';

  const count = (label: string, n: number) => {
    if (n > 0) u.usedParts[label] = (u.usedParts[label] ?? 0) + n;
    else if (!u.unusedParts.includes(label)) u.unusedParts.push(label);
    u.uses += n;
  };
  for (const s of src.skills) {
    const n = (usage.skills[`${p}:${s.name}`] ?? 0) + (usage.skills[s.name] ?? 0) + (usage.commands[`${p}:${s.name}`] ?? 0) + (usage.commands[s.name] ?? 0);
    count(`skill:${s.name}`, n);
    u.startupChars += s.listingChars;
  }
  for (const a of src.agents) {
    count(`agent:${a.name}`, (usage.agents[`${p}:${a.name}`] ?? 0) + (usage.agents[a.name] ?? 0));
    u.startupChars += a.listingChars;
  }
  for (const c of src.commands) {
    if (src.skills.some((s) => s.name === c.name)) continue;
    count(`command:${c.name}`, (usage.commands[`${p}:${c.name}`] ?? 0) + (usage.commands[c.name] ?? 0));
    u.startupChars += c.listingChars;
  }
  for (const server of src.mcpServers) {
    const labels = isPlugin ? [`mcp__plugin_${p}_${server}`, `mcp__plugin_${p}_${server.replace(/-/g, '_')}`] : [`mcp__${server}`, `mcp__${server.replace(/-/g, '_')}`];
    let calls = 0;
    let errors = 0;
    for (const l of new Set(labels)) {
      calls += usage.mcpCalls[l] ?? 0;
      errors += usage.mcpErrors[l] ?? 0;
    }
    count(`mcp:${server}`, calls);
    u.mcpCalls += calls;
    u.mcpErrors += errors;
    for (const [key, v] of Object.entries(usage.mcpInstructions)) {
      if (key === server || (isPlugin && key.includes(p) && key.includes(server))) u.startupChars += v.avgChars;
    }
  }
  // The LSP tool does not name its server: every server that can run gets the total; a missing binary served nothing.
  for (const l of src.lspServers) {
    count(`lsp:${l.name}`, l.commandFound === false ? 0 : usage.lspCalls);
    if (l.commandFound === false) u.lspMissing.push(l.command ? `${l.name} (${l.command})` : l.name);
  }
  u.hookRejections = usage.hookRejections[p] ?? 0;
  u.hookEvents = [...new Set(src.hooks.map((h) => h.event))].sort();

  if (!u.own) {
    for (const ev of u.hookEvents) if (CONTEXT_EVENTS.has(ev)) u.conflicts.push(`${ev} hook may add context next to af-core (start budget)`);
    const guard = src.hooks.filter((h) => h.event === 'PreToolUse' && (h.matcher === '*' || OUR_GUARDED_TOOLS.some((t) => new RegExp(`(^|[|(])${t}([|)]|$)`).test(h.matcher))));
    if (guard.length) u.conflicts.push('PreToolUse on Read/Edit/Write — overlaps with the af-controls guard');
    const sub = [...src.skills, ...src.agents, ...src.commands].filter((c) => c.mentionsSubagents).length;
    if (sub) u.conflicts.push(`${sub} instruction(s) mention subagents — we do not use subagents (heuristic)`);
  }
  if (src.problems.length) u.conflicts.push(...src.problems.map((x) => `not read: ${x}`));

  if (src.kind === 'plugin') u.removeCommand = `claude plugin uninstall ${src.id}`;
  else u.removeCommand = (src.scope ?? 'user').split(',').map((s) => `claude mcp remove ${src.name} -s ${s}${s === 'local' ? ' (in the project folder)' : ''}`).join('; ');
  return u;
}

function personalUnit(kind: 'skill' | 'agent' | 'command', name: string, chars: number, subagents: boolean | undefined, usage: Usage): Unit {
  const u = emptyUnit(kind, `personal:${kind}:${name}`, name);
  u.enabled = true;
  u.parts = { skills: kind === 'skill' ? 1 : 0, agents: kind === 'agent' ? 1 : 0, commands: kind === 'command' ? 1 : 0, mcpServers: 0, lspServers: 0, hooks: 0 };
  u.uses = kind === 'skill' ? (usage.skills[name] ?? 0) + (usage.commands[name] ?? 0) : kind === 'agent' ? (usage.agents[name] ?? 0) : (usage.commands[name] ?? 0);
  if (u.uses) u.usedParts[`${kind}:${name}`] = u.uses;
  else u.unusedParts.push(`${kind}:${name}`);
  u.startupChars = chars;
  if (subagents) u.conflicts.push('the instruction mentions subagents — we do not use subagents (heuristic)');
  const where = kind === 'skill' ? `~/.claude/skills/${name}/` : kind === 'agent' ? `~/.claude/agents/${name}.md` : `~/.claude/commands/${name.replace(/:/g, '/')}.md`;
  u.removeCommand = `move ${where} to ~/.claude/_removed/`;
  return u;
}

/** Verdict rules — in order, the first that fires decides. */
export function decide(u: Unit, days: number): void {
  const t = THRESHOLDS;
  const invocable = u.parts.skills + u.parts.agents + u.parts.commands + u.parts.mcpServers + u.parts.lspServers > 0;
  const cost = u.startupChars ? `, ~${u.startupChars} chars at start` : '';
  const set = (v: Verdict, r: string) => {
    u.verdict = v;
    u.reason = r;
  };
  if (u.enabled === false) return set('review', 'disabled but installed');
  // An LSP plugin whose server binary is missing does nothing, whatever the window.
  if (u.parts.lspServers && u.lspMissing.length === u.parts.lspServers && u.uses === 0) {
    return set(u.own ? 'review' : 'remove', `LSP server command not found: ${u.lspMissing.join(', ')} — the plugin does nothing; remove it or install the server`);
  }
  if (u.parts.lspServers && u.uses === 0 && u.parts.skills + u.parts.agents + u.parts.commands + u.parts.mcpServers === 0) {
    return set('review', `LSP tool not called in ${days} days; passive diagnostics after edits are not visible in transcripts${cost}`);
  }
  if (invocable && u.uses === 0) {
    if (days >= t.minWindowDays) return set(u.own ? 'review' : 'remove', `0 uses in ${days} days${cost}${u.own ? ' (our plugin — decide in the repository)' : ''}`);
    return set('review', `0 uses, but the window is ${days} days < ${t.minWindowDays}${cost}`);
  }
  if (!invocable && u.parts.hooks === 0) {
    return set('review', `no components found${u.conflicts.length ? `; ${u.conflicts.join('; ')}` : ''}`);
  }
  if (!invocable) {
    const note = u.hookRejections ? `, hook denials: ${u.hookRejections}` : '';
    if (u.conflicts.length && !u.own) return set('review', `hooks only (usage is not visible in transcripts)${note}; ${u.conflicts.join('; ')}`);
    return set('keep', `hooks only (usage is not visible in transcripts)${note}`);
  }
  if (u.mcpErrors >= t.minErrors && u.mcpCalls > 0 && u.mcpErrors / u.mcpCalls >= t.errorRate) {
    return set('review', `MCP errors: ${u.mcpErrors} of ${u.mcpCalls} calls (${Math.round((u.mcpErrors / u.mcpCalls) * 100)}%)`);
  }
  if (u.uses <= t.rareUses && u.startupChars >= t.expensiveChars) return set('review', `rare: ${u.uses} in ${days} days${cost}`);
  if (u.conflicts.length) return set('review', `${u.uses} uses; ${u.conflicts.join('; ')}`);
  return set('keep', `${u.uses} uses in ${days} days${cost}`);
}

export function formatAudit(r: AuditReport): string {
  const L: string[] = [];
  const w = r.window;
  L.push(`# Plugin, skill and MCP audit — ${r.generatedAt.slice(0, 10)}`, '');
  L.push(`Window: ${w.since ? `since ${w.since.slice(0, 10)}` : 'all available transcripts'} (${w.days} days), sessions: ${w.sessions}${w.firstSession ? `, first ${w.firstSession.slice(0, 10)}, last ${w.lastSession?.slice(0, 10)}` : ''}. ${r.analyzer}.`, '');
  L.push(`Summary: remove — ${r.summary.remove}, review — ${r.summary.review}, keep — ${r.summary.keep}.`, '');
  if (w.days < r.thresholds.minWindowDays) L.push(`> Window shorter than ${r.thresholds.minWindowDays} days — "remove" is not advised.`, '');
  L.push('| Verdict | Type | Name | Version | Uses | At start, chars | Reason |', '| --- | --- | --- | --- | ---: | ---: | --- |');
  for (const u of r.units) {
    L.push(`| ${u.verdict} | ${u.kind}${u.own ? ' (ours)' : ''} | ${esc(u.id)} | ${u.version ?? '—'} | ${u.uses} | ${u.startupChars || '—'} | ${esc(u.reason)} |`);
  }
  L.push('', '## Details', '');
  for (const u of r.units) {
    if (u.kind !== 'plugin' && u.kind !== 'mcp') continue;
    const parts = Object.entries(u.parts).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') || 'empty';
    const used = Object.entries(u.usedParts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
    L.push(`- **${esc(u.id)}** — ${parts}${u.hookEvents.length ? `; hooks: ${u.hookEvents.join(', ')}` : ''}${u.mcpCalls ? `; MCP: ${u.mcpCalls} calls, ${u.mcpErrors} errors` : ''}${u.lspMissing.length ? `; LSP command not found: ${u.lspMissing.join(', ')}` : ''}`);
    if (used) L.push(`  - used: ${used}`);
    if (u.unusedParts.length && used) L.push(`  - unused: ${u.unusedParts.join(', ')}`);
    for (const c of u.conflicts) L.push(`  - ⚠ ${c}`);
  }
  L.push('', '## What transcripts record at start', '');
  const o = r.observed;
  L.push(o.skillListingChars ? `- Skill listing: ${o.skillListingChars.avg} chars on average (${o.skillListingChars.sessions} sessions)` : '- Skill listing: not found in transcripts');
  const hooks = Object.entries(o.hookContext).sort((a, b) => b[1].avgChars - a[1].avgChars);
  if (hooks.length) for (const [k, v] of hooks) L.push(`- Hook context ${esc(k)}: ~${v.avgChars} chars (${v.sessions} sessions)`);
  else L.push('- Hook context: not found in transcripts');
  const mcp = Object.entries(o.mcpInstructions).sort((a, b) => b[1].avgChars - a[1].avgChars);
  for (const [k, v] of mcp) L.push(`- MCP instructions ${esc(k)}: ~${v.avgChars} chars (${v.sessions} sessions)`);
  L.push('', 'The "at start" estimate is based on descriptions in the skill, agent and command listing and on MCP instructions. MCP tool schemas and hook context are not split by plugin here — `/context` in a live session gives exact numbers.');
  const remove = r.units.filter((u) => u.verdict === 'remove' && u.removeCommand);
  if (remove.length) {
    L.push('', '## Removal commands (run only after confirmation)', '');
    for (const u of remove) L.push(`- ${esc(u.id)}: \`${u.removeCommand}\``);
  }
  const missing = Object.entries(r.found).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length || r.problems.length) {
    L.push('', '## Diagnostics', '');
    if (missing.length) L.push(`- Not found: ${missing.join(', ')}`);
    for (const p of r.problems) L.push(`- ${p}`);
  }
  L.push('', `Thresholds: window ≥ ${r.thresholds.minWindowDays} days for "remove"; "rare" ≤ ${r.thresholds.rareUses}; "expensive" ≥ ${r.thresholds.expensiveChars} chars; MCP errors ≥ ${r.thresholds.minErrors} and ≥ ${r.thresholds.errorRate * 100}%.`);
  return L.join('\n') + '\n';
}

function esc(s: string): string {
  return s.replace(/\|/g, '\\|');
}
