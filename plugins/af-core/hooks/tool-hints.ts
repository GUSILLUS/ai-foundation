#!/usr/bin/env node
/** PostToolUse: hint when the agent works with a file under a knowledge record's `paths` (ADR 0004, item 2). */
import { toolHints } from '../lib/hints.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-core/tool-hints', (input) => toolHints(input));
