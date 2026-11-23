#!/usr/bin/env node
/** env-guard hook entry point (PreToolUse). Logic and testable functions — lib/env-guard.ts. */
import { decide } from '../lib/env-guard.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-controls/env-guard', decide);
