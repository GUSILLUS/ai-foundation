import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { classifyFailure, digestLine, makeDigestHandler, makeFrictionHandler, readEvents } from '../lib/friction.ts';
import type { HookEvent } from '../lib/shared/hook-runtime.ts';

const HOOKS = path.join(import.meta.dirname, '..', 'hooks');
const tempEnv = (): NodeJS.ProcessEnv => {
  const dir = mkdtempSync(path.join(tmpdir(), 'af-friction-'));
  return { AF_DATA_DIR: path.join(dir, 'data'), CLAUDE_PLUGIN_DATA: path.join(dir, 'plugin') };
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
    const h = makeDigestHandler(env, () => now);
    assert.deepEqual(h({ hook_event_name: 'SessionStart' }), { kind: 'context', text: '', notice: 'last 24 h: 1 denial (hc-send 1); 1 tool failure (permission 1)' });
    assert.deepEqual(h({ hook_event_name: 'SessionStart' }), { kind: 'pass' });
    const tomorrow = makeDigestHandler(env, () => new Date(now.getTime() + 86_400_000));
    assert.deepEqual(tomorrow({ hook_event_name: 'SessionStart' }), { kind: 'pass' }, 'old events are outside the window');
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

  test('digest: empty log prints nothing', () => {
    const r = run('digest.ts', JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }), tempEnv());
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '');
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
