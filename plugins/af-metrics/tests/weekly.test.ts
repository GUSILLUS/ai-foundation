import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FindingLine } from '../lib/findings.ts';
import type { SessionStats } from '../lib/metrics.ts';
import type { HookEvent } from '../lib/shared/hook-runtime.ts';
import { formatWeekly, lastFinishedWeek, weekRange } from '../lib/weekly.ts';

test('lastFinishedWeek gives the Monday before the current week', () => {
  assert.equal(lastFinishedWeek(new Date('2026-12-10T12:00:00Z')), '2026-11-30'); // Thursday
  assert.equal(lastFinishedWeek(new Date('2026-12-07T00:00:00Z')), '2026-11-30'); // Monday
  assert.equal(lastFinishedWeek(new Date('2026-12-06T23:59:59Z')), '2026-11-23'); // Sunday
  assert.deepEqual(weekRange('2026-11-30'), { from: '2026-11-30T00:00:00.000Z', to: '2026-12-07T00:00:00.000Z' });
});

test('formatWeekly counts only the given week', () => {
  const session = (start: string, cost: number) => ({
    start, humanPrompts: 2, promptBasis: {}, otherPrompts: {}, excludedUserRecords: {}, fallbackPrompts: {}, responses: 1, subagentResponses: 0,
    tokensByModel: {}, costUSD: cost, activeMs: 3_600_000, toolCalls: {}, toolErrors: { Bash: 1 }, apiErrors: {}, hookErrors: 0,
    rejections: {}, compactions: {}, turns: 2, editTurns: 2, editRounds: 1, filesEdited: 1, filesReedited: 0,
  }) as unknown as SessionStats;
  const ev = (ts: string): HookEvent => ({ ts, project: 'a/b', plugin: 'af-controls', hook: 'guard', kind: 'deny', rule: 'secrets-bash' });
  const fl = (t: string, acted: FindingLine['acted']): FindingLine => ({ t, project: 'a/b', pass: 'code', rule: 'r', class: 'Correctness', severity: 'Nit', round: 1, acted });
  const md = formatWeekly({
    week: '2026-11-30',
    sessions: [session('2026-12-01T10:00:00Z', 1.5), session('2026-12-07T00:00:00Z', 9)],
    events: [ev('2026-12-06T23:00:00Z'), ev('2026-11-29T23:00:00Z')],
    findings: [fl('2026-12-02T00:00:00Z', 'yes'), fl('2026-12-03T00:00:00Z', 'false'), fl('2026-12-08T00:00:00Z', 'no')],
  });
  assert.match(md, /^# Weekly report — 30\.11–06\.12\.2026/);
  assert.match(md, /Sessions: 1, human prompts: 2, active hours: 1/);
  assert.match(md, /\$1\.50/);
  assert.match(md, /edit rounds: 1 \(50%\)/);
  assert.match(md, /\| a\/b \| deny \| secrets-bash \| 1 \|/);
  assert.match(md, /\| code \| 2 \| 1 \| 0 \| 1 \| 0 \| 50% \| 50% \|/);
});

test('empty week → "None." sections', () => {
  const md = formatWeekly({ week: '2026-11-30', sessions: [], events: [], findings: [] });
  assert.match(md, /Sessions: 0/);
  assert.equal(md.match(/None\./g)?.length, 2);
});

test('script: rejects a non-Monday, writes the file for a Monday', (t) => {
  const data = mkdtempSync(path.join(tmpdir(), 'af-weekly-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const env = { ...process.env, AF_DATA_DIR: data, CLAUDE_CONFIG_DIR: path.join(data, 'no-claude') };
  const script = path.join(import.meta.dirname, '..', 'scripts', 'weekly-report.ts');
  assert.equal(spawnSync(process.execPath, [script, '--week', '2026-12-02'], { env, encoding: 'utf8' }).status, 2);
  const r = spawnSync(process.execPath, [script, '--week', '2026-11-30'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(path.join(data, 'metrics', 'weekly-2026-11-30.md'), 'utf8'), /Sessions: 0/);
});
