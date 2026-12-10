#!/usr/bin/env node
/**
 * Review plan (Stage 3 plan, step 2a): the deterministic part of review — no model, no tokens.
 * Levels per file (ADR 0003 §2), passes (ADR 0006 §2) and residue (ADR 0007 G4).
 *
 *   (no flags)          staged changes if any, otherwise everything since the merge-base with the default branch
 *   --staged            staged changes only
 *   --base <ref>        everything since <ref> (merge-base with it) up to the working tree
 *   --intent <path>     the brief, plan, spec or handoff the change implements (turns on the requirements pass)
 *   --json              JSON for the review skill; default — lines for a person
 *   --cwd <dir>         repository folder (default — current)
 *
 * Exit: 0 — printed a plan (also "nothing to review"); 1 — not a git repository or git failed; 2 — bad flags.
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildPlan, formatPlan } from '../lib/review/plan.ts';

let values: { staged?: boolean; base?: string; intent?: string; json?: boolean; cwd?: string };
try {
  ({ values } = parseArgs({
    options: {
      staged: { type: 'boolean' },
      base: { type: 'string' },
      intent: { type: 'string' },
      json: { type: 'boolean' },
      cwd: { type: 'string' },
    },
  }));
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(2);
}

const res = buildPlan(path.resolve(values.cwd ?? process.cwd()), {
  staged: values.staged,
  base: values.base,
  intent: values.intent,
});
if (!res.ok) {
  process.stderr.write(`review-plan: ${res.error}\n`);
  process.exit(1);
}
process.stdout.write(values.json ? `${JSON.stringify(res.plan, null, 2)}\n` : `${formatPlan(res.plan).join('\n')}\n`);
