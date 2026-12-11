import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { classifyFailure, digestLine, makeDigestHandler, makeFrictionHandler, readEvents, reviewPart } from '../lib/friction.ts';
import type { FindingLine } from '../lib/findings.ts';
import type { HookEvent } from '../lib/shared/hook-runtime.ts';

const HOOKS = path.join(import.meta.dirname, '..', 'hooks');
const tempEnv = (): NodeJS.ProcessEnv => {
  const dir = mkdtempSync(path.join(tmpdir(), 'af-friction-'));
  return { AF_DATA_DIR: path.join(dir, 'data'), CLAUDE_PLUGIN_DATA: path.join(dir, 'plugin'), CLAUDE_CONFIG_DIR: path.join(dir, 'no-claude') };
};
const eventsOf = (env: NodeJS.ProcessEnv) => {
  const file = path.join(env.AF_DATA_DIR!, 'metrics', 'events.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};

describe('classifyFailure', () => {
  const cases: Array<[string, Record<string, unknown>, string | null]> = [
    ['interrupt flag', { is_interrupt: true, error: 'x' }, 'interrupt'],
    ['user rejected', { error: "The user doesn't want to proceed with this tool use." }, 'user'],
    ['user denied', { error: 'Permission for this tool use was denied by the user' }, 'user'],
    ['other hook blocked', { error: 'Blocked by hook: not allowed' }, 'hook-deny'],
    ['our own hook', { error: 'Blocked by hook: [af-controls/guard] secrets-file: no' }, null],
    ['plain error', { error: 'Exit code 1' }, 'error'],
    ['no error field', {}, 'error'],
  ];
  for (const [name, input, expected] of cases) {
    test(name, () => assert.equal(classifyFailure(input), expected));
  }
});

describe('friction handler', () => {
  test('logs class and tool, never the error text', () => {
    const env = tempEnv();
    const h = makeFrictionHandler(env, () => new Date('2026-12-10T09:00:00Z'));
    assert.deepEqual(h({ hook_event_name: 'PostToolUseFailure', session_id: 'abc-123-def-456', tool_name: 'Bash', error: 'Exit code 1 secret-ish text' }), { kind: 'pass' });
    assert.deepEqual(h({ hook_event_name: 'PermissionDenied', tool_name: 'Write' }), { kind: 'pass' });
    const ev = eventsOf(env);
    assert.equal(ev.length, 2);
    assert.deepEqual(ev[0], { ts: '2026-12-10T09:00:00.000Z', session: 'abc123de', plugin: 'af-metrics', hook: 'friction', kind: 'friction', rule: 'error', tool: 'Bash' });
    assert.equal(ev[1].rule, 'permission');
    assert.ok(!JSON.stringify(ev).includes('secret-ish'));
  });

  test('our own denials are not logged twice', () => {
    const env = tempEnv();
    makeFrictionHandler(env)({ hook_event_name: 'PostToolUseFailure', error: '[af-controls/guard] hc-send: no' });
    assert.equal(eventsOf(env).length, 0);
  });

  test('other events degrade', () => {
    assert.equal(makeFrictionHandler(tempEnv())({ hook_event_name: 'Stop' }).kind, 'degrade');
  });
});

describe('digest', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const ev = (kind: HookEvent['kind'], rule: string, hoursAgo = 1): HookEvent => ({
    ts: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString(),
    plugin: 'af-controls',
    hook: 'guard',
    kind,
    rule,
  });

  test('line in the planned format, sorted by count', () => {
    const line = digestLine(
      [ev('deny', 'worktree-scope'), ev('deny', 'secrets-bash'), ev('deny', 'secrets-bash'), ev('degraded', 'invalid-input'),
        ev('friction', 'error'), ev('friction', 'user'), ev('friction', 'error'), ev('deny', 'secrets-file', 30)],
      now,
    );
    assert.equal(line, 'last 24 h: 3 denials (secrets-bash 2, worktree-scope 1); 1 degraded; 3 tool failures (error 2, user 1)');
  });

  test('nothing in the last 24 h → null', () => {
    assert.equal(digestLine([ev('deny', 'x', 25)], now), null);
    assert.equal(digestLine([], now), null);
  });

  test('once per day; skips bad lines; reads the rotated file too', () => {
    const env = tempEnv();
    const dir = path.join(env.AF_DATA_DIR!, 'metrics');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'events.1.jsonl'), JSON.stringify(ev('deny', 'hc-send')) + '\n');
    writeFileSync(path.join(dir, 'events.jsonl'), 'not json\n' + JSON.stringify(ev('friction', 'permission')) + '\n');
    assert.equal(readEvents(env).length, 2);
    const noWeekly = { startWeekly: () => false };
    const h = makeDigestHandler(env, () => now, noWeekly);
    assert.deepEqual(h({ hook_event_name: 'SessionStart' }), { kind: 'context', text: '', notice: 'last 24 h: 1 denial (hc-send 1); 1 tool failure (permission 1)' });
    assert.deepEqual(h({ hook_event_name: 'SessionStart' }), { kind: 'pass' });
    const tomorrow = makeDigestHandler(env, () => new Date(now.getTime() + 86_400_000), noWeekly);
    assert.deepEqual(tomorrow({ hook_event_name: 'SessionStart' }), { kind: 'pass' }, 'old events are outside the window');
  });
});

