#!/usr/bin/env node
/**
 * All repository checks in one command: `npm run validate`.
 *
 *   --root <dir>      repository root (default — this repository)
 *   --only a,b        run only the given checks
 *   --skip a,b        skip the given checks
 *   --base <ref>      base for the plugin version check (default — the branch upstream)
 *   --commits <range> also check commit messages (git log arguments, e.g. "origin/main..HEAD")
 *
 * Exit code 1 if any check fails.
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { budgetCheck } from './checks/budget.ts';
import { claudeCheck } from './checks/claude.ts';
import { fixturesCheck } from './checks/fixtures.ts';
import { hooksCheck } from './checks/hooks.ts';
import { latencyCheck } from './checks/latency.ts';
import { manifestsCheck } from './checks/manifests.ts';
import { namesCheck } from './checks/names.ts';
import { secretsCheck } from './checks/secrets.ts';
import { skillsCheck } from './checks/skills.ts';
import { syncCheck } from './checks/sync.ts';
import { testsCheck } from './checks/tests.ts';
import { versionsCheck } from './checks/versions.ts';
import { typecheckCheck } from './checks/typecheck.ts';
import type { Check, CheckResult } from './lib/types.ts';

export const CHECKS: Check[] = [
  manifestsCheck,
  versionsCheck,
  skillsCheck,
  budgetCheck,
  hooksCheck,
  claudeCheck,
  typecheckCheck,
  syncCheck,
  secretsCheck,
  namesCheck,
  fixturesCheck,
  testsCheck,
  latencyCheck,
];

const { values } = parseArgs({
  options: {
    root: { type: 'string' },
    only: { type: 'string' },
    skip: { type: 'string' },
    commits: { type: 'string' },
    base: { type: 'string' },
  },
});

const root = path.resolve(values.root ?? path.join(import.meta.dirname, '..'));
const list = (v?: string) => new Set((v ?? '').split(',').map((s) => s.trim()).filter(Boolean));
const only = list(values.only);
const skip = list(values.skip);
const commits = (values.commits ?? '').split(/\s+/).filter(Boolean);
const known = new Set(CHECKS.map((c) => c.id));
for (const id of [...only, ...skip]) {
  if (!known.has(id)) {
    console.error(`Unknown check "${id}". Available: ${[...known].join(', ')}`);
    process.exit(2);
  }
}

let failed = 0;
console.log(`AI Foundation — validate (${root})\n`);
for (const check of CHECKS) {
  if ((only.size > 0 && !only.has(check.id)) || skip.has(check.id)) continue;
  let r: CheckResult;
  try {
    r = await check.run({ root, commits, ...(values.base ? { base: values.base } : {}) });
  } catch (e) {
    r = { errors: [`the check threw: ${(e as Error).stack ?? e}`], warnings: [], notes: [] };
  }
  const tag = `[${check.id}]`;
  if (r.skipped) {
    console.log(`– ${check.title} ${tag}: skipped — ${r.skipped}`);
    continue;
  }
  const ok = r.errors.length === 0;
  if (!ok) failed++;
  const extra = r.notes.length ? ` (${r.notes.join('; ')})` : '';
  console.log(`${ok ? '✔' : '✘'} ${check.title} ${tag}${extra}`);
  for (const e of r.errors) console.log(`    ✘ ${e}`);
  for (const w of r.warnings) console.log(`    ⚠ ${w}`);
}

console.log(failed ? `\n✘ Checks with errors: ${failed}` : '\n✔ All checks passed');
process.exit(failed ? 1 : 0);
