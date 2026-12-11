import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  coherenceNote,
  collectTexts,
  fingerprint,
  formatCoherence,
  hookContext,
  matchesStartup,
  matchTopics,
  readPluginSet,
  readState,
  sentences,
  writeState,
} from '../lib/coherence.ts';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'coherence-check.ts');
const AF_CORE = path.join(import.meta.dirname, '..', '..', 'af-core');

function tempDir(t: { after: (fn: () => void) => void }): string {
  const d = mkdtempSync(path.join(tmpdir(), 'af-coherence-test-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** A fake Claude config folder with the given plugins; each plugin folder gets its files. */
function fakeConfig(root: string, plugins: { id: string; version: string; enabled: boolean; files?: Record<string, string> }[]): string {
  const config = path.join(root, 'claude');
  mkdirSync(path.join(config, 'plugins'), { recursive: true });
  const installed: Record<string, unknown> = {};
  const enabled: Record<string, boolean> = {};
  for (const p of plugins) {
    const dir = path.join(root, 'cache', p.id.replace('@', '-'));
    mkdirSync(dir, { recursive: true });
    for (const [rel, text] of Object.entries(p.files ?? {})) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    }
    installed[p.id] = [{ scope: 'user', version: p.version, installPath: dir }];
    enabled[p.id] = p.enabled;
  }
  writeFileSync(path.join(config, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: installed }));
  writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ enabledPlugins: enabled }));
  return config;
}

const HOOK_JS = `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'You MUST invoke the helper skill before any response. Always announce what you are doing. HOME=' + process.env.HOME } }));`;
const pushy = (hooksJson: unknown) => ({
  'hooks/start.js': HOOK_JS,
  'hooks/hooks.json': JSON.stringify(hooksJson),
});
const execForm = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: process.execPath, args: ['${CLAUDE_PLUGIN_ROOT}/hooks/start.js'] }] }] } };

describe('plugin set', () => {
  test('fingerprint changes on install, update and enable/disable, not on order', (t) => {
    const root = tempDir(t);
    const a = readPluginSet(fakeConfig(path.join(root, '1'), [{ id: 'x@m', version: '1', enabled: true }, { id: 'y@m', version: '1', enabled: true }]))!;
    const b = readPluginSet(fakeConfig(path.join(root, '2'), [{ id: 'y@m', version: '1', enabled: true }, { id: 'x@m', version: '1', enabled: true }]))!;
    assert.equal(fingerprint(a), fingerprint(b));
    const off = a.map((p) => (p.id === 'x@m' ? { ...p, enabled: false } : p));
    const bumped = a.map((p) => (p.id === 'x@m' ? { ...p, version: '2' } : p));
    const fewer = a.slice(1);
    for (const other of [off, bumped, fewer]) assert.notEqual(fingerprint(other), fingerprint(a));
  });

  test('no installed_plugins.json → null', (t) => {
    assert.equal(readPluginSet(path.join(tempDir(t), 'none')), null);
  });
});

describe('texts', () => {
  test('hookContext reads every spelling and plain stdout', () => {
    assert.equal(hookContext(JSON.stringify({ hookSpecificOutput: { additionalContext: 'a' } })), 'a');
    assert.equal(hookContext(JSON.stringify({ additionalContext: 'b' })), 'b');
    assert.equal(hookContext(JSON.stringify({ additional_context: 'c' })), 'c');
    assert.equal(hookContext(JSON.stringify({ continue: true })), '');
    assert.equal(hookContext('plain text\n'), 'plain text');
    assert.equal(hookContext(''), '');
  });

  test('matchesStartup', () => {
    assert.equal(matchesStartup(undefined), true);
    assert.equal(matchesStartup('*'), true);
    assert.equal(matchesStartup('startup|clear'), true);
    assert.equal(matchesStartup('compact'), false);
  });

  test('sentences: markup, tables, tags and code dropped', () => {
    const s = sentences('# Title here\n- **Bold rule** applies to everything. Second sentence here.\n| a cell with words | b |\n|---|---|\n<SUBAGENT-STOP>\n```\ncode line that is long enough\n```\n');
    assert.deepEqual(s, ['Bold rule applies to everything.', 'Second sentence here.', 'a cell with words | b']);
  });

  test('another plugin\'s SessionStart runs in a sandbox; ours and disabled ones are skipped', (t) => {
    const root = tempDir(t);
    const config = fakeConfig(root, [
      { id: 'pushy@m', version: '1', enabled: true, files: pushy(execForm) },
      { id: 'off@m', version: '1', enabled: false, files: pushy(execForm) },
      { id: 'af-core@ai-foundation', version: '1', enabled: true, files: pushy(execForm) },
    ]);
    const c = collectTexts(readPluginSet(config)!, AF_CORE);
    assert.deepEqual(c.theirs.map((x) => x.source), ['pushy SessionStart']);
    const home = /HOME=(\S+)/.exec(c.theirs[0]!.text)![1]!;
    assert.match(path.basename(home), /^af-coherence-/);
    assert.ok(c.ours.some((x) => x.source === 'af-core rules'));
    assert.deepEqual(c.problems, []);
  });

  test('shell-form hook with a startup matcher; a failing hook is reported, not thrown', (t) => {
    const root = tempDir(t);
    const shell = { hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: `"${process.execPath}" "\${CLAUDE_PLUGIN_ROOT}/hooks/start.js"` }] }, { matcher: 'compact', hooks: [{ type: 'command', command: 'never-runs' }] }] } };
    const failing = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: process.execPath, args: ['-e', 'process.exit(3)'] }] }] } };
    const config = fakeConfig(root, [
      { id: 'shell@m', version: '1', enabled: true, files: pushy(shell) },
      { id: 'broken@m', version: '1', enabled: true, files: pushy(failing) },
    ]);
    const c = collectTexts(readPluginSet(config)!, AF_CORE);
    assert.deepEqual(c.theirs.map((x) => x.source), ['shell SessionStart']);
    assert.deepEqual(c.problems, ['broken SessionStart: exit 3']);
  });
});

