#!/usr/bin/env node
/** UserPromptSubmit: hint at knowledge records by prompt words (ADR 0004, item 2). Logic — lib/hints.ts. */
import { promptHints } from '../lib/hints.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-core/prompt-hints', (input) => promptHints(input));
