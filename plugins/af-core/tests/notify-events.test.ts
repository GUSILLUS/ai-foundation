import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ATTENTION_OTHER, noticeFor, notifyHook } from '../lib/notify-events.ts';
import type { HookInput } from '../lib/shared/hook-runtime.ts';
import type { Notice, NotifyResult } from '../lib/shared/notify.ts';

// Synthetic data only; the notifier is stubbed.
const base = { session_id: 's1', cwd: '/work/my-repo' };

test('Notification → attention group, fixed text by notification_type; the payload message is never used', () => {
  const n = noticeFor({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash: cat secret.txt' } as HookInput);
  assert.equal(n?.group, 'attention');
  assert.equal(n?.event, 'needs permission');
  assert.doesNotMatch(JSON.stringify(n), /secret|Bash/);
  assert.equal(noticeFor({ ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt' } as HookInput)?.event, 'waiting for input');
  assert.equal(noticeFor({ ...base, hook_event_name: 'Notification', notification_type: 'something_new' } as HookInput)?.body, ATTENTION_OTHER.body);
  assert.equal(noticeFor({ ...base, hook_event_name: 'Notification', notification_type: 'auth_success' } as HookInput), undefined);
});

test('Stop → stop group; other events → nothing', () => {
  assert.deepEqual(noticeFor({ ...base, hook_event_name: 'Stop' }), { group: 'stop', event: 'turn finished', body: 'Claude finished its turn.', session: 's1', cwd: '/work/my-repo' });
  assert.equal(noticeFor({ ...base, hook_event_name: 'PreToolUse' }), undefined);
});

test('the hook passes on any notifier result except failed, which degrades', () => {
  const sent: Notice[] = [];
  const send = (r: NotifyResult) => (n: Notice) => (sent.push(n), r);
  for (const r of ['sent', 'disabled', 'duplicate', 'unavailable'] as const) {
    assert.deepEqual(notifyHook({ ...base, hook_event_name: 'Stop' }, send(r)), { kind: 'pass' });
  }
  const failed = notifyHook({ ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt' } as HookInput, send('failed'));
  assert.equal(failed.kind, 'degrade');
  assert.equal(failed.kind === 'degrade' && failed.rule, 'notify-failed');
  assert.equal(sent.length, 5);
  assert.deepEqual(notifyHook({ ...base, hook_event_name: 'SessionStart' }, send('sent')), { kind: 'pass' });
  assert.equal(sent.length, 5);
});
