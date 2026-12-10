#!/usr/bin/env node
/** Stop: handoff gate — see lib/auto.ts. */
import { stop } from '../lib/auto.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-handoff/stop', (input) => stop(input));
