#!/usr/bin/env node
/**
 * Review rounds for the review skill (Stage 3 plan, step 2). Records live in the project's data folder.
 *
 *   start [--base <ref>] [--intent <path>]   next round on the staged changes (or since <ref>): plan, round, what to look at
 *   add                                       findings from stdin (JSON object or array, G3 shape) into the current round
 *   verdict <id> <fixed|false|wontfix|open> [--note <why>]
 *   verify                                    a cheaper model tries to refute this round's findings; it may only drop them
 *   pass [--note <the user's words>]          the staged tree passed: the commit gate lets it through
 *   show                                      rounds and findings of this branch
 *
 * Common: --cwd <dir>. Exit: 0 — done; 1 — refused or failed (the reason is printed); 2 — bad arguments.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { add, open, pass, show, start, verdict, type Out } from '../lib/review/session.ts';
import { verify } from '../lib/review/verify.ts';

let values: { base?: string; intent?: string; note?: string; cwd?: string };
let positionals: string[];
try {
  ({ values, positionals } = parseArgs({
    allowPositionals: true,
    options: { base: { type: 'string' }, intent: { type: 'string' }, note: { type: 'string' }, cwd: { type: 'string' } },
  }));
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(2);
}

const opened = open(path.resolve(values.cwd ?? process.cwd()));
if (!opened.ok) {
  process.stderr.write(`review: ${opened.error}\n`);
  process.exit(1);
}
const ctx = opened.ctx;
const [cmd, a1, a2] = positionals;
const VERDICTS = new Set(['fixed', 'false', 'wontfix', 'open']);

let out: Out;
switch (cmd) {
  case 'start':
    out = start(ctx, { base: values.base, intent: values.intent });
    break;
  case 'add': {
    let input: unknown;
    try {
      input = JSON.parse(readFileSync(0, 'utf8'));
    } catch {
      out = { ok: false, error: 'stdin is not JSON' };
      break;
    }
    out = add(ctx, input);
    break;
  }
  case 'verdict':
    if (!a1 || !a2 || !VERDICTS.has(a2)) {
      process.stderr.write('usage: review.ts verdict <id> <fixed|false|wontfix|open> [--note <why>]\n');
      process.exit(2);
    }
    out = verdict(ctx, a1, a2 as 'fixed' | 'false' | 'wontfix' | 'open', values.note);
    break;
  case 'verify':
    out = verify(ctx);
    break;
  case 'pass':
    out = pass(ctx, values.note);
    break;
  case 'show':
  case undefined:
    out = show(ctx);
    break;
  default:
    process.stderr.write(`unknown command: ${cmd}\n`);
    process.exit(2);
}
if (!out.ok) {
  process.stderr.write(`review: ${out.error}\n`);
  process.exit(1);
}
process.stdout.write(`${out.lines.join('\n')}\n`);
