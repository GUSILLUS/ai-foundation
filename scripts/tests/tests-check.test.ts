import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { NESTED_ENV, testsCheck } from '../checks/tests.ts';
import { makeFakeRepo, type FakeRepo } from './helpers/fake-repo.ts';

// The check runs `node --test` itself: drop the markers this run set, or the check skips and the child reports to us.
const MARKERS = [NESTED_ENV, 'NODE_TEST_CONTEXT'];
let saved: (string | undefined)[];
let repo: FakeRepo;
beforeEach(() => {
  saved = MARKERS.map((k) => process.env[k]);
  for (const k of MARKERS) delete process.env[k];
  repo = makeFakeRepo();
});
afterEach(() => {
  MARKERS.forEach((k, i) => {
    if (saved[i] !== undefined) process.env[k] = saved[i];
  });
  repo.cleanup();
});

test('every failing test is named, however much output follows it', async () => {
  repo.write(
    'scripts/tests/a.test.ts',
    [
      "import { test } from 'node:test';",
      "test('boom early', () => { throw new Error('first'); });",
      "test('passes', () => {});",
      "test('boom noisy', () => { throw new Error(Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\\n')); });",
      '',
    ].join('\n'),
  );
  const { errors } = await testsCheck.run({ root: repo.root });
  const names = errors.filter((l) => l.startsWith('✖ ')).map((l) => l.replace(/ \([\d.]+ms\)$/, ''));
  assert.deepEqual(names.slice(0, 2), ['✖ boom early', '✖ boom noisy']);
  assert.ok(errors.length < 60, `output is bounded, got ${errors.length} lines`);
});
