import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eventsPath, hc, herdrTerminal, logEvent, once, processHook, projectLabel, runTool, sweepState, type HookHandler } from '../../shared/hook-runtime.ts';

const pre = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/fixtures/a.txt' } });
const parse = (s: string) => JSON.parse(s) as Record<string, any>;

test('pass — no output and exit 0', async () => {
  const r = await processHook('t', pre, () => ({ kind: 'pass' }));
  assert.deepEqual(r, { code: 0, stdout: '' });
});

test('deny for PreToolUse — JSON decision with a reason, exit 0', async () => {
  const r = await processHook('t', pre, () => ({ kind: 'deny', reason: 'no' }));
  assert.equal(r.code, 0);
  assert.deepEqual(parse(r.stdout).hookSpecificOutput, {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: '[t] no',
  });
});

test('deny for another event degrades instead of blocking', async () => {
  const r = await processHook('t', JSON.stringify({ hook_event_name: 'PostToolUse' }), () => ({ kind: 'deny', reason: 'x' }));
  assert.equal(r.code, 0);
  assert.match(parse(r.stdout).systemMessage, /check skipped/);
});

for (const [label, raw] of [
  ['broken JSON', '{"hook_event_name": '],
  ['empty input', ''],
  ['array instead of object', '[]'],
  ['string instead of object', '"text"'],
] as const) {
  test(`degradation: ${label} → exit 0 and a message`, async () => {
    const handler: HookHandler = () => assert.fail('the handler must not be called');
    const r = await processHook('t', raw, handler);
    assert.equal(r.code, 0);
    assert.match(parse(r.stdout).systemMessage, /^\[t\] check skipped/);
  });
}

test('exception in the handler → degradation without the exception text', async () => {
  const r = await processHook('t', pre, () => {
    throw new Error('secret-value-in-message');
  });
  assert.equal(r.code, 0);
  assert.match(parse(r.stdout).systemMessage, /internal error \(Error\)/);
  assert.ok(!r.stdout.includes('secret-value-in-message'));
});

describe('context', () => {
  const start = JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' });

  test('SessionStart — additionalContext and a line for the user', async () => {
    const r = await processHook('t', start, () => ({ kind: 'context', text: 'rules', notice: 'no card' }));
    assert.deepEqual(parse(r.stdout), {
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'rules' },
      systemMessage: '[t] no card',
    });
  });

  test('sessionTitle goes into hookSpecificOutput for SessionStart and UserPromptSubmit, is dropped elsewhere', async () => {
    const r = await processHook('t', start, () => ({ kind: 'context', text: 'rules', sessionTitle: 'lead t1' }));
    assert.deepEqual(parse(r.stdout).hookSpecificOutput, { hookEventName: 'SessionStart', additionalContext: 'rules', sessionTitle: 'lead t1' });
    const only = await processHook('t', start, () => ({ kind: 'context', text: '', sessionTitle: 'lead t1' }));
    assert.deepEqual(parse(only.stdout).hookSpecificOutput, { hookEventName: 'SessionStart', sessionTitle: 'lead t1' });
    const stopped = await processHook('t', JSON.stringify({ hook_event_name: 'Stop' }), () => ({ kind: 'context', text: '', notice: 'n', sessionTitle: 'x' }));
    assert.equal(parse(stopped.stdout).hookSpecificOutput, undefined);
    assert.match(parse(stopped.stdout).systemMessage, /n/);
  });
  test('empty context — no output', async () => {
    const r = await processHook('t', start, () => ({ kind: 'context', text: '' }));
    assert.equal(r.stdout, '');
  });

  test('a line for the user only — for any event', async () => {
    const stop = JSON.stringify({ hook_event_name: 'Stop' });
    const r = await processHook('t', stop, () => ({ kind: 'context', text: '', notice: 'candidates exist' }));
    assert.deepEqual(parse(r.stdout), { systemMessage: '[t] candidates exist' });
  });

  test('context for PreToolUse degrades', async () => {
    const r = await processHook('t', pre, () => ({ kind: 'context', text: 'x' }));
    assert.match(parse(r.stdout).systemMessage, /context is supported only/);
  });
});

