import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { emptyResult, type Check } from '../lib/types.ts';

/** Claude Code limit for a SessionStart hook's additionalContext (ADR 0001). */
export const SESSION_START_LIMIT = 10_000;

/**
 * What af-core injects at session start and how much each part may take (ADR 0004, items 1, 8).
 * The project card is filled in ~/ai-foundation-data, so here we measure the template — its empty skeleton.
 */
export const SESSION_START_PARTS = [
  { file: 'plugins/af-core/context/global-rules.md', limit: 2_000, what: 'global rules' },
  { file: 'plugins/af-core/context/lead-rules.md', limit: 2_000, what: 'lead rules (herdr lead only)' },
  { file: 'plugins/af-core/templates/context.md', limit: 6_000, what: 'project card template' },
] as const;

/**
 * Persistent context is a budget (decision 6 of a friend's roadmap). Exceeding it is a warning, not an error:
 * at runtime the hook cuts the card itself, but a surprise is better seen before a release.
 */
export const budgetCheck: Check = {
  id: 'budget',
  title: 'Context budget at session start',
  run: ({ root }) => {
    const res = emptyResult();
    let total = 0;
    let found = 0;
    for (const part of SESSION_START_PARTS) {
      const file = path.join(root, part.file);
      if (!existsSync(file)) continue;
      found++;
      const size = readFileSync(file, 'utf8').length;
      total += size;
      if (size > part.limit) res.warnings.push(`${part.file}: ${part.what} — ${size} characters, limit ${part.limit}`);
    }
    if (found === 0) {
      res.notes.push('no context files yet');
      return res;
    }
    if (total > SESSION_START_LIMIT) {
      res.warnings.push(`${total} characters in total — over the SessionStart limit ${SESSION_START_LIMIT}`);
    }
    res.notes.push(`${total} / ${SESSION_START_LIMIT} characters`);
    return res;
  },
};