describe('topics', () => {
  test('a topic is listed when both sides speak; the workflow topic even when only theirs does', () => {
    const m = matchTopics({
      ours: [{ source: 'af-core rules', text: 'Reply in the language of the user.' }],
      theirs: [{ source: 'x SessionStart', text: 'Always reply in English. You MUST invoke the skill before any response. Use parallel agents a lot.' }],
    });
    assert.deepEqual(m.map((x) => x.topic.id), ['language', 'workflow']);
    const md = formatCoherence({ ours: [], theirs: [{ source: 'x SessionStart', text: '...' }], problems: ['y: install folder not found'] }, m, new Date('2026-12-11T00:00:00Z'), ['x']);
    assert.match(md, /## Reply language[\s\S]*> Reply in the language of the user\.[\s\S]*> Always reply in English\./);
    assert.match(md, /## Mandatory workflow before acting\n\n\*\*Ours\*\* — nothing in the rules; AI Foundation principle 10/);
    assert.match(md, /## Not read\n\n- y: install folder not found/);
  });
});

describe('trigger', () => {
  const now = new Date('2026-12-11T10:00:00Z');
  const setup = (t: { after: (fn: () => void) => void }) => {
    const root = tempDir(t);
    const config = fakeConfig(root, [{ id: 'x@m', version: '1', enabled: true }]);
    return { CLAUDE_CONFIG_DIR: config, AF_DATA_DIR: path.join(root, 'data') } as NodeJS.ProcessEnv;
  };

  test('new plugin set → starts once, silent; done with topics → named once', (t) => {
    const env = setup(t);
    const calls: string[] = [];
    const start = (fp: string) => (calls.push(fp), true);
    assert.equal(coherenceNote(env, now, start), null);
    assert.equal(calls.length, 1);
    assert.equal(readState(env)?.status, 'running');
    assert.equal(coherenceNote(env, new Date(now.getTime() + 60_000), start), null, 'running, not stale');
    assert.equal(calls.length, 1);
    writeState({ fingerprint: calls[0]!, status: 'done', at: now.toISOString(), file: '/d/coherence-2026-12-11.md', topics: 2 }, env);
    assert.equal(coherenceNote(env, now, start), "plugin set changed: 2 topic(s) where other plugins' start text meets ours → /d/coherence-2026-12-11.md");
    assert.equal(coherenceNote(env, now, start), null, 'named once');
    assert.equal(calls.length, 1);
  });

  test('done with no topics → silent; stale running and old failure → started again', (t) => {
    const env = setup(t);
    const calls: string[] = [];
    const start = (fp: string) => (calls.push(fp), true);
    coherenceNote(env, now, start);
    const fp = calls[0]!;
    writeState({ fingerprint: fp, status: 'done', at: now.toISOString(), file: 'f', topics: 0 }, env);
    assert.equal(coherenceNote(env, now, start), null);
    writeState({ fingerprint: fp, status: 'running', at: new Date(now.getTime() - 2 * 3_600_000).toISOString() }, env);
    coherenceNote(env, now, start);
    assert.equal(calls.length, 2);
    writeState({ fingerprint: fp, status: 'failed', at: new Date(now.getTime() - 3_600_000).toISOString() }, env);
    coherenceNote(env, now, start);
    assert.equal(calls.length, 2, 'recent failure waits a day');
    writeState({ fingerprint: fp, status: 'failed', at: new Date(now.getTime() - 25 * 3_600_000).toISOString() }, env);
    coherenceNote(env, now, start);
    assert.equal(calls.length, 3);
  });

  test('start fails → state failed; no config → nothing', (t) => {
    const env = setup(t);
    assert.equal(coherenceNote(env, now, () => false), null);
    assert.equal(readState(env)?.status, 'failed');
    assert.equal(coherenceNote({ ...env, CLAUDE_CONFIG_DIR: path.join(tempDir(t), 'none') }, now, () => assert.fail('no start')), null);
  });
});

test('script: writes the report and a done state for the given fingerprint', (t) => {
  const root = tempDir(t);
  const config = fakeConfig(root, [{ id: 'pushy@m', version: '1', enabled: true, files: pushy(execForm) }]);
  const data = path.join(root, 'data');
  const r = spawnSync(process.execPath, [SCRIPT, '--fingerprint', 'abc'], { env: { ...process.env, CLAUDE_CONFIG_DIR: config, AF_DATA_DIR: data }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const state = readState({ AF_DATA_DIR: data })!;
  assert.equal(state.fingerprint, 'abc');
  assert.equal(state.status, 'done');
  assert.ok(state.topics! >= 1);
  assert.match(readFileSync(state.file!, 'utf8'), /## Mandatory workflow before acting[\s\S]*You MUST invoke the helper skill/);
});