describe('block (Stop, SubagentStop)', () => {
  for (const event of ['Stop', 'SubagentStop']) {
    test(`${event} — decision block with the hook name in the reason, no event`, async () => {
      const r = await processHook('t', JSON.stringify({ hook_event_name: event }), () => ({ kind: 'block', reason: 'write the handoff' }));
      assert.deepEqual(parse(r.stdout), { decision: 'block', reason: '[t] write the handoff' });
      assert.equal(r.event, undefined);
    });
  }

  test('block for another event degrades', async () => {
    const r = await processHook('t', pre, () => ({ kind: 'block', reason: 'x' }));
    assert.match(parse(r.stdout).systemMessage, /block is supported only/);
    assert.equal(r.event?.rule, 'unsupported-event');
  });
});

describe('events from processHook', () => {
  const withIds = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: '3f9a1c2e-77aa-4bb1', tool_name: 'Read', tool_input: { file_path: '/fixtures/a' } });

  test('deny → a deny event with plugin, hook, rule, short session and tool', async () => {
    const r = await processHook('af-controls/guard', withIds, () => ({ kind: 'deny', reason: 'no', rule: 'secrets-file' }));
    assert.deepEqual(r.event, { plugin: 'af-controls', hook: 'guard', kind: 'deny', rule: 'secrets-file', session: '3f9a1c2e', tool: 'Read' });
  });

  test('deny without a rule → rule "deny"', async () => {
    const r = await processHook('t', pre, () => ({ kind: 'deny', reason: 'no' }));
    assert.equal(r.event?.rule, 'deny');
  });

  test('degrade → a degraded event; invalid input and internal errors are classified', async () => {
    assert.equal((await processHook('t', pre, () => ({ kind: 'degrade', reason: 'x' }))).event?.rule, 'check-skipped');
    assert.equal((await processHook('t', pre, () => ({ kind: 'degrade', reason: 'x', rule: 'no-registry' }))).event?.rule, 'no-registry');
    assert.equal((await processHook('t', '{', () => ({ kind: 'pass' }))).event?.rule, 'invalid-input');
    const thrown = await processHook('t', pre, () => {
      throw new Error('boom');
    });
    assert.equal(thrown.event?.kind, 'degraded');
    assert.equal(thrown.event?.rule, 'internal-error');
  });

  test('pass and context → no event', async () => {
    assert.equal((await processHook('t', pre, () => ({ kind: 'pass' }))).event, undefined);
    const start = JSON.stringify({ hook_event_name: 'SessionStart' });
    assert.equal((await processHook('t', start, () => ({ kind: 'context', text: 'x' }))).event, undefined);
  });
});

