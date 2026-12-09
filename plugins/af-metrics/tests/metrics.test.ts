import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectSessions, toolLabel } from '../lib/metrics.ts';
import { buildReport, weekLabel, weekStart } from '../lib/report.ts';
import { findTranscriptFiles } from '../lib/transcripts.ts';

const CONFIG = path.join(import.meta.dirname, 'fixtures', 'claude-config-metrics');
const PROJECTS = path.join(CONFIG, 'projects');
const CLI = path.join(import.meta.dirname, '..', 'scripts', 'analyze-history.ts');
const S2 = '00000000-0000-4000-8000-0000000000b2';
const S3 = '00000000-0000-4000-8000-0000000000b3';
const S4 = '00000000-0000-4000-8000-0000000000b4';

describe('session metrics (a synthetic session with a fork)', async () => {
  const sessions = await collectSessions(findTranscriptFiles(CONFIG), PROJECTS);
  const s2 = sessions.find((s) => s.sessionId === S2)!;
  const s3 = sessions.find((s) => s.sessionId === S3)!;
  const s4 = sessions.find((s) => s.sessionId === S4)!;

  test('copies of records in a fork are not counted twice', () => {
    assert.equal(sessions.length, 3);
    assert.equal(s3.humanPrompts, 1);
    assert.equal(s3.responses, 0);
    assert.deepEqual(s3.toolCalls, {});
  });

  test('human prompts — by origin.kind, without it by promptSource; service records are not counted', () => {
    assert.equal(s2.humanPrompts, 3);
    assert.deepEqual(s2.otherPrompts, { peer: 1, unlabeled: 1 });
    assert.deepEqual(s2.promptBasis, { origin: 2, promptSource: 1 });
    assert.deepEqual(s2.excludedUserRecords, { 'compact-summary': 1, meta: 1 });
    assert.deepEqual(s2.fallbackPrompts, { 'unlabeled · 2.1.321 · text': 1 });
  });

  test('an old session without origin: an unlabeled record is a human prompt', () => {
    assert.equal(s4.humanPrompts, 1);
    assert.deepEqual(s4.promptBasis, { fallback: 1 });
    assert.deepEqual(s4.fallbackPrompts, { '2.1.260 · string': 1 });
    assert.equal(s2.turns, 3);
  });

  test('tokens — by unique message.id; synthetic goes to API errors', () => {
    assert.equal(s2.responses, 4);
    assert.equal(s2.subagentResponses, 1);
    assert.deepEqual(s2.tokensByModel['claude-opus-5-5'], { input: 40, output: 400, cacheRead: 4000, cacheCreation: 400, thinking: 20 });
    assert.equal(s2.tokensByModel['claude-haiku-5-5']?.output, 7);
    assert.equal(s2.tokensByModel['<synthetic>'], undefined);
    assert.deepEqual(s2.apiErrors, { rate_limit: 1 });
  });

  test('tools, skills, subagents, MCP by server; api-request-blob is ignored', () => {
    assert.deepEqual(s2.toolCalls, { Edit: 4, Write: 1, Bash: 1, Skill: 1, Agent: 1, mcp__jira: 1 });
    assert.deepEqual(s2.skills, { 'demo-skill': 1 });
    assert.deepEqual(s2.subagents, { Explore: 1 });
    assert.deepEqual(s2.toolErrors, { Bash: 1, Edit: 1 });
  });

  test('denials with a reason, hooks, compactions, active time, cost', () => {
    assert.deepEqual(s2.rejections, { 'config / classifier:auto-mode / git_destructive': 1 });
    assert.equal(s2.hookErrors, 1);
    assert.deepEqual(s2.compactions, { auto: 1 });
    assert.equal(s2.activeMs, 180_000);
    assert.equal(s2.costUSD, 0.35);
    assert.equal(s3.costUSD, null);
  });

  test('edit rounds: two consecutive edit turns, a denied edit is not counted', () => {
    assert.equal(s2.editTurns, 2);
    assert.equal(s2.editRounds, 1);
    assert.equal(s2.filesEdited, 2);
    assert.equal(s2.filesReedited, 1);
  });

  test('project label — the last part of cwd', () => {
    assert.equal(s2.project, 'project-b');
    assert.equal(s2.entrypoint, 'cli');
  });

  test('report: aggregates, weeks, anonymization', () => {
    const r = buildReport(sessions, { analyzer: 'test' });
    assert.equal(r.totals.sessions, 3);
    assert.equal(r.totals.humanPrompts, 5);
    assert.equal(r.totals.editRoundRate, 0.5);
    assert.equal(r.totals.sessionsWithoutCost, 2);
    assert.deepEqual(Object.keys(r.byWeek), ['2026-09-07', '2026-11-02']);
    assert.deepEqual(Object.keys(r.byProject), ['project-b']);
    const anon = buildReport(sessions, { analyzer: 'test', anonymize: true });
    assert.deepEqual(Object.keys(anon.byProject), ['project-1']);
    assert.ok(!JSON.stringify(anon).includes('project-b'));
  });

  test('the report has no paths or content', () => {
    const text = JSON.stringify(buildReport(sessions, { analyzer: 'test' }));
    for (const banned of ['/fixtures/', 'a.ts', '<fixture>']) assert.ok(!text.includes(banned), banned);
  });
});

