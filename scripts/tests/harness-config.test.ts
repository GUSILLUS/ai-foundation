import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, expandHome, loadHarnessConfig } from '../../shared/harness-config.ts';

const withFile = (content: string) => {
  const data = mkdtempSync(path.join(tmpdir(), 'af-config-'));
  mkdirSync(path.join(data, 'config'), { recursive: true });
  writeFileSync(path.join(data, 'config', 'harness.json'), content);
  return { AF_DATA_DIR: data } as NodeJS.ProcessEnv;
};

test('no file — the shipped defaults', () => {
  const data = mkdtempSync(path.join(tmpdir(), 'af-config-'));
  assert.deepEqual(loadHarnessConfig({ AF_DATA_DIR: data }), DEFAULT_CONFIG);
});

test('invalid JSON — the shipped defaults', () => {
  assert.deepEqual(loadHarnessConfig(withFile('{ nope')), DEFAULT_CONFIG);
});

test('valid values override, the rest stays default', () => {
  const c = loadHarnessConfig(withFile(JSON.stringify({ handoff: { warnTokens: 120000, restart: true }, worktreeDir: '~/wt' })));
  assert.equal(c.handoff.warnTokens, 120000);
  assert.equal(c.handoff.restart, true);
  assert.equal(c.handoff.strongTokens, DEFAULT_CONFIG.handoff.strongTokens);
  assert.equal(c.worktreeDir, '~/wt');
  assert.deepEqual(c.latency, DEFAULT_CONFIG.latency);
});

test('wrong types, non-positive numbers and malformed lists keep the defaults', () => {
  const c = loadHarnessConfig(
    withFile(JSON.stringify({ handoff: { warnTokens: 'many', restart: 'yes' }, latency: { hotMs: -5 }, guard: { secretCommands: [['op'], [42]] } })),
  );
  assert.deepEqual(c.handoff, DEFAULT_CONFIG.handoff);
  assert.equal(c.latency.hotMs, DEFAULT_CONFIG.latency.hotMs);
  assert.deepEqual(c.guard.secretCommands, DEFAULT_CONFIG.guard.secretCommands);
});

test('a valid custom secretCommands list extends the defaults, without duplicates', () => {
  const c = loadHarnessConfig(withFile(JSON.stringify({ guard: { secretCommands: [['vault', 'kv', 'get'], ['mytool', 'reveal']] } })));
  assert.deepEqual(c.guard.secretCommands, [...DEFAULT_CONFIG.guard.secretCommands, ['mytool', 'reveal']]);
});

test('an empty list from the file keeps the defaults', () => {
  const c = loadHarnessConfig(withFile(JSON.stringify({ guard: { secretCommands: [] } })));
  assert.deepEqual(c.guard.secretCommands, DEFAULT_CONFIG.guard.secretCommands);
});

test('expandHome', () => {
  assert.equal(expandHome('~', '/h'), '/h');
  assert.equal(expandHome('~/x/y', '/h'), path.join('/h', 'x/y'));
  assert.equal(expandHome('/abs', '/h'), '/abs');
});

test('guard.agentInHerdr — off by default, a boolean from the file turns it on, other types keep the default', () => {
  assert.equal(DEFAULT_CONFIG.guard.agentInHerdr, false);
  assert.equal(loadHarnessConfig(withFile(JSON.stringify({ guard: { agentInHerdr: true } }))).guard.agentInHerdr, true);
  assert.equal(loadHarnessConfig(withFile(JSON.stringify({ guard: { agentInHerdr: 'yes' } }))).guard.agentInHerdr, false);
});
