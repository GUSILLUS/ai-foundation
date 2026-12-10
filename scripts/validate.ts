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
 * Exit code 1 if any check fails. The full output, with each check's time, is kept in
 * `~/ai-foundation-data/metrics/validate-last.txt` (a failed run also in `validate-last-failed.txt`).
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
import { writeValidateLog } from './lib/validate-log.ts';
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

/** Console output; the log also gets each check's time. */
const log: string[] = [`${new Date().toISOString()} node scripts/validate.ts ${process.argv.slice(2).join(' ')}`.trimEnd()];
const out = (line: string, logOnly = '') => {
  console.log(line);
  log.push(line + logOnly);
};

let failed = 0;
out(`AI Foundation — validate (${root})\n`);
for (const check of CHECKS) {
  if ((only.size > 0 && !only.has(check.id)) || skip.has(check.id)) continue;
  let r: CheckResult;
  const started = performance.now();
  try {
    r = await check.run({ root, commits, ...(values.base ? { base: values.base } : {}) });
  } catch (e) {
    r = { errors: [`the check threw: ${(e as Error).stack ?? e}`], warnings: [], notes: [] };
  }
  const took = ` — ${((performance.now() - started) / 1000).toFixed(1)} s`;
  const tag = `[${check.id}]`;
  if (r.skipped) {
    out(`– ${check.title} ${tag}: skipped — ${r.skipped}`, took);
    continue;
  }
  const ok = r.errors.length === 0;
  if (!ok) failed++;
  const extra = r.notes.length ? ` (${r.notes.join('; ')})` : '';
  out(`${ok ? '✔' : '✘'} ${check.title} ${tag}${extra}`, took);
  for (const e of r.errors) out(`    ✘ ${e}`);
  for (const w of r.warnings) out(`    ⚠ ${w}`);
}

out(failed ? `\n✘ Checks with errors: ${failed}` : '\n✔ All checks passed');
const saved = writeValidateLog(log.join('\n') + '\n', failed > 0);
if ('error' in saved) console.error(`(validate log not written: ${saved.error})`);
else console.log(`Full output: ${saved.lastFailed ?? saved.last}`);
process.exit(failed ? 1 : 0);
