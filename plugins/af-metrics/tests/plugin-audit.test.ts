import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildAudit, decide, formatAudit, THRESHOLDS, type Unit } from '../lib/audit.ts';
import { collectInstalled, parseYamlFrontmatter } from '../lib/audit-inventory.ts';
import { collectUsage, textLength } from '../lib/audit-usage.ts';
import { findTranscriptFiles } from '../lib/transcripts.ts';

/**
 * Everything is synthetic and generated in a temp folder: installPath in installed_plugins.json
 * must be absolute, and we keep no real paths in git fixtures.
 */

const CLI = path.join(import.meta.dirname, '..', 'scripts', 'plugin-audit.ts');
const SENTINEL = 'zz-sentinel-value-0000';
const CLIENT_PATH = '/fixtures/client-zz/project-zz';
const NOW = new Date('2026-11-23T12:00:00.000Z');
const SINCE = '2026-10-24T12:00:00.000Z';

const root = mkdtempSync(path.join(tmpdir(), 'af-audit-'));
after(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, content: string | object): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

function skillMd(name: string, description: string, extra = '', body = 'Body.'): string {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}\n`;
}

/** A full synthetic ~/.claude: plugins, personal skills, MCP, transcripts. */
function makeConfig(dir: string): { config: string; claudeJson: string } {
  const config = path.join(dir, '.claude');
  const plugins = path.join(dir, 'installed');

  // alpha: two skills (one used), an agent, an MCP server, SessionStart and PreToolUse hooks, a subagent mention.
  const alpha = path.join(plugins, 'alpha');
  write(path.join(alpha, '.claude-plugin', 'plugin.json'), { name: 'alpha', version: '1.2.0' });
  write(path.join(alpha, 'skills', 'used-skill', 'SKILL.md'), skillMd('used-skill', 'Does a thing.'));
  write(path.join(alpha, 'skills', 'idle-skill', 'SKILL.md'), skillMd('idle-skill', '>\n  Folded\n  description.', '', 'Dispatch parallel agents for each task.'));
  write(path.join(alpha, 'agents', 'helper.md'), '---\nname: helper\ndescription: Helps.\n---\n');
  write(path.join(alpha, '.mcp.json'), { mcpServers: { tracker: { command: 'node', env: { TOKEN: SENTINEL } } } });
  write(path.join(alpha, 'hooks', 'hooks.json'), { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node' }] }], PreToolUse: [{ matcher: 'Read|Grep', hooks: [] }] } });

  // beta: only a command, used via slash; Stop hooks — from a path in the manifest.
  const beta = path.join(plugins, 'beta');
  write(path.join(beta, '.claude-plugin', 'plugin.json'), { name: 'beta', version: '0.1.0', hooks: './extra-hooks.json' });
  write(path.join(beta, 'commands', 'cmd.md'), '---\ndescription: A command.\n---\n');
  write(path.join(beta, 'extra-hooks.json'), { hooks: { Stop: [{ hooks: [] }] } });

  // gamma: disabled. hooksonly: a hook only. ghost: the folder does not exist. af-controls: ours, a hook only.
  const gamma = path.join(plugins, 'gamma');
  write(path.join(gamma, 'skills', 'used-skill', 'SKILL.md'), skillMd('used-skill', 'Same short name as alpha.'));
  const hooksonly = path.join(plugins, 'hooksonly');
  write(path.join(hooksonly, 'hooks', 'hooks.json'), { hooks: { PostToolUse: [{ matcher: '*', hooks: [] }] } });
  const ours = path.join(plugins, 'af-controls');
  write(path.join(ours, 'hooks', 'hooks.json'), { hooks: { PreToolUse: [{ matcher: 'Read|Edit|Write', hooks: [] }] } });

  // lsp-missing: no plugin.json, strict: false — lspServers only in the marketplace entry, binary absent.
  // lsp-ok: .lsp.json with a binary that resolves; the transcript has one LSP call.
  const lspMissing = path.join(plugins, 'lsp-missing');
  write(path.join(lspMissing, 'README.md'), 'Synthetic.');
  const lspOk = path.join(plugins, 'lsp-ok');
  write(path.join(lspOk, '.lsp.json'), { okls: { command: 'zz-present-ls', args: [SENTINEL] } });
  write(path.join(config, 'plugins', 'marketplaces', 'mkt', '.claude-plugin', 'marketplace.json'), {
    name: 'mkt',
    plugins: [{ name: 'lsp-missing', source: './plugins/lsp-missing', strict: false, lspServers: { zzls: { command: 'zz-missing-ls', args: ['--stdio'] } } }],
  });

  const entry = (p: string, version: string) => [{ scope: 'user', installPath: p, version, installedAt: '2026-10-01T00:00:00.000Z', lastUpdated: '2026-11-01T00:00:00.000Z' }];
  write(path.join(config, 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: {
      'alpha@mkt': entry(alpha, '1.2.0'),
      'beta@mkt': entry(beta, '0.1.0'),
      'gamma@mkt': entry(gamma, '2.0.0'),
      'hooksonly@mkt': entry(hooksonly, '1.0.0'),
      'ghost@mkt': entry(path.join(plugins, 'missing'), '1.0.0'),
      'af-controls@ai-foundation': entry(ours, '0.1.3'),
      'lsp-missing@mkt': entry(lspMissing, '1.0.0'),
      'lsp-ok@mkt': entry(lspOk, '1.0.0'),
    },
  });
  write(path.join(config, 'settings.json'), { enabledPlugins: { 'alpha@mkt': true, 'beta@mkt': true, 'gamma@mkt': false, 'hooksonly@mkt': true, 'af-controls@ai-foundation': true } });

  // Personal: a skill with disable-model-invocation (not in the listing) and a skill unused in the window.
  write(path.join(config, 'skills', 'mine', 'SKILL.md'), skillMd('mine', 'Personal.', 'disable-model-invocation: true\n'));
  write(path.join(config, 'skills', 'unused-mine', 'SKILL.md'), skillMd('unused-mine', 'Personal unused.'));

  const claudeJson = path.join(dir, '.claude.json');
  write(claudeJson, {
    mcpServers: { docs: { type: 'http', url: 'https://fixtures.invalid', headers: { Authorization: SENTINEL } } },
    projects: { [CLIENT_PATH]: { mcpServers: { docs: { command: 'x' }, localdb: { command: 'y', env: { PASS: SENTINEL } } } } },
  });

  // Transcripts: an old session (outside the 30-day window) and a new one.
  const s1 = '00000000-0000-4000-8000-00000000a001';
  const s2 = '00000000-0000-4000-8000-00000000a002';
  let n = 0;
  const rec = (session: string, ts: string, type: string, extra: object) =>
    JSON.stringify({ type, uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, sessionId: session, timestamp: ts, version: '2.1.321', cwd: '/fixtures/project-a', ...extra });
  const toolUse = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
  const old = [
    rec(s1, '2026-09-01T10:00:00.000Z', 'user', { origin: { kind: 'human' }, message: { role: 'user', content: '<fixture>' } }),
    rec(s1, '2026-09-01T10:00:01.000Z', 'assistant', { message: { id: 'm-old', model: 'm', content: [toolUse('t-old', 'Skill', { skill: 'unused-mine' })] } }),
  ];
  const fresh = [
    rec(s2, '2026-11-20T10:00:00.000Z', 'attachment', { attachment: { type: 'skill_listing', content: 'x'.repeat(300), skillCount: 3 } }),
    rec(s2, '2026-11-20T10:00:00.000Z', 'attachment', { attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', hookName: 'SessionStart:startup', content: ['y'.repeat(120)] } }),
    rec(s2, '2026-11-20T10:00:00.000Z', 'attachment', { attachment: { type: 'mcp_instructions_delta', addedNames: ['plugin:alpha:tracker'], addedBlocks: ['z'.repeat(2500)] } }),
    rec(s2, '2026-11-20T10:00:01.000Z', 'user', { origin: { kind: 'human' }, message: { role: 'user', content: '<command-name>/beta:cmd</command-name>' } }),
    rec(s2, '2026-11-20T10:00:02.000Z', 'assistant', {
      message: {
        id: 'm1',
        model: 'm',
        content: [
          toolUse('t1', 'Skill', { skill: 'alpha:used-skill' }),
          toolUse('t2', 'mcp__plugin_alpha_tracker__get', {}),
          toolUse('t3', 'mcp__plugin_alpha_tracker__get', {}),
          toolUse('t4', 'mcp__docs__search', {}),
          toolUse('t5', 'Agent', { subagent_type: 'alpha:helper' }),
          toolUse('t6', 'Read', { file_path: '/fixtures/project-a/.env' }),
          toolUse('t7', 'LSP', { operation: 'hover', filePath: '/fixtures/project-a/a.ts' }),
        ],
      },
    }),
    rec(s2, '2026-11-20T10:00:03.000Z', 'user', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: '<fixture>' }] } }),
    rec(s2, '2026-11-20T10:00:04.000Z', 'user', {
      permissionDecision: { decision: 'reject', source: 'hook', reasonCode: 'hook:PreToolUse' },
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't6', is_error: true, content: '[af-controls/env-guard] denied' }] },
    }),
  ];
  write(path.join(config, 'projects', '-fixtures-project-a', `${s1}.jsonl`), old.join('\n') + '\n');
  write(path.join(config, 'projects', '-fixtures-project-a', `${s2}.jsonl`), fresh.join('\n') + '\n');
  return { config, claudeJson };
}

const full = makeConfig(path.join(root, 'full'));
const findCommand = (c: string) => c === 'zz-present-ls';
const files = findTranscriptFiles(full.config);
const projects = path.join(full.config, 'projects');

describe('inventory', () => {
  const inst = collectInstalled({ configDir: full.config, claudeJson: full.claudeJson, findCommand });
  const byId = (id: string) => inst.sources.find((s) => s.id === id);

  test('plugins: components, hooks, MCP and versions', () => {
    const alpha = byId('alpha@mkt');
    assert.ok(alpha);
    assert.deepEqual(alpha.skills.map((s) => s.name).sort(), ['idle-skill', 'used-skill']);
    assert.deepEqual(alpha.agents.map((a) => a.name), ['helper']);
    assert.deepEqual(alpha.mcpServers, ['tracker']);
    assert.deepEqual(alpha.hooks.map((h) => `${h.event}:${h.matcher}`).sort(), ['PreToolUse:Read|Grep', 'SessionStart:*']);
    assert.equal(alpha.version, '1.2.0');
    assert.equal(alpha.enabled, true);
    assert.equal(alpha.skills.find((s) => s.name === 'idle-skill')?.mentionsSubagents, true);
    assert.deepEqual(byId('beta@mkt')?.hooks.map((h) => h.event), ['Stop']);
    assert.deepEqual(byId('beta@mkt')?.commands.map((c) => c.name), ['cmd']);
    assert.equal(byId('gamma@mkt')?.enabled, false);
    assert.deepEqual(byId('ghost@mkt')?.problems, ['install folder not found']);
  });

  test('LSP servers: .lsp.json and a strict: false marketplace entry; command base name only', () => {
    assert.deepEqual(byId('lsp-missing@mkt')?.lspServers, [{ name: 'zzls', command: 'zz-missing-ls', commandFound: false }]);
    assert.deepEqual(byId('lsp-ok@mkt')?.lspServers, [{ name: 'okls', command: 'zz-present-ls', commandFound: true }]);
    assert.deepEqual(byId('alpha@mkt')?.lspServers, []);
    assert.ok(!JSON.stringify(inst).includes(SENTINEL));
  });

  test('personal skills: disable-model-invocation adds no characters to the listing', () => {
    const personal = byId('personal');
    assert.equal(personal?.skills.find((s) => s.name === 'mine')?.listingChars, 0);
    assert.ok((personal?.skills.find((s) => s.name === 'unused-mine')?.listingChars ?? 0) > 0);
  });

  test('MCP from ~/.claude.json: names and scopes only, no env, headers or project paths', () => {
    assert.equal(byId('docs')?.scope, 'user,local');
    assert.equal(byId('localdb')?.scope, 'local');
    const dump = JSON.stringify(inst);
    assert.ok(!dump.includes(SENTINEL));
    assert.ok(!dump.includes(CLIENT_PATH));
    assert.ok(!dump.includes('fixtures.invalid'));
  });
});

describe('usage', () => {
  test('the window drops old sessions', async () => {
    const u = await collectUsage(files, projects, SINCE);
    assert.equal(u.sessions, 1);
    assert.equal(u.skills['unused-mine'], undefined);
    const all = await collectUsage(files, projects);
    assert.equal(all.sessions, 2);
    assert.equal(all.skills['unused-mine'], 1);
  });

  test('skills, agents, MCP with errors, slash commands, our hook denials', async () => {
    const u = await collectUsage(files, projects, SINCE);
    assert.equal(u.skills['alpha:used-skill'], 1);
    assert.equal(u.agents['alpha:helper'], 1);
    assert.equal(u.mcpCalls['mcp__plugin_alpha_tracker'], 2);
    assert.equal(u.mcpErrors['mcp__plugin_alpha_tracker'], 1);
    assert.equal(u.mcpCalls['mcp__docs'], 1);
    assert.equal(u.commands['beta:cmd'], 1);
    assert.equal(u.hookRejections['af-controls'], 1);
    assert.equal(u.lspCalls, 1);
    assert.equal(u.lspErrors, 0);
  });

  test('start context from the transcript — lengths only', async () => {
    const u = await collectUsage(files, projects, SINCE);
    assert.deepEqual(u.skillListingChars, { sessions: 1, avg: 300 });
    assert.deepEqual(u.hookContext['SessionStart:startup'], { sessions: 1, avgChars: 120 });
    assert.deepEqual(u.mcpInstructions['plugin:alpha:tracker'], { sessions: 1, avgChars: 2500 });
  });

  test('textLength: strings, arrays, blocks', () => {
    assert.equal(textLength('abc'), 3);
    assert.equal(textLength(['ab', { text: 'cde' }, { content: [{ text: 'f' }] }]), 6);
    assert.equal(textLength(42), 0);
  });
});

describe('verdicts', async () => {
  const inst = collectInstalled({ configDir: full.config, claudeJson: full.claudeJson, findCommand });
  const usage = await collectUsage(files, projects, SINCE);
  const report = buildAudit(inst, usage, { since: SINCE, now: NOW, analyzer: 'test' });
  const unit = (id: string) => report.units.find((u) => u.id === id) as Unit;

  test('window in days from since', () => {
    assert.equal(report.window.days, 30);
  });

  test('a used plugin with conflicts — review, with the reasons listed', () => {
    const a = unit('alpha@mkt');
    assert.equal(a.uses, 4); // skill, agent, 2 MCP calls
    assert.deepEqual(a.usedParts, { 'skill:used-skill': 1, 'agent:helper': 1, 'mcp:tracker': 2 });
    assert.deepEqual(a.unusedParts, ['skill:idle-skill']);
    assert.ok(a.startupChars >= 2500, 'MCP instructions counted');
    assert.equal(a.verdict, 'review');
    assert.ok(a.conflicts.some((c) => c.startsWith('SessionStart hook')));
    assert.ok(a.conflicts.some((c) => c.includes('af-controls guard')), 'PreToolUse on Read overlaps with the guard');
    assert.ok(a.conflicts.some((c) => c.includes('subagents')));
    assert.ok(a.conflicts.some((c) => c.includes('skill "used-skill" also exists in: gamma')));
  });

  test('beta: command used, Stop does not conflict — keep', () => {
    assert.equal(unit('beta@mkt').uses, 1);
    assert.equal(unit('beta@mkt').verdict, 'keep');
  });

  test('disabled and empty — review', () => {
    assert.equal(unit('gamma@mkt').verdict, 'review');
    assert.equal(unit('gamma@mkt').reason, 'disabled but installed');
    assert.equal(unit('ghost@mkt').verdict, 'review');
    assert.match(unit('ghost@mkt').reason, /no components found; not read: install folder not found/);
  });

  test('a third-party hooks-only plugin without conflicts — keep', () => {
    assert.equal(unit('hooksonly@mkt').verdict, 'keep');
    assert.match(unit('hooksonly@mkt').reason, /hooks only/);
  });

  test('LSP: a missing server binary — remove with the reason; a working server gets the LSP calls — keep', () => {
    const missing = unit('lsp-missing@mkt');
    assert.equal(missing.verdict, 'remove');
    assert.match(missing.reason, /LSP server command not found: zzls \(zz-missing-ls\)/);
    assert.equal(missing.uses, 0);
    const ok = unit('lsp-ok@mkt');
    assert.equal(ok.uses, 1);
    assert.equal(ok.verdict, 'keep');
  });

  test('a personal skill unused for 30 days — remove, with a path to move', () => {
    const u = unit('personal:skill:unused-mine');
    assert.equal(u.verdict, 'remove');
    assert.match(u.removeCommand ?? '', /~\/\.claude\/skills\/unused-mine\//);
  });

  test('our hooks-only plugin — keep, with denials', () => {
    const u = unit('af-controls@ai-foundation');
    assert.equal(u.own, true);
    assert.equal(u.verdict, 'keep');
    assert.match(u.reason, /hook denials: 1/);
  });

  test('standalone MCP: calls are counted, removal command per scope', () => {
    assert.equal(unit('docs').uses, 1);
    assert.equal(unit('docs').verdict, 'keep');
    assert.equal(unit('localdb').verdict, 'remove');
    assert.equal(unit('localdb').removeCommand, 'claude mcp remove localdb -s local (in the project folder)');
  });

  test('report without secrets or client paths; removal commands only for "remove"', () => {
    const md = formatAudit(report);
    const json = JSON.stringify(report);
    for (const s of [md, json]) {
      assert.ok(!s.includes(SENTINEL));
      assert.ok(!s.includes(CLIENT_PATH));
      assert.ok(!s.includes(root));
    }
    assert.match(md, /## Removal commands/);
    assert.match(md, /claude mcp remove localdb -s local/);
    assert.ok(!md.includes('claude plugin uninstall beta@mkt'));
  });
});

describe('decide rules', () => {
  const base = (over: Partial<Unit> = {}): Unit => ({
    kind: 'plugin',
    id: 'p@m',
    name: 'p',
    version: null,
    enabled: true,
    own: false,
    parts: { skills: 1, agents: 0, commands: 0, mcpServers: 0, lspServers: 0, hooks: 0 },
    uses: 0,
    usedParts: {},
    unusedParts: [],
    mcpCalls: 0,
    mcpErrors: 0,
    lspMissing: [],
    hookRejections: 0,
    startupChars: 100,
    hookEvents: [],
    conflicts: [],
    verdict: 'keep',
    reason: '',
    removeCommand: null,
    ...over,
  });

  test('a short window does not advise "remove"', () => {
    const u = base();
    decide(u, THRESHOLDS.minWindowDays - 1);
    assert.equal(u.verdict, 'review');
    decide(u, THRESHOLDS.minWindowDays);
    assert.equal(u.verdict, 'remove');
  });

  test('our unused plugin — review, not remove', () => {
    const u = base({ own: true });
    decide(u, 60);
    assert.equal(u.verdict, 'review');
  });

  test('MCP errors from the threshold', () => {
    const mcp = { skills: 0, agents: 0, commands: 0, mcpServers: 1, lspServers: 0, hooks: 0 };
    const u = base({ uses: 10, mcpCalls: 10, mcpErrors: 5, parts: mcp });
    decide(u, 30);
    assert.equal(u.verdict, 'review');
    assert.match(u.reason, /MCP errors: 5 of 10/);
    const ok = base({ uses: 10, mcpCalls: 10, mcpErrors: 4, parts: mcp });
    decide(ok, 30);
    assert.equal(ok.verdict, 'keep');
  });

  test('rare and expensive — review', () => {
    const u = base({ uses: THRESHOLDS.rareUses, startupChars: THRESHOLDS.expensiveChars });
    decide(u, 30);
    assert.equal(u.verdict, 'review');
    assert.match(u.reason, /^rare/);
  });
});

describe('frontmatter', () => {
  test('block scalars and quotes', () => {
    const fm = parseYamlFrontmatter('---\nname: "x"\ndescription: |\n  line one\n  line two\nwhen_to_use: >-\n  folded\n  text\nother: plain\n---\nbody');
    assert.deepEqual(fm, { name: 'x', description: 'line one\nline two', when_to_use: 'folded text', other: 'plain' });
  });

  test('no frontmatter — empty', () => {
    assert.deepEqual(parseYamlFrontmatter('# title'), {});
  });
});

describe('CLI and degradation', () => {
  const run = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

  test('--print with --all: report without writing files', () => {
    const r = run(['--all', '--print', '--config-dir', full.config, '--claude-json', full.claudeJson]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /# Plugin, skill and MCP audit/);
    assert.match(r.stdout, /all available transcripts/);
  });

  test('writing the report to --out', () => {
    const out = path.join(root, 'out');
    const r = run(['--days', '30', '--out', out, '--config-dir', full.config, '--claude-json', full.claudeJson]);
    assert.equal(r.status, 0, r.stderr);
    const name = r.stdout.match(/plugin-audit-\d{4}-\d{2}-\d{2}/)?.[0];
    assert.ok(name);
    assert.ok(JSON.parse(readFileSync(path.join(out, `${name}.json`), 'utf8')).units.length > 0);
  });

  test('invalid flags — exit 2', () => {
    assert.equal(run(['--all', '--days', '5']).status, 2);
    assert.equal(run(['--since', '2026-13-45']).status, 2);
    assert.equal(run(['--days', '0']).status, 2);
  });

  test('empty Claude Code folder — a report without crashing, diagnostics', () => {
    const empty = path.join(root, 'empty');
    mkdirSync(empty, { recursive: true });
    const r = run(['--print', '--config-dir', empty, '--claude-json', path.join(empty, 'none.json')]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Not found: .*installed_plugins\.json/);
  });

  test('broken JSON — diagnostics, no crash', () => {
    const broken = path.join(root, 'broken');
    write(path.join(broken, 'plugins', 'installed_plugins.json'), '{not json');
    write(path.join(broken, 'settings.json'), '[]');
    const r = run(['--print', '--config-dir', broken, '--claude-json', path.join(broken, 'none.json')]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /installed_plugins\.json: does not parse as JSON/);
  });
});
