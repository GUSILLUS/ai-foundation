import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { processHook, type HookHandler } from '../../shared/hook-runtime.ts';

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