describe('review findings in the digest', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const f = (acted: FindingLine['acted'], hoursAgo = 1): FindingLine => ({
    t: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString(),
    project: 'unregistered', pass: 'code', rule: 'r', class: 'Correctness', severity: 'Nit', round: 1, acted,
  });

  test('last 24 h by outcome, acceptance over 7 days', () => {
    const lines = [f('yes'), f('unknown'), f('false', 2), f('yes', 48), f('no', 72), f('yes', 24 * 8)];
    // 7 days: yes 2, no 1, false 1 → acceptance 50%, false 25%; the 8-day-old one is out
    assert.equal(reviewPart(lines, now), '3 review findings (acted 1, false 1, open 1); 7 days: acceptance 50%, false 25%');
  });

  test('nothing decided in 7 days → no rate; nothing in 24 h → null', () => {
    assert.equal(reviewPart([f('unknown')], now), '1 review finding (open 1)');
    assert.equal(reviewPart([f('yes', 30)], now), null);
  });

  test('joins the event digest', () => {
    const ev: HookEvent = { ts: '2026-12-10T11:00:00.000Z', plugin: 'af-controls', hook: 'guard', kind: 'deny', rule: 'review-gate' };
    assert.equal(digestLine([ev], now, [f('yes')]), 'last 24 h: 1 denial (review-gate 1); 1 review finding (acted 1); 7 days: acceptance 100%, false 0%');
    assert.equal(digestLine([], now, [f('no')]), 'last 24 h: 1 review finding (not acted 1); 7 days: acceptance 0%, false 0%');
  });
});

describe('weekly report trigger', () => {
  const now = new Date('2026-12-10T12:00:00Z'); // Thursday; last finished week starts Monday 2026-11-30

  test('missing report → started once a day, file named in the notice', () => {
    const env = tempEnv();
    const started: string[] = [];
    const opts = { startWeekly: (week: string) => (started.push(week), true) };
    const r = makeDigestHandler(env, () => now, opts)({ hook_event_name: 'SessionStart' });
    const file = path.join(env.AF_DATA_DIR!, 'metrics', 'weekly-2026-11-30.md');
    assert.deepEqual(r, { kind: 'context', text: '', notice: `weekly report for 30.11–06.12.2026 is being written → ${file}` });
    assert.deepEqual(started, ['2026-11-30']);
    makeDigestHandler(env, () => now, opts)({ hook_event_name: 'SessionStart' });
    assert.equal(started.length, 1, 'once a day');
  });

  test('report already there → not started; could not start → no note', () => {
    const env = tempEnv();
    mkdirSync(path.join(env.AF_DATA_DIR!, 'metrics'), { recursive: true });
    writeFileSync(path.join(env.AF_DATA_DIR!, 'metrics', 'weekly-2026-11-30.md'), '# done\n');
    let calls = 0;
    const r = makeDigestHandler(env, () => now, { startWeekly: () => (calls++, true) })({ hook_event_name: 'SessionStart' });
    assert.deepEqual(r, { kind: 'pass' });
    assert.equal(calls, 0);
    assert.deepEqual(makeDigestHandler(tempEnv(), () => now, { startWeekly: () => false })({ hook_event_name: 'SessionStart' }), { kind: 'pass' });
  });
});

