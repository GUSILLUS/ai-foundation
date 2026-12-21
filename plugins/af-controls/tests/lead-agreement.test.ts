import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

// The guard's `agent-in-herdr` (af-controls) and the start context (af-core) decide "is this a lead" separately, since
// the plugins do not import each other. Both real hooks run here against one fake `hc`: a session whose Agent call is
// denied must have been told a scout command that exists. Synthetic folders only.
const PLUGINS = path.join(import.meta.dirname, '..', '..');
const GUARD = path.join(PLUGINS, 'af-controls', 'hooks', 'guard.ts');
const START = path.join(PLUGINS, 'af-core', 'hooks', 'session-start.ts');

const base = mkdtempSync(path.join(tmpdir(), 'af-agree-'));
after(() => rmSync(base, { recursive: true, force: true }));
const repo = path.join(base, 'shop');
const plain = path.join(base, 'plain');
const data = path.join(base, 'data');
const bin = path.join(base, 'bin');
for (const d of [repo, plain, path.join(data, 'config'), bin]) mkdirSync(d, { recursive: true });
execFileSync('git', ['init', '-q', repo]);
writeFileSync(path.join(data, 'config', 'harness.json'), JSON.stringify({ guard: { agentInHerdr: true } }));
writeFileSync(path.join(bin, 'hc'), '#!/bin/sh\n[ -n "$FAKE_HC" ] || exit 1\nprintf "%s" "$FAKE_HC"\n', { mode: 0o755 });

const LEAD = JSON.stringify({ address: 't1', parent: null, labels: { 'herdr.space': 'sp' }, state: 'live' });
const WORKER = JSON.stringify({ address: 't1', parent: 't0', labels: { 'harness.role': 'worker' }, state: 'live' });
const ORPHAN = JSON.stringify({ address: 't1', parent: null, labels: { 'harness.role': 'worker' }, state: 'live' });

function hook(file: string, input: object, env: Record<string, string>) {
  const r = spawnSync(process.execPath, [file], {
    input: JSON.stringify({ session_id: 'agree', ...input }),
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: base, AF_DATA_DIR: data, CLAUDE_PLUGIN_DATA: path.join(base, 'state'), ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? (JSON.parse(r.stdout).hookSpecificOutput ?? {}) : {};
}
const denial = (cwd: string, env: Record<string, string>): string | undefined => {
  const o = hook(GUARD, { hook_event_name: 'PreToolUse', cwd, tool_name: 'Agent', tool_input: { prompt: 'look', subagent_type: 'Explore' } }, env);
  return o.permissionDecision === 'deny' ? o.permissionDecisionReason : undefined;
};
const context = (cwd: string, env: Record<string, string>): string =>
  hook(START, { hook_event_name: 'SessionStart', source: 'startup', cwd }, env).additionalContext ?? '';
const scoutScript = (text: string) => /node (\S+worker\.ts) scout --name <name> --task/.exec(text)?.[1];

const cases = [
  { name: 'git lead', cwd: repo, env: { HC_TERMINAL_ID: 't1', FAKE_HC: LEAD }, lead: true },
  { name: 'non-git lead', cwd: plain, env: { HC_TERMINAL_ID: 't1', FAKE_HC: LEAD }, lead: true },
  { name: 'worker', cwd: repo, env: { HC_TERMINAL_ID: 't1', FAKE_HC: WORKER }, lead: false },
  { name: 'worker outside git', cwd: plain, env: { HC_TERMINAL_ID: 't1', FAKE_HC: WORKER }, lead: false },
  { name: 'worker whose lead is gone', cwd: repo, env: { HC_TERMINAL_ID: 't1', FAKE_HC: ORPHAN }, lead: false },
  { name: 'herdr TUI pane', cwd: plain, env: { HERDR_PANE_ID: 'w1:p1' }, lead: false },
  { name: 'no hc terminal', cwd: repo, env: {}, lead: false },
] as { name: string; cwd: string; env: Record<string, string>; lead: boolean }[];

describe('agent-in-herdr agrees with the start context', { skip: process.platform === 'win32' ? 'the fake hc is a shell script' : false }, () => {
  for (const c of cases) {
    test(`${c.name}: ${c.lead ? 'denied, with a scout command' : 'allowed, no lead rules'}`, () => {
      const denied = denial(c.cwd, c.env);
      const script = scoutScript(context(c.cwd, c.env));
      assert.equal(denied !== undefined, c.lead, 'guard');
      assert.equal(script !== undefined, c.lead, 'start context');
      if (script) assert.ok(existsSync(script), script);
    });
  }
  test('herdr silent at start, back later: the denied session still knows the scout command', () => {
    const script = scoutScript(context(plain, { HC_TERMINAL_ID: 't1' }));
    assert.ok(script && existsSync(script));
    assert.ok(denial(plain, { HC_TERMINAL_ID: 't1', FAKE_HC: LEAD }));
  });
  test('the denial sends the session to scouts and rules out doing the work alone', () => {
    const text = denial(plain, { HC_TERMINAL_ID: 't1', FAKE_HC: LEAD }) ?? '';
    assert.match(text, /not a reason to do the work (alone|yourself)/);
    assert.match(text, /several .*in parallel/);
    assert.match(text, /worker\.ts scout --name <n> --task/);
    assert.match(text, /session start context/);
  });
});
