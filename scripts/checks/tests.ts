import { run } from '../lib/proc.ts';
import { findTestFiles } from '../lib/test-files.ts';
import { emptyResult, type Check } from '../lib/types.ts';

/** Nested run marker: the validator's own tests do not run the tests again. */
export const NESTED_ENV = 'AF_VALIDATE_NESTED';

/** The dot reporter lists every failure after "Failed tests:" with its stack; the bounded tail alone loses the early ones. */
function failedNames(out: string[]): string[] {
  const start = out.indexOf('Failed tests:');
  if (start < 0) return [];
  const names = out.slice(start + 1).filter((l) => l.startsWith('✖ '));
  return [`Failed tests (${names.length}):`, ...names, 'Last 40 lines of output:'];
}

export const testsCheck: Check = {
  id: 'tests',
  title: 'Tests: node --test',
  run: ({ root }) => {
    const res = emptyResult();
    if (process.env[NESTED_ENV]) return { ...res, skipped: 'nested run' };
    const files = findTestFiles(root);
    if (files.length === 0) return { ...res, skipped: 'no tests' };
    const r = run(process.execPath, ['--test', '--test-reporter=dot', ...files], {
      cwd: root,
      env: { ...process.env, [NESTED_ENV]: '1' },
      timeoutMs: 300_000,
    });
    if (r.code !== 0) {
      const out = (r.stdout + r.stderr).trim().split(/\r?\n/).filter(Boolean);
      res.errors.push(...failedNames(out), ...out.slice(-40));
    } else {
      res.notes.push(`${files.length} test file(s)`);
    }
    return res;
  },
};
