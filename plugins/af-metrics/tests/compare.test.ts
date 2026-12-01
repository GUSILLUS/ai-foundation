import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildComparison, collectAvailability, median, serverPrefixes } from '../lib/compare.ts';
import { collectSessions } from '../lib/metrics.ts';
import { findTranscriptFiles } from '../lib/transcripts.ts';

/** Synthetic transcripts in a temp folder: sessions with an MCP server available, without, and switched off mid-session. */

const CLI = path.join(import.meta.dirname, '..', 'scripts', 'analyze-history.ts');
const SERVER = 'graph-srv';
const root = mkdtempSync(path.join(tmpdir(), 'af-compare-'));
after(() => rmSync(root, { recursive: true, force: true }));
const config = path.join(root, '.claude');
const projects = path.join(config, 'projects');

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

interface Spec {
  id: string;
  project: string;
  /** `added` — server tools appear; `removed` — then disappear. */
  server: 'none' | 'added' | 'removed';
  reads: number;
  serverCalls: number;
  tokens: number;
  /** Two consecutive edit turns — one edit round. */
  rework: boolean;
}

function session(s: Spec): void {
  const cwd = `/fixtures/${s.project}`;
  const rec = (type: string, extra: object) => JSON.stringify({ type, uuid: uuid(), sessionId: s.id, timestamp: '2026-12-02T10:00:00.000Z', version: '2.1.333', cwd, ...extra });
  const usage = (input: number) => ({ input_tokens: input, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  const lines: string[] = [];
  if (s.server !== 'none') lines.push(rec('attachment', { attachment: { type: 'deferred_tools_delta', addedNames: ['WebSearch', `mcp__${SERVER}__search_graph`], removedNames: [] } }));
  lines.push(rec('user', { origin: { kind: 'human' }, message: { role: 'user', content: '<fixture>' } }));
  if (s.server === 'removed') lines.push(rec('attachment', { attachment: { type: 'deferred_tools_delta', addedNames: [], removedNames: [`mcp__${SERVER}__search_graph`] } }));
  const tools = [
    ...Array.from({ length: s.reads }, (_, i) => ({ type: 'tool_use', id: `${s.id}-r${i}`, name: 'Read', input: { file_path: `${cwd}/f${i}.ts` } })),
    ...Array.from({ length: s.serverCalls }, (_, i) => ({ type: 'tool_use', id: `${s.id}-g${i}`, name: `mcp__${SERVER}__search_graph`, input: {} })),
  ];
  lines.push(rec('assistant', { message: { id: `${s.id}-m1`, role: 'assistant', model: 'm', content: tools, usage: usage(s.tokens) } }));
  lines.push(rec('user', { message: { role: 'user', content: tools.map((t) => ({ type: 'tool_result', tool_use_id: t.id, content: 'x'.repeat(100) })) } }));
  const edit = (k: number) => {
    lines.push(rec('assistant', { message: { id: `${s.id}-e${k}`, role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: `${s.id}-edit${k}`, name: 'Edit', input: { file_path: `${cwd}/a.ts`, old_string: '<fixture>', new_string: '<fixture>' } }], usage: usage(10) } }));
    lines.push(rec('user', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `${s.id}-edit${k}`, content: 'ok' }] } }));
  };
  edit(1);
  if (s.rework) {
    lines.push(rec('user', { origin: { kind: 'human' }, message: { role: 'user', content: '<fixture>' } }));
    edit(2);
  }
  const file = path.join(projects, `-fixtures-${s.project}`, `${s.id}.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.join('\n') + '\n');
}

const id = (k: number) => `00000000-0000-4000-8000-00000000c${String(k).padStart(3, '0')}`;
// With the server: fewer reads and tokens; one session never calls it.
for (let k = 1; k <= 4; k++) session({ id: id(k), project: 'proj-a', server: 'added', reads: 2, serverCalls: k === 4 ? 0 : 2, tokens: 1000, rework: false });
// Without: more reads and tokens, one rework.
for (let k = 5; k <= 8; k++) session({ id: id(k), project: 'proj-a', server: 'none', reads: 6, serverCalls: 0, tokens: 3000, rework: k === 5 });
session({ id: id(9), project: 'proj-a', server: 'removed', reads: 1, serverCalls: 0, tokens: 500, rework: false });
session({ id: id(10), project: 'proj-b', server: 'none', reads: 1, serverCalls: 0, tokens: 100, rework: false });

const files = findTranscriptFiles(config);

describe('availability', () => {
  test('added → on, never → off, added then removed → mixed', async () => {
    const ids = new Set([id(1), id(5), id(9)]);
    const arms = await collectAvailability(files, SERVER, ids);
    assert.equal(arms.get(id(1)), 'on');
    assert.equal(arms.get(id(5)), 'off');
    assert.equal(arms.get(id(9)), 'mixed');
  });

  test('prefixes cover hyphen and underscore spellings', () => {
    assert.deepEqual(serverPrefixes('a-b'), ['mcp__a-b__', 'mcp__a_b__']);
    assert.deepEqual(serverPrefixes('ab'), ['mcp__ab__']);
  });
});

describe('comparison', async () => {
  const sessions = await collectSessions(files, projects);
  const arms = await collectAvailability(files, SERVER, new Set(sessions.map((s) => s.sessionId)));
  const cmp = buildComparison(sessions, arms, { server: SERVER, project: 'proj-a' });

  test('arms, exclusions and medians', () => {
    assert.equal(cmp.arms.on.sessions, 4);
    assert.equal(cmp.arms.off.sessions, 4);
    assert.equal(cmp.excludedMixed, 1);
    assert.equal(cmp.arms.on.median.exploreCalls, 2);
    assert.equal(cmp.arms.off.median.exploreCalls, 6);
    assert.ok((cmp.arms.on.median.tokens ?? 0) < (cmp.arms.off.median.tokens ?? 0));
    assert.equal(cmp.arms.on.serverCalls, 6);
    assert.equal(cmp.arms.on.unusedSessions, 1);
    assert.equal(cmp.arms.off.serverCalls, 0);
    assert.equal(cmp.arms.off.editRounds, 1);
  });

  test('verdict: keep when tokens and search are lower and edit rounds are not higher', () => {
    assert.match(cmp.verdict, /^keep/);
  });

  test('verdict: not enough data below the minimum per arm; project filter applies', () => {
    const all = buildComparison(sessions, arms, { server: SERVER });
    assert.equal(all.arms.off.sessions, 5);
    const few = buildComparison(sessions.filter((s) => s.sessionId !== id(1)), arms, { server: SERVER, project: 'proj-a' });
    assert.match(few.verdict, /^not enough data: 3 session/);
  });

  test('verdict: drop when the server arm is worse', () => {
    const flipped = new Map([...arms].map(([k, v]) => [k, v === 'on' ? 'off' : v === 'off' ? 'on' : v] as const));
    assert.match(buildComparison(sessions, flipped, { server: SERVER, project: 'proj-a' }).verdict, /^drop: tokens not lower, search before edit not lower, more edit rounds/);
  });

  test('median', () => {
    assert.equal(median([]), null);
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([1, 2, 3, 4]), 3);
    assert.equal(median([0.123, 0.456], 2), 0.29);
  });
});

describe('CLI --compare-mcp', () => {
  const out = mkdtempSync(path.join(tmpdir(), 'af-compare-out-'));
  after(() => rmSync(out, { recursive: true, force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, '--config-dir', config, '--out', out, ...args], { encoding: 'utf8' });

  test('writes compare-<server>-<date>.md and .json', () => {
    const r = run('--compare-mcp', SERVER, '--project', 'proj-a');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Verdict:\*\* keep/);
    const json = readdirSync(out).find((f) => f.startsWith(`compare-${SERVER}-`) && f.endsWith('.json'))!;
    assert.equal(JSON.parse(readFileSync(path.join(out, json), 'utf8')).arms.on.sessions, 4);
  });

  test('invalid server name or --project alone — exit 2', () => {
    assert.equal(run('--compare-mcp', 'bad/name').status, 2);
    assert.equal(run('--project', 'proj-a').status, 2);
  });
});
