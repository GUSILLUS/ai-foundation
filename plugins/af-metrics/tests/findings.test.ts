import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { acceptance, formatFindingReport, readFindings, type FindingLine } from '../lib/findings.ts';

const line = (over: Partial<FindingLine>): FindingLine => ({
  t: '2026-12-10T10:00:00.000Z', project: 'acme/portal', pass: 'code', rule: 'null-check', class: 'Correctness', severity: 'Important', round: 1, acted: 'yes', ...over,
});

test('acceptance counts decided findings only', () => {
  const rows = acceptance([line({}), line({ acted: 'false' }), line({ acted: 'unknown' }), line({ pass: 'residue', acted: 'no' })], (l) => l.pass);
  assert.deepEqual(rows.map((r) => [r.key, r.total, r.acceptance, r.falseRate]), [
    ['code', 3, 0.5, 0.5],
    ['residue', 1, 0, 0],
  ]);
});

test('since filters by time', () => {
  assert.equal(acceptance([line({ t: '2026-12-01T00:00:00.000Z' }), line({})], (l) => l.pass, '2026-12-05T00:00:00.000Z')[0]?.total, 1);
});

test('report tables and the empty case', () => {
  assert.match(formatFindingReport([]), /No findings logged yet/);
  const r = formatFindingReport([line({}), line({ acted: 'unknown' })]);
  assert.match(r, /\| code \| 2 \| 1 \| 0 \| 0 \| 1 \| 100% \| 0% \|/);
  assert.match(r, /## By pass and rule/);
});

const dir = mkdtempSync(path.join(tmpdir(), 'af-findings-'));
after(() => rmSync(dir, { recursive: true, force: true }));
test('readFindings skips broken lines', () => {
  mkdirSync(path.join(dir, 'metrics'));
  writeFileSync(path.join(dir, 'metrics', 'findings.jsonl'), `${JSON.stringify(line({}))}\n{broken\n\n${JSON.stringify({ x: 1 })}\n`);
  assert.equal(readFindings({ AF_DATA_DIR: dir }).length, 1);
});
