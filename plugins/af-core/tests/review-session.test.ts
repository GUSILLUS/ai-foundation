import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { add, open, pass, show, start, touchedFindings, verdict, type Ctx } from '../lib/review/session.ts';
import { parseVerdicts, verify, verifyPrompt } from '../lib/review/verify.ts';
import { stagedTree } from '../lib/shared/review-git.ts';
import { readRecord, treePassed, type RecordedFinding } from '../lib/shared/review-record.ts';

const finding = (over: Partial<RecordedFinding> = {}) => ({
  pass: 'code',
  rule: 'null-check',
  class: 'Correctness',
  severity: 'Important' as const,
  where: 'src/a.ts:2',
  expected: 'a is checked',
  actual: 'a can be undefined',
  fix: 'return early when a is undefined',
  ...over,
});

describe('review session on a repository', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'af-rs-'));
  const data = mkdtempSync(path.join(tmpdir(), 'af-rs-data-'));
  after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  });
  const env = { ...process.env, AF_DATA_DIR: data };
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src', 'a.ts'), 'export function f(a) {\n  return a.x;\n}\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const ctx = (): Ctx => {
    const o = open(root, env);
    assert.ok(o.ok);
    return (o as { ctx: Ctx }).ctx;
  };
  const text = (o: ReturnType<typeof start>) => (o.ok ? o.lines.join('\n') : `ERROR ${o.error}`);

  test('nothing staged → nothing to review', () => {
    assert.match(text(start(ctx())), /^Nothing to review/);
  });

  test('round 1: plan, residue recorded, model findings added', () => {
    writeFileSync(path.join(root, 'src', 'a.ts'), "export function f(a) {\n  console.log(a);\n  return a.y;\n}\n");
    git('add', '.');
    const c = ctx();
    const out = text(start(c));
    assert.match(out, /^Round 1 of 3 — branch main\./);
    assert.ok(!ctx().record.findings.some((f) => f.round > 3 && f.pass === 'residue'), 'residue marked false is not raised again');
    assert.match(out, /code: runs — level 2/);
    const added = add(ctx(), [finding()]);
    assert.ok(added.ok);
    const rec = ctx().record;
    assert.deepEqual(rec.findings.map((f) => [f.id, f.pass, f.verdict]), [['r1-1', 'residue', 'open'], ['r1-2', 'code', 'open']]);
  });

  test('loading the review again on the same staged tree continues the round', () => {
    const out = text(start(ctx()));
    assert.match(out, /^Round 1 of 3 continues/);
    assert.match(out, /r1-2 \[code\/null-check\]/);
    assert.equal(ctx().record.rounds.length, 1);
  });

  test('add rejects a finding without the G3 fields', () => {
    const r = add(ctx(), [{ pass: 'code', severity: 'Bad' }]);
    assert.equal(r.ok, false);
  });

  test('pass is refused while an Important finding is open', () => {
    const r = pass(ctx());
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /r1-2/);
  });

  test('verify drops only what the verifier refutes; a failure drops nothing', () => {
    let seen = '';
    const fail = verify(ctx(), () => ({ ok: false, why: 'no claude' }));
    assert.match(fail.ok ? fail.lines[0]! : '', /Verify skipped \(no claude\)\. All findings stay\./);
    const open2 = () => ctx().record.findings.find((x) => x.id === 'r1-2')?.verdict;
    // r20-1 / r22-2: an entry whose decision is keep, with a reason, is not a drop
    const kept = verify(ctx(), () => ({ ok: true, stdout: JSON.stringify({ result: '{"verdicts":[{"id":"r1-2","decision":"keep","why":"the diff does read a.y without a check"}]}' }) }));
    assert.deepEqual(kept.ok ? kept.lines : [], ['Verifier (haiku): dropped 0, kept 1 of 1.', 'Kept: r1-2']);
    assert.equal(open2(), 'open');
    const bad = verify(ctx(), () => ({ ok: true, stdout: JSON.stringify({ result: '{"verdicts":[{"id":"r1-2","decision":"drop",}]}' }) }));
    assert.match(bad.ok ? bad.lines[0]! : '', /no usable answer\)\. All findings stay/);
    assert.equal(open2(), 'open');
    const legacy = verify(ctx(), () => ({ ok: true, stdout: '{"drop":[{"id":"r1-2","why":"kept: the diff reads a.y unchecked"}]}' }));
    assert.match(legacy.ok ? legacy.lines[0]! : '', /no usable answer\)\. All findings stay/);
    assert.equal(open2(), 'open');
    const both = verify(ctx(), () => ({ ok: true, stdout: '{"verdicts":[{"id":"r1-2","decision":"drop","why":"x"},{"id":"r1-2","decision":"keep","why":"y"}]}' }));
    assert.match(both.ok ? both.lines[0]! : '', /dropped 0, kept 1 of 1/);
    assert.equal(open2(), 'open');
    const r = verify(ctx(), (prompt, args) => {
      seen = prompt;
      assert.ok(args.includes('--model') && args.includes('haiku'));
      assert.ok(args.includes('--max-budget-usd'));
      return {
        ok: true,
        stdout: JSON.stringify({ result: 'Sure: {"verdicts":[{"id":"r1-2","decision":"drop","why":"a is always set by the caller"},{"id":"zz","decision":"drop","why":"x"}]}' }),
      };
    });
    assert.ok(r.ok);
    assert.deepEqual(r.lines, ['Verifier (haiku): dropped 1, kept 0 of 1.', 'Dropped:', 'r1-2 — a is always set by the caller']);
    assert.match(seen, /r1-2 \[code\/null-check\]/);
    assert.doesNotMatch(seen, /r1-1 /); // residue is not sent
    const f = ctx().record.findings.find((x) => x.id === 'r1-2');
    assert.equal(f?.verdict, 'false');
    assert.match(f?.note ?? '', /^verifier \(haiku\): a is always set/);
  });

  test('pass records the staged tree and logs findings without paths', () => {
    const r = pass(ctx());
    assert.ok(r.ok, JSON.stringify(r));
    const c = ctx();
    assert.ok(treePassed(c.record, stagedTree(root)!));
    const log = readFileSync(path.join(data, 'metrics', 'findings.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(log.map((l) => [l.pass, l.rule, l.acted]), [['residue', 'debug-print', 'unknown'], ['code', 'null-check', 'false']]);
    assert.ok(!JSON.stringify(log).includes('src/a.ts'));
    assert.match(text(start(c)), /already passed review/);
    // logged once
    assert.ok(pass(ctx()).ok);
    assert.equal(readFileSync(path.join(data, 'metrics', 'findings.jsonl'), 'utf8').trim().split('\n').length, 2);
  });

  test('round 2 marks findings whose lines changed as fixed and reviews only the delta', () => {
    add(ctx(), [finding({ rule: 'other', where: 'src/a.ts:3' })]);
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export function f(a) {\n  return a?.y;\n}\n');
    git('add', '.');
    const early = pass(ctx());
    assert.equal(early.ok, false);
    assert.match((early as { error: string }).error, /differ from what round 1 reviewed/);
    const out = text(start(ctx()));
    assert.match(out, /^Round 2 of 3/);
    assert.equal(ctx().record.findings.filter((f) => f.pass === 'residue').length, 1, 'residue is not recorded twice');
    assert.match(out, /Marked fixed \(their lines changed\): r1-1, r1-3\./);
    assert.match(out, /review only what changed since round 1: `git diff [0-9a-f]{12} [0-9a-f]{12}`/);
  });

  test('verdict and show', () => {
    add(ctx(), [finding({ id: undefined, where: 'src/a.ts:2' } as never)]);
    assert.ok(verdict(ctx(), 'r2-1', 'wontfix', 'by design').ok);
    assert.equal(verdict(ctx(), 'nope', 'fixed').ok, false);
    const s = show(ctx());
    assert.match(s.ok ? s.lines.join('\n') : '', /r2-1 .*\[wontfix\]/);
  });

  test('after round 3 the skill stops and asks; the user can pass with a note', () => {
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export function f(a) {\n  return a?.z;\n}\n');
    git('add', '.');
    assert.match(text(start(ctx())), /^Round 3 of 3/);
    add(ctx(), [finding({ rule: 'third', where: 'src/b.ts:1' })]);
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export function f(a) {\n  return a?.w;\n}\n');
    git('add', '.');
    assert.match(text(start(ctx())), /^Round limit reached \(3 rounds/);
    assert.equal(pass(ctx()).ok, false);
    const r = pass(ctx(), 'user: commit as it is');
    assert.ok(r.ok);
    assert.equal(ctx().record.passed.at(-1)?.note, 'user: commit as it is');
  });

  test('a commit starts a new cycle: round 1 again, old findings no longer block', () => {
    git('commit', '-q', '-m', 'reviewed');
    assert.ok(verdict(ctx(), 'r1-1', 'false', 'intended output').ok);
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export function f(a) {\n  console.log(a);\n  return a?.v;\n}\n');
    git('add', '.');
    const out = text(start(ctx()));
    assert.match(out, /^Round 1 of 3 — branch main\./);
    assert.ok(!ctx().record.findings.some((f) => f.round > 3 && f.pass === 'residue'), 'residue marked false is not raised again');
    assert.ok(pass(ctx()).ok, 'open findings of the previous cycle do not block');
  });

  test('level 0–1 changes on top of a passed tree need no new round', () => {
    writeFileSync(path.join(root, 'NOTES.md'), 'a note\n');
    git('add', '.');
    assert.match(text(start(ctx())), /already passed review \(anything added since is level 0–1\)/);
    writeFileSync(path.join(root, 'src', 'a.ts'), 'export function f(a) {\n  return a?.u;\n}\n');
    git('add', '.');
    assert.match(text(start(ctx())), /^Round 2 of 3/);
  });

  test('records live in the data folder, not the repository', () => {
    assert.ok(existsSync(path.join(data, 'unregistered')));
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).includes('review'), false);
    assert.ok(readRecord(ctx().file, 'main'));
  });
});

