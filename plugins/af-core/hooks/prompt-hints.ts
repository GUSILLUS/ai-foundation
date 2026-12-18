#!/usr/bin/env node
/** UserPromptSubmit: hint at knowledge records by prompt words (ADR 0004, item 2); a lead's session title follows its work. Logic — lib/hints.ts, lib/lead-title.ts. */
import { promptHints } from '../lib/hints.ts';
import { promptLeadTitle } from '../lib/lead-title.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-core/prompt-hints', (input) => {
  const hints = promptHints(input);
  const sessionTitle = promptLeadTitle(input);
  if (!sessionTitle) return hints;
  return { kind: 'context', text: hints.kind === 'context' ? hints.text : '', ...(hints.kind === 'context' && hints.notice ? { notice: hints.notice } : {}), sessionTitle };
});
