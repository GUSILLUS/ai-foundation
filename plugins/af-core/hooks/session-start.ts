#!/usr/bin/env node
/** SessionStart hook entry point: global rules + project card (ADR 0004). Logic — lib/session-context.ts. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { resetState } from '../lib/hints.ts';
import { buildSessionContext } from '../lib/session-context.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

const rulesFile = path.join(import.meta.dirname, '..', 'context', 'global-rules.md');

await runHook('af-core/session-start', (input) => {
  // After /clear or compaction the agent no longer remembers hinted records — hints are useful again.
  if (typeof input.session_id === 'string' && (input.source === 'clear' || input.source === 'compact')) resetState(input.session_id);
  return buildSessionContext(input, { rules: readFileSync(rulesFile, 'utf8') });
});
