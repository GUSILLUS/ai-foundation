/**
 * Claude Code `Notification` and `Stop` → a desktop notification (shared notify.ts; ADR 0008 T-item 7).
 *
 * Only `notification_type` from the payload is used, mapped to our own fixed text; the payload's `message` and
 * `title` are never shown (they may quote a tool call). `auth_success` is not an attention event and is skipped.
 */
import type { HookInput, HookOutcome } from './shared/hook-runtime.ts';
import { notify, type Notice, type NotifyResult } from './shared/notify.ts';

export const ATTENTION: Record<string, { event: string; body: string }> = {
  permission_prompt: { event: 'needs permission', body: 'Claude needs your permission to continue.' },
  idle_prompt: { event: 'waiting for input', body: 'Claude is waiting for your input.' },
  elicitation_dialog: { event: 'needs an answer', body: 'Claude asks you a question.' },
};
export const ATTENTION_OTHER = { event: 'needs attention', body: 'Claude needs your attention.' };
export const STOP_NOTICE = { event: 'turn finished', body: 'Claude finished its turn.' };
const SKIPPED_TYPES = new Set(['auth_success']);

/** The notice for a hook input, or undefined when the event does not notify. */
export function noticeFor(input: HookInput): Notice | undefined {
  const session = typeof input.session_id === 'string' ? input.session_id : undefined;
  const cwd = typeof input.cwd === 'string' ? input.cwd : undefined;
  if (input.hook_event_name === 'Notification') {
    const type = typeof input.notification_type === 'string' ? input.notification_type : '';
    if (SKIPPED_TYPES.has(type)) return undefined;
    return { group: 'attention', ...(ATTENTION[type] ?? ATTENTION_OTHER), session, cwd };
  }
  if (input.hook_event_name === 'Stop') return { group: 'stop', ...STOP_NOTICE, session, cwd };
  return undefined;
}

export function notifyHook(input: HookInput, send: (n: Notice) => NotifyResult = (n) => notify(n)): HookOutcome {
  const n = noticeFor(input);
  if (!n) return { kind: 'pass' };
  return send(n) === 'failed' ? { kind: 'degrade', reason: 'desktop notification could not start', rule: 'notify-failed' } : { kind: 'pass' };
}
