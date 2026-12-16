#!/usr/bin/env node
/** Notification, Stop: desktop notification with sound when enabled in config — see lib/notify-events.ts. */
import { notifyHook } from '../lib/notify-events.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-core/notify', (input) => notifyHook(input));
