#!/usr/bin/env node
/** SessionStart: a claimed handoff (lib/auto.ts), otherwise the snapshot pointers (lib/snapshot.ts). */
import { restoreHandoff } from '../lib/auto.ts';
import { restore } from '../lib/snapshot.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-handoff/session-start', (input) => restoreHandoff(input) ?? restore(input));
