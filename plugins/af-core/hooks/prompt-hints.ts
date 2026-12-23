#!/usr/bin/env node
/** UserPromptSubmit: hint at knowledge records by prompt words (ADR 0004, item 2); a lead's session title follows its work, and a lead without a theme is asked for one. Logic — lib/hints.ts, lib/lead-title.ts. */
import path from 'node:path';
import { promptHints } from '../lib/hints.ts';
import { commandPath, promptLeadTitle, themeReminder } from '../lib/lead-title.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

const titleScript = commandPath(path.join(import.meta.dirname, '..'), 'lead-title.ts');

await runHook('af-core/prompt-hints', (input) => {
  const hints = promptHints(input);
  const sessionTitle = promptLeadTitle(input);
  const reminder = themeReminder(input, titleScript);
  if (!sessionTitle && !reminder) return hints;
  const text = [hints.kind === 'context' ? hints.text : '', reminder].filter(Boolean).join('\n\n');
  return { kind: 'context', text, ...(hints.kind === 'context' && hints.notice ? { notice: hints.notice } : {}), ...(sessionTitle ? { sessionTitle } : {}) };
});