describe('residue across rounds', () => {
  const dirs: string[] = [];
  after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const temp = () => {
    const d = mkdtempSync(path.join(tmpdir(), 'af-rr-'));
    dirs.push(d);
    return d;
  };
  /** A repository with its own review record. */
  const repo = () => {
    const root = temp();
    const env = { ...process.env, AF_DATA_DIR: temp() };
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    const ctx = (): Ctx => {
      const o = open(root, env);
      assert.ok(o.ok);
      return (o as { ctx: Ctx }).ctx;
    };
    const round = (file: string, lines: string[]) => {
      writeFileSync(path.join(root, file), `${lines.join('\n')}\n`);
      git('add', '-A');
      const r = start(ctx());
      assert.ok(r.ok);
      return r.ok ? r.lines.join('\n') : '';
    };
    const list = () => ctx().record.findings.map((f) => `${f.id} ${f.rule}@${f.where} ${f.verdict}`);
    return { root, git, ctx, round, list };
  };
  const filler = (n: number, tag = 'v') => Array.from({ length: n }, (_, i) => `const ${tag}${i} = ${i};`);

  test('debug-print: moved lines and another count are not a new finding', () => {
    const r = repo();
    r.round('app.ts', ['console.log(1);', ...filler(10)]);
    const out = r.round('app.ts', [...filler(10, 'w'), 'console.log(1);', ...filler(10), 'console.log(2);']);
    assert.match(out, /Residue: none/);
    assert.deepEqual(r.list(), ['r1-1 debug-print@app.ts:1 open']);
  });

  test('debug-print: removing only the first print leaves the finding open', () => {
    const r = repo();
    r.round('app.ts', ['console.log(1);', ...filler(10), 'console.log(2);']);
    r.round('app.ts', [...filler(10), 'console.log(2);']);
    assert.deepEqual(r.list(), ['r1-1 debug-print@app.ts:1 open']);
  });

  test('debug-print: removing every print fixes the finding; a later print is a new one', () => {
    const r = repo();
    r.round('app.ts', ['console.log(1);', ...filler(10)]);
    r.round('app.ts', filler(10));
    r.round('app.ts', [...filler(10), 'console.log(3);']);
    assert.deepEqual(r.list(), ['r1-1 debug-print@app.ts:1 fixed', 'r3-1 debug-print@app.ts:11 open']);
  });

  test('marked false stays quiet when its line moves, also in a later cycle; a new finding at the old line is reported', () => {
    const r = repo();
    r.round('app.test.ts', [...filler(5), "it.only('a', fn);", ...filler(5, 'w')]);
    assert.ok(verdict(r.ctx(), 'r1-1', 'false', 'on purpose').ok);
    const moved = [...filler(12), "it.only('a', fn);", ...filler(5, 'w')];
    assert.match(r.round('app.test.ts', moved), /Residue: none/);
    r.git('reset', '-q');
    r.git('commit', '-q', '--allow-empty', '-m', 'a new cycle');
    r.round('app.test.ts', moved.with(5, "it.only('b', fn);"));
    assert.deepEqual(r.list(), ['r1-1 focused-test@app.test.ts:6 false', 'r3-1 focused-test@app.test.ts:6 open']);
  });

  test('marked false stays quiet when the file is renamed', () => {
    const r = repo();
    r.round('app.ts', ['console.log(1);', ...filler(10)]);
    assert.ok(verdict(r.ctx(), 'r1-1', 'false').ok);
    rmSync(path.join(r.root, 'app.ts'));
    assert.doesNotMatch(r.round('renamed.ts', ['console.log(1);', ...filler(10)]), /debug-print/);
  });

  test('continuing the same round does not show residue marked false', () => {
    const r = repo();
    const lines = ['console.log(1);', ...filler(3)];
    assert.match(r.round('app.ts', lines), /debug-print/);
    assert.ok(verdict(r.ctx(), 'r1-1', 'false').ok);
    const out = r.round('app.ts', lines);
    assert.match(out, /continues/);
    assert.doesNotMatch(out, /debug-print/);
  });
});