describe('event log file', () => {
  const setup = () => {
    const data = mkdtempSync(path.join(tmpdir(), 'af-events-'));
    return { data, env: { AF_DATA_DIR: data } as NodeJS.ProcessEnv };
  };
  const lines = (env: NodeJS.ProcessEnv) => readFileSync(eventsPath(env), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

  test('appends one JSON line with a timestamp; unregistered folder → "unregistered"', () => {
    const { data, env } = setup();
    logEvent({ plugin: 'p', hook: 'h', kind: 'deny', rule: 'r' }, data, env, new Date('2026-12-10T09:00:00Z'));
    assert.deepEqual(lines(env), [{ ts: '2026-12-10T09:00:00.000Z', project: 'unregistered', plugin: 'p', hook: 'h', kind: 'deny', rule: 'r' }]);
  });

  test('registered folder → the registry label, never the path', () => {
    const { data, env } = setup();
    const repo = path.join(data, 'work', 'portal');
    mkdirSync(repo, { recursive: true });
    writeFileSync(path.join(data, 'projects.json'), JSON.stringify({ version: 1, projects: [{ client: 'acme', project: 'portal', remotes: [], paths: [repo] }] }));
    assert.equal(projectLabel(repo, env), 'acme/portal');
    logEvent({ plugin: 'p', hook: 'h', kind: 'degraded', rule: 'r' }, repo, env);
    const raw = readFileSync(eventsPath(env), 'utf8');
    assert.equal(lines(env)[0].project, 'acme/portal');
    assert.ok(!raw.includes(repo));
  });

  test('rotates at events.maxBytes into events.1.jsonl', () => {
    const { data, env } = setup();
    mkdirSync(path.join(data, 'config'), { recursive: true });
    writeFileSync(path.join(data, 'config', 'harness.json'), JSON.stringify({ events: { maxBytes: 50 } }));
    for (let i = 0; i < 3; i++) logEvent({ plugin: 'p', hook: 'h', kind: 'deny', rule: `r${i}` }, undefined, env);
    assert.ok(existsSync(path.join(data, 'metrics', 'events.1.jsonl')));
    assert.equal(lines(env).at(-1).rule, 'r2');
  });

  test('never throws when the data folder cannot be written', () => {
    const { data } = setup();
    const file = path.join(data, 'not-a-dir');
    writeFileSync(file, '');
    assert.doesNotThrow(() => logEvent({ plugin: 'p', hook: 'h', kind: 'deny', rule: 'r' }, undefined, { AF_DATA_DIR: file }));
  });
});

describe('once and sweepState', () => {
  const env = () => ({ CLAUDE_PLUGIN_DATA: mkdtempSync(path.join(tmpdir(), 'af-once-')) }) as NodeJS.ProcessEnv;

  test('true the first time, false afterwards; separate per session and key', () => {
    const e = env();
    assert.equal(once('s1', 'warn', e), true);
    assert.equal(once('s1', 'warn', e), false);
    assert.equal(once('s1', 'strong', e), true);
    assert.equal(once('s2', 'warn', e), true);
  });

  test('unsafe characters in session and key stay inside the state folder', () => {
    const e = env();
    assert.equal(once('../../etc', '../x', e), true);
    assert.ok(existsSync(path.join(e.CLAUDE_PLUGIN_DATA!, 'state')));
  });

  test('sweepState removes session folders older than the limit', () => {
    const e = env();
    once('old', 'k', e);
    once('new', 'k', e);
    const oldDir = path.join(e.CLAUDE_PLUGIN_DATA!, 'state', 'old');
    const past = new Date(Date.now() - 40 * 86_400_000);
    utimesSync(oldDir, past, past);
    sweepState(e, 30);
    assert.ok(!existsSync(oldDir));
    assert.ok(existsSync(path.join(e.CLAUDE_PLUGIN_DATA!, 'state', 'new')));
  });
});

describe('herdr helpers', () => {
  test('herdrTerminal reads HC_TERMINAL_ID', () => {
    assert.equal(herdrTerminal({ HC_TERMINAL_ID: 't42' }), 't42');
    assert.equal(herdrTerminal({}), undefined);
    assert.equal(herdrTerminal({ HC_TERMINAL_ID: '' }), undefined);
  });

  test('runTool and hc return undefined / not ok when the program is missing', () => {
    assert.deepEqual(runTool('af-no-such-program-xyz', []), { ok: false });
    assert.equal(hc(['ls'], { env: { PATH: '' } }), undefined);
  });

  test('hc runs without the session identity and parses JSON (stub hc on PATH)', { skip: process.platform === 'win32' }, () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'af-hc-'));
    const stub = path.join(bin, 'hc');
    writeFileSync(stub, '#!/bin/sh\nprintf \'{"args":"%s","term":"%s","scope":"%s"}\' "$*" "$HC_TERMINAL_ID" "$HC_SCOPE"\n');
    chmodSync(stub, 0o755);
    const out = hc(['ls', '--json'], { env: { PATH: bin + path.delimiter + (process.env.PATH ?? ''), HC_TERMINAL_ID: 't1', HC_SCOPE: 'x' } });
    assert.deepEqual(out, { args: 'ls --json', term: '', scope: '' });
  });
});
