#!/usr/bin/env node
/**
 * Shared code sync.
 *
 *   npm run sync                            — update the copies in plugins
 *   node scripts/sync-shared.ts --check     — check only (for validate and CI)
 *   --root <dir>                            — another root (for tests)
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { syncShared } from './lib/sync.ts';

const { values } = parseArgs({ options: { check: { type: 'boolean' }, root: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(import.meta.dirname, '..'));
const report = syncShared(root, values.check ? 'check' : 'write');
for (const c of report.changed) console.log(`updated ${c}`);
for (const e of report.errors) console.error(`✘ ${e}`);
if (report.errors.length === 0 && !values.check && report.changed.length === 0) console.log('all copies are up to date');
process.exit(report.errors.length ? 1 : 0);