describe('verify parsing', () => {
  test('bare answer, CLI envelope, error envelope, junk', () => {
    assert.deepEqual(parseVerdicts('{"verdicts":[{"id":"r1-1","decision":"drop","why":"w"}]}'), [{ id: 'r1-1', decision: 'drop', why: 'w' }]);
    assert.deepEqual(parseVerdicts(JSON.stringify({ result: 'text {"verdicts":[]} text' })), []);
    assert.equal(parseVerdicts(JSON.stringify({ is_error: true, result: '{"verdicts":[]}' })), undefined);
    assert.equal(parseVerdicts('no json here'), undefined);
  });
  test('mixed drop and keep; missing, unknown or non-string decision is keep', () => {
    const answer = {
      verdicts: [
        { id: 'r1-1', decision: 'drop', why: 'cannot happen' },
        { id: 'r1-2', decision: 'keep', why: 'holds' },
        { id: 'r1-3', why: 'no decision' },
        { id: 'r1-4', decision: 'DROP' },
        { id: 'r1-5', decision: true },
        { decision: 'drop' },
      ],
    };
    assert.deepEqual(
      parseVerdicts(JSON.stringify(answer))?.map((v) => [v.id, v.decision]),
      [['r1-1', 'drop'], ['r1-2', 'keep'], ['r1-3', 'keep'], ['r1-4', 'keep'], ['r1-5', 'keep']],
    );
  });
  test('malformed answers give nothing to apply', () => {
    assert.equal(parseVerdicts('{"verdicts":[{"id":"r1-1","decision":"drop"'), undefined);
    assert.equal(parseVerdicts('{"verdicts":{"r1-1":"drop"}}'), undefined);
    assert.equal(parseVerdicts('{"verdicts":[{"id":"r1-1","decision":"drop",}]}'), undefined);
  });
  test('the older {"drop":[…]} answer is no usable answer: it drops nothing', () => {
    assert.equal(parseVerdicts('{"drop":[{"id":"r1-1","why":"w"},{"id":"r1-2","why":"kept: the finding holds"}]}'), undefined);
    assert.equal(parseVerdicts(JSON.stringify({ result: 'Sure: {"drop":[{"id":"r1-1","why":"w"}]}' })), undefined);
  });
  test('prompt asks for an explicit decision per finding', () => {
    const p = verifyPrompt('d', [{ ...finding(), id: 'r1-1', verdict: 'open', round: 1 }]);
    assert.match(p, /\{"verdicts":\[\{"id":"<id>","decision":"drop"\|"keep","why":"<one sentence>"\}\]\}/);
    assert.doesNotMatch(p, /\{"drop":/);
  });
  test('prompt lists findings and cuts a huge diff', () => {
    const p = verifyPrompt('x'.repeat(130_000), [{ ...finding(), id: 'r1-1', verdict: 'open', round: 1 }]);
    assert.match(p, /r1-1 \[code\/null-check\] Important · src\/a\.ts:2/);
    assert.match(p, /\[diff cut at 120000 characters\]/);
  });
});

describe('touchedFindings', () => {
  const d = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -10,1 +10,1 @@', '-old', '+new'].join('\n');
  const f = (where: string) => ({ ...finding({ where }), id: where, verdict: 'open' as const, round: 1 });
  test('±3 lines of the flagged line, whole-file findings, other files', () => {
    assert.deepEqual(touchedFindings([f('src/a.ts:12'), f('src/a.ts:20'), f('src/a.ts'), f('src/b.ts:10')], d), ['src/a.ts:12', 'src/a.ts']);
  });
});
