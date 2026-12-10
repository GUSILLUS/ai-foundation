import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { formatFinding, formatFindings, type Finding } from '../lib/shared/finding.ts';
import { choosePasses, findResidue, levelOf, newSourceFiles, parseDiff, planDiff } from '../lib/shared/review-diff.ts';
import { buildPlan, formatPlan } from '../lib/review/plan.ts';

/** A minimal `git diff` for one file. `added`/`removed` are line texts; status picks the header. */
function diff(file: string, added: string[], removed: string[] = [], status: 'modified' | 'added' | 'deleted' = 'modified'): string {
  const head = [`diff --git a/${file} b/${file}`];
  if (status === 'added') head.push('new file mode 100644', '--- /dev/null', `+++ b/${file}`);
  else if (status === 'deleted') head.push('deleted file mode 100644', `--- a/${file}`, '+++ /dev/null');
  else head.push(`--- a/${file}`, `+++ b/${file}`);
  head.push(`@@ -1,${removed.length} +1,${added.length} @@`);
  return [...head, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join('\n');
}
const level = (d: string) => levelOf(parseDiff(d)[0]!);

describe('parseDiff', () => {
  test('reads statuses, renames, line numbers and binaries', () => {
    const text = [
      diff('src/a.ts', ['const a = 1;', 'const b = 2;'], ['const a = 0;']),
      'diff --git a/old/x.ts b/new/x.ts',
      'similarity index 100%',
      'rename from old/x.ts',
      'rename to new/x.ts',
      'diff --git a/img.png b/img.png',
      'new file mode 100644',
      'Binary files /dev/null and b/img.png differ',
      'diff --git a/src/b.ts b/src/b.ts',
      '--- a/src/b.ts',
      '+++ b/src/b.ts',
      '@@ -10,3 +10,4 @@ function f() {',
      ' keep',
      '+added at 11',
      ' keep',
      '\\ No newline at end of file',
    ].join('\n');
    const files = parseDiff(text);
    assert.deepEqual(
      files.map((f) => [f.path, f.status, f.binary]),
      [
        ['src/a.ts', 'modified', false],
        ['new/x.ts', 'renamed', false],
        ['img.png', 'added', true],
        ['src/b.ts', 'modified', false],
      ],
    );
    assert.equal(files[1]?.oldPath, 'old/x.ts');
    assert.deepEqual(files[0]?.added.map((l) => l.n), [1, 2]);
    assert.deepEqual(files[3]?.added, [{ n: 11, text: 'added at 11' }]);
  });
});

describe('levelOf (ADR 0003 §2)', () => {
  const cases: [string, string, number, string][] = [
    ['docs', diff('docs/guide.md', ['new text']), 0, 'docs or assets'],
    ['comments only', diff('src/a.ts', ['// explain why'], ['// old note']), 0, 'comments only'],
    ['whitespace only', diff('src/a.ts', ['   '], ['']), 0, 'whitespace only'],
    ['tests added', diff('src/a.test.ts', ["test('x', () => {", '  expect(f()).toBe(1);', '});']), 1, 'tests added or changed'],
    ['logging only', diff('src/a.ts', ["  logger.info('start');"]), 1, 'logging only'],
    ['behavior', diff('src/a.ts', ['  if (x > 2) return y;'], ['  if (x > 1) return y;']), 2, 'behavior change'],
    ['lockfile', diff('package-lock.json', ['    "x": 1']), 3, 'dependencies'],
    ['package.json deps', diff('package.json', ['    "left-pad": "^1.3.0",']), 3, 'dependencies'],
    ['CI', diff('.github/workflows/ci.yml', ['  run: npm test']), 3, 'CI and infrastructure'],
    ['Dockerfile', diff('Dockerfile', ['FROM node:22']), 3, 'CI and infrastructure'],
    ['migration', diff('db/migrations/001_init.rb', ['create_table :users']), 3, 'migrations and schemas'],
    ['auth path', diff('src/auth/session.ts', ['  return user;']), 3, 'auth and access'],
    ['money path', diff('src/billing/total.ts', ['  return sum * 2;']), 3, 'money'],
    ['public contract', diff('api/openapi.yaml', ['  /users: {}']), 3, 'public API and contracts'],
    ['env file', diff('.env.example', ['API_URL=']), 3, 'secrets and environment'],
    ['data deletion', diff('src/jobs/cleanup.ts', ["  await db.query('DELETE FROM sessions');"]), 3, 'data deletion'],
    ['exec', diff('src/run.ts', ["  execSync('ls');"]), 3, 'code execution'],
    ['assertions removed', diff('src/a.test.ts', [], ['  expect(f()).toBe(1);']), 3, 'tests removed or weakened'],
    ['test skipped', diff('src/a.test.ts', ["it.skip('x', () => {});"]), 3, 'tests skipped or focused'],
    ['test file deleted', diff('src/a.test.ts', [], ['x'], 'deleted'), 3, 'tests removed or weakened'],
  ];
  for (const [name, d, lvl, reason] of cases) {
    test(`${name} → level ${lvl}`, () => {
      const r = level(d);
      assert.equal(r.level, lvl, JSON.stringify(r));
      assert.ok(r.reasons.includes(reason), JSON.stringify(r.reasons));
    });
  }
  test('a test file inside an auth folder is level 1, not 3', () => {
    assert.equal(level(diff('src/auth/login.test.ts', ["test('ok', () => expect(1).toBe(1));"])).level, 1);
  });
  test('package.json without dependency or script lines is level 2', () => {
    assert.equal(level(diff('package.json', ['  "description": "x",'])).level, 2);
  });
  test('a deleted source file is level 2', () => {
    const r = level(diff('src/old.ts', [], ['export const x = 1;'], 'deleted'));
    assert.equal(r.level, 2);
    assert.deepEqual(r.reasons, ['file deleted']);
  });
  test('UI files are marked', () => {
    assert.equal(level(diff('src/components/Button.tsx', ['  return <b/>;'])).ui, true);
    assert.equal(level(diff('src/a.ts', ['x()'])).ui, false);
  });
});

describe('findResidue (G4)', () => {
  const rules = (d: string, unref: string[] = []) => findResidue(parseDiff(d), unref).map((f) => `${f.rule}@${f.where}`);
  test('debug output, debugger, focused test, conflict marker', () => {
    assert.deepEqual(rules(diff('src/a.ts', ['const a = 1;', "console.log('here', a);", 'debugger;'])), ['debug-print@src/a.ts:2', 'debugger@src/a.ts:3']);
    assert.deepEqual(rules(diff('src/a.py', ['print(x)'])), ['debug-print@src/a.py:1']);
    assert.deepEqual(rules(diff('src/a.test.ts', ["it.only('x', () => {});"])), ['focused-test@src/a.test.ts:1']);
    assert.deepEqual(rules(diff('src/a.ts', ['<<<<<<< HEAD'])), ['conflict-marker@src/a.ts:1']);
  });
  test('console output in scripts and tests is not residue', () => {
    assert.deepEqual(rules(diff('scripts/report.ts', ["console.log('done');"])), []);
    assert.deepEqual(rules(diff('src/a.test.ts', ["console.log('x');"])), []);
  });
  test('TODO needs a ticket', () => {
    assert.deepEqual(rules(diff('src/a.ts', ['// TODO: handle errors'])), ['todo-without-ticket@src/a.ts:1']);
    assert.deepEqual(rules(diff('src/a.ts', ['// TODO(ABC-12): handle errors', '// FIXME #34 later'])), []);
    assert.deepEqual(rules(diff('src/a.ts', ["const label = 'TODO list';"])), []);
  });
  test('commented-out code blocks, not doc comments', () => {
    assert.deepEqual(rules(diff('src/a.ts', ['// const a = 1;', '// if (a) {', '//   run(a);', '// }'])), ['commented-out-code@src/a.ts:1']);
    assert.deepEqual(rules(diff('src/a.ts', ['/**', ' * const a = 1;', ' * if (a) {', ' * run(a);', ' */'])), []);
    assert.deepEqual(rules(diff('src/a.ts', ['// Explain the idea', '// in plain words', '// over three lines'])), []);
  });
  test('docs are only checked for conflict markers', () => {
    assert.deepEqual(rules(diff('README.md', ["console.log('x')", '// TODO: x', '======='])), ['conflict-marker@README.md:3']);
  });
  test('unreferenced files come from the caller', () => {
    assert.deepEqual(rules('', ['src/orphan.ts']), ['unreferenced-file@src/orphan.ts']);
  });
  test('newSourceFiles skips tests, docs, entry points and configs', () => {
    const d = [
      diff('src/util.ts', ['x'], [], 'added'),
      diff('src/util.test.ts', ['x'], [], 'added'),
      diff('src/index.ts', ['x'], [], 'added'),
      diff('vite.config.ts', ['x'], [], 'added'),
      diff('docs/a.md', ['x'], [], 'added'),
    ].join('\n');
    assert.deepEqual(newSourceFiles(parseDiff(d)), ['src/util.ts']);
  });
});

describe('choosePasses (ADR 0006 §2)', () => {
  const files = (d: string) => parseDiff(d).map(levelOf);
  const runs = (d: string, intent?: string) =>
    Object.fromEntries(choosePasses(files(d), { intent }).map((p) => [p.pass, p.runs]));
  test('level 0–1: nothing but requirements when intent is named', () => {
    assert.deepEqual(runs(diff('docs/a.md', ['x'])), { requirements: false, code: false, security: false, ui: false });
    assert.deepEqual(runs(diff('docs/a.md', ['x']), 'plan.md'), { requirements: true, code: false, security: false, ui: false });
  });
  test('level 2: code; level 3: code and security', () => {
    assert.deepEqual(runs(diff('src/a.ts', ['if (a) b();'])), { requirements: false, code: true, security: false, ui: false });
    assert.deepEqual(runs(diff('src/auth/a.ts', ['if (a) b();'])), { requirements: false, code: true, security: true, ui: false });
  });
  test('UI files are reported, the pass is not available yet', () => {
    const p = choosePasses(files(diff('src/components/A.tsx', ['x'])));
    const ui = p.find((x) => x.pass === 'ui');
    assert.equal(ui?.runs, false);
    assert.match(ui?.why ?? '', /1 UI file\(s\) changed/);
  });
  test('planDiff puts it together', () => {
    const plan = planDiff(diff('src/a.ts', ["console.log('x');", 'if (a) b();']));
    assert.equal(plan.level, 2);
    assert.equal(plan.residue.length, 1);
  });
});

describe('finding format (G3)', () => {
  const f = (severity: Finding['severity'], rule = 'r'): Finding => ({
    pass: 'code', rule, class: 'Correctness', severity, where: 'src/a.ts:3', expected: 'x > 0', actual: 'x can be 0\n here', fix: 'guard it',
  });
  test('one line with every field', () => {
    assert.equal(formatFinding(f('Important')), '[code/r] Important · src/a.ts:3 — x can be 0 here; expected: x > 0; fix: guard it');
  });
  test('important first, at most 5 nits', () => {
    const lines = formatFindings([...Array.from({ length: 7 }, (_, i) => f('Nit', `n${i}`)), f('Important', 'i')]);
    assert.match(lines[0] ?? '', /^\[code\/i\] Important/);
    assert.equal(lines.length, 7);
    assert.equal(lines[6], '(+2 more nits)');
  });
});

describe('buildPlan on a real repository', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'af-review-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');

  test('staged changes first; unreferenced new files are residue', () => {
    writeFileSync(path.join(root, 'src', 'a.ts'), "export const a = 2;\nconsole.log('a');\n");
    writeFileSync(path.join(root, 'src', 'orphan.ts'), 'export const o = 1;\n');
    git('add', '.');
    const r = buildPlan(root);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.plan.source, 'staged');
    assert.equal(r.plan.level, 2);
    assert.deepEqual(r.plan.residue.map((f) => f.rule).sort(), ['debug-print', 'unreferenced-file']);
    assert.match(formatPlan(r.plan).join('\n'), /code: runs — level 2/);
  });

  test('--base on a branch; nothing to review', () => {
    git('commit', '-q', '-m', 'second');
    git('checkout', '-q', '-b', 'feat');
    const r = buildPlan(root, { base: 'main' });
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.plan.files.length, 0);
    assert.match(formatPlan(r.plan)[0] ?? '', /^Nothing to review/);
  });

  test('outside a repository', () => {
    const r = buildPlan(tmpdir());
    assert.equal(r.ok, false);
  });
});
