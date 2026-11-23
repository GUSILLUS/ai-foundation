#!/usr/bin/env node
/** Stop: one line for the user when new knowledge candidates appear in _inbox. Logic — lib/inbox.ts. */
import { inboxReminder } from '../lib/inbox.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-core/inbox-reminder', (input) => inboxReminder(input));