test('weeks and toolLabel', () => {
  assert.equal(weekStart('2026-11-03T10:00:00.000Z'), '2026-11-02');
  assert.equal(weekStart('2026-11-08T23:59:59.000Z'), '2026-11-02');
  assert.equal(weekStart('2026-11-09T00:00:00.000Z'), '2026-11-09');
  assert.equal(weekLabel('2026-09-07'), '07.09–13.09.2026');
  assert.equal(weekLabel('2025-12-29'), '29.12.2025–04.01.2026');
  assert.equal(toolLabel('mcp__plugin_af-x_db__query'), 'mcp__plugin_af-x_db');
  assert.equal(toolLabel('Read'), 'Read');
});

describe('metrics CLI', () => {
  const out = mkdtempSync(path.join(tmpdir(), 'af-baseline-'));
  after(() => rmSync(out, { recursive: true, force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, '--config-dir', CONFIG, '--out', out, ...args], { encoding: 'utf8' });

  test('writes baseline-<date>.json and .md', () => {
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    const files = readdirSync(out).filter((f) => f.startsWith('baseline-')).sort();
    assert.equal(files.length, 2);
    const md = readFileSync(path.join(out, files.find((f) => f.endsWith('.md'))!), 'utf8');
    assert.match(md, /Edit rounds/);
    assert.match(md, /project-b/);
  });

  test('--since drops earlier sessions, --anonymize hides names', () => {
    const r = run('--since', '2026-11-05', '--anonymize');
    assert.equal(r.status, 0, r.stderr);
    const json = readdirSync(out).find((f) => f.endsWith('-anon.json'))!;
    const report = JSON.parse(readFileSync(path.join(out, json), 'utf8'));
    assert.equal(report.totals.sessions, 1);
    assert.deepEqual(Object.keys(report.byProject), ['project-1']);
  });

  test('invalid --since — exit 2', () => {
    assert.equal(run('--since', 'yesterday').status, 2);
  });
});

test('hookName: guard rule after the hook name; older reasons without one', async () => {
  const { hookName } = await import('../lib/metrics.ts');
  assert.equal(hookName('[af-controls/guard] secrets-bash: the command touches a key'), 'af-controls/guard secrets-bash');
  assert.equal(hookName('[af-controls/env-guard] Reading and editing environment files'), 'af-controls/env-guard');
  assert.equal(hookName('blocked by some hook'), null);
});

describe('hook denials', async () => {
  const config = path.join(import.meta.dirname, 'fixtures', 'claude-config-hooks');
  const [s] = await collectSessions(findTranscriptFiles(config), path.join(config, 'projects'));

  test('our hook is recognized by name in the reason, a third-party one only as hook', () => {
    assert.deepEqual(s?.rejections, {
      'hook / hook:PreToolUse / af-controls/env-guard': 1,
      'hook / hook:PreToolUse': 1,
    });
  });
});

describe('result volume, search before the first edit, knowledge base reads', async () => {
  const config = path.join(import.meta.dirname, 'fixtures', 'claude-config-explore');
  const sessions = await collectSessions(findTranscriptFiles(config), path.join(config, 'projects'));
  const s = sessions[0]!;

  test('result characters by tool', () => {
    assert.deepEqual(s.toolResultChars, { Read: 18 + 12 + 12 + 16, Grep: 12, Edit: 9 });
  });

  test('Read/Grep/Glob before the first successful edit', () => {
    assert.deepEqual(s.exploreBeforeEdit, { calls: 4, chars: 18 + 12 + 12 + 12 });
  });

  test('knowledge records without client or project names; a failed read is not counted', () => {
    assert.deepEqual(s.knowledgeReads, { 'client: process/deploy': 1 });
  });

  test('report: average per session with edits', () => {
    const r = buildReport(sessions, { analyzer: 'test' });
    assert.deepEqual(r.exploreBeforeEdit, { sessions: 1, avgCalls: 4, avgChars: 54 });
  });
});

