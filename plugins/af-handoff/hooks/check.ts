#!/usr/bin/env node
/** UserPromptSubmit, PostToolUse: context size check — see lib/auto.ts. */
import { check } from '../lib/auto.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-handoff/check', (input) => check(input));
