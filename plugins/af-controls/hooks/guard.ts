#!/usr/bin/env node
/** guard hook entry point (PreToolUse). Logic — lib/guard/. */
import { makeGuard } from '../lib/guard/index.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-controls/guard', makeGuard());
