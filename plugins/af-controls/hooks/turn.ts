#!/usr/bin/env node
/**
 * Turn hook (Stop, UserPromptSubmit): the drift sensor (lib/drift.ts) and the review trigger (lib/review-stop.ts)
 * in one process. Both run on every event for their side effects; a review block on Stop wins over drift's output.
 */
import { makeDriftHandler } from '../lib/drift.ts';
import { makeReviewStop } from '../lib/review-stop.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

const drift = makeDriftHandler();
const review = makeReviewStop();
await runHook('af-controls/turn', (input) => {
  const d = drift(input);
  let r;
  try {
    r = review(input);
  } catch {
    r = { kind: 'pass' } as const; // the trigger never costs the drift result
  }
  return r.kind === 'block' || (r.kind === 'degrade' && d.kind === 'pass') ? r : d;
});