describe('entry points', () => {
  const run = (hook: string, stdin: string, env: NodeJS.ProcessEnv) =>
    spawnSync(process.execPath, [path.join(HOOKS, hook)], { input: stdin, encoding: 'utf8', timeout: 10_000, env: { ...process.env, ...env } });

  test('friction: exit 0, no output, one event', () => {
    const env = tempEnv();
    const r = run('friction.ts', JSON.stringify({ hook_event_name: 'PermissionDenied', tool_name: 'Bash', cwd: '/fixtures/repo' }), env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '');
    assert.equal(eventsOf(env)[0]?.project, 'unregistered');
  });

  test('garbage stdin degrades with exit 0', () => {
    for (const hook of ['friction.ts', 'digest.ts']) {
      const r = run(hook, 'not json{', tempEnv());
      assert.equal(r.status, 0);
      assert.match(JSON.parse(r.stdout).systemMessage, /check skipped/);
    }
  });

  test('digest: empty log → only the weekly report, written in the background', async () => {
    const env = tempEnv();
    const config = mkdtempSync(path.join(tmpdir(), 'af-weekly-config-'));
    const r = run('digest.ts', JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }), { ...env, CLAUDE_CONFIG_DIR: config });
    assert.equal(r.status, 0, r.stderr);
    const m = /weekly report for .* is being written → (.*weekly-\d{4}-\d{2}-\d{2}\.md)/.exec(JSON.parse(r.stdout).systemMessage);
    assert.ok(m, r.stdout);
    const file = m[1]!;
    for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise((res) => setTimeout(res, 100));
    assert.match(readFileSync(file, 'utf8'), /^# Weekly report — .*\n[\s\S]*Sessions: 0/);
  });
});

describe('weekly summary', async () => {
  const { summarizeEvents, weekOf, formatEventSummary } = await import('../lib/friction.ts');
  test('weekOf gives the Monday', () => {
    assert.equal(weekOf('2026-12-10T12:00:00Z'), '2026-12-07');
    assert.equal(weekOf('2026-12-07T00:00:00Z'), '2026-12-07');
    assert.equal(weekOf('2026-12-13T23:59:59Z'), '2026-12-07');
    assert.equal(weekOf('nope'), null);
  });
  test('counts per week, project, kind, rule; since filters', () => {
    const e = (ts: string, rule: string, project = 'a/b'): HookEvent => ({ ts, project, plugin: 'af-controls', hook: 'guard', kind: 'deny', rule });
    const rows = summarizeEvents([e('2026-12-10T01:00:00Z', 'x'), e('2026-12-11T01:00:00Z', 'x'), e('2026-12-01T01:00:00Z', 'y')]);
    assert.deepEqual(rows, [
      { week: '2026-12-07', project: 'a/b', kind: 'deny', rule: 'x', count: 2 },
      { week: '2026-11-30', project: 'a/b', kind: 'deny', rule: 'y', count: 1 },
    ]);
    assert.equal(summarizeEvents([e('2026-12-01T01:00:00Z', 'y')], '2026-12-05T00:00:00.000Z').length, 0);
    assert.match(formatEventSummary(rows), /\| 2026-12-07 \| a\/b \| deny \| x \| 2 \|/);
  });
});
