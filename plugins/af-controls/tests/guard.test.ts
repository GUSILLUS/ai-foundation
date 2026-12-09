import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { missingTwins, readCases, runCase } from '../../../scripts/lib/hook-cases.ts';
import { touchesManaged } from '../lib/guard/rules.ts';
import { norm, resolvePath, secretKind } from '../lib/guard/paths.ts';
import { commandWords, pathCandidates, splitSegments, stripHeredocs } from '../lib/guard/shell.ts';

const HOOK = path.join(import.meta.dirname, '..', 'hooks', 'guard.ts');
const CASES = readCases(path.join(import.meta.dirname, 'cases.jsonl'));

describe('guard: case corpus', () => {
  for (const c of CASES) {
    test(c.name, (t) => {
      const r = runCase(HOOK, c);
      if (r.skipped) return t.skip(r.skipped);
      assert.ok(r.ok, r.detail);
    });
  }
  test('every denying rule has an allow twin', () => assert.deepEqual(missingTwins(CASES), []));
});

describe('shell parser', () => {
  const cmds = (s: string) => splitSegments(stripHeredocs(s)).map(commandWords).filter((w) => w.length);
  test('segments, quotes, wrappers', () => {
    assert.deepEqual(cmds("A=1 timeout 5 cat 'a b' | grep -v x; echo \"q;\" && ls"), [['cat', 'a b'], ['grep', '-v', 'x'], ['echo', 'q;'], ['ls']]);
    assert.deepEqual(cmds('sudo -u me env -u X pass show y'), [['pass', 'show', 'y']]);
    assert.deepEqual(cmds('echo `op read x`'), [['echo'], ['op', 'read', 'x']]);
    assert.deepEqual(cmds('ls 2>&1 # cat .env'), [['ls', '2>&1']]);
  });
  test('heredocs: body dropped, here-strings kept', () => {
    assert.equal(stripHeredocs("cat <<-'E'\n\tbody\n\tE\necho after").includes('body'), false);
    assert.equal(stripHeredocs('cat <<< "x"'), 'cat <<< "x"');
  });
  test('path candidates', () => {
    assert.deepEqual(pathCandidates(['grep', '--exclude=.env', '-r', 'x', '.']), ['x', '.']);
    assert.deepEqual(pathCandidates(['jq', '.a', 'f.json']), ['f.json']);
    assert.deepEqual(pathCandidates(['cmd', 'OUT=.env', '<in.txt']), ['.env', 'in.txt']);
  });
});

describe('paths', () => {
  const ctx = { cwd: '/w/app', home: '/h' };
  test('resolve and normalize', () => {
    assert.equal(resolvePath('../x/./y', ctx), '/w/x/y');
    assert.equal(resolvePath('~/.ssh/id_rsa', ctx), '/h/.ssh/id_rsa');
    assert.equal(resolvePath('$HOME/a', ctx), '/h/a');
    assert.equal(norm('C:\\A\\b\\..\\c'), 'c:/A/c');
  });
  test('secret kinds', () => {
    assert.equal(secretKind('/w/.env.production', ctx), 'environment file');
    assert.equal(secretKind('/w/.env.example', ctx), null);
    assert.equal(secretKind('/h/.ssh/id_rsa.pub', ctx), null);
    assert.equal(secretKind('/w/tls.KEY', ctx), 'key or certificate');
  });
});

test('touchesManaged', () => {
  const before = { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000', OTHER: 'x' }, permissions: { deny: ['Bash(npm publish*)', 'Read(x)'] } };
  assert.equal(touchesManaged(before, JSON.stringify({ ...before, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' } })), false);
  assert.equal(touchesManaged(before, JSON.stringify({ ...before, permissions: { deny: ['Bash(npm publish*)'] } })), false);
  assert.equal(touchesManaged(before, JSON.stringify({ ...before, permissions: { deny: ['Read(x)'] } })), true);
  assert.equal(touchesManaged(before, JSON.stringify({ ...before, cleanupPeriodDays: 30 })), true);
  assert.equal(touchesManaged(before, '{ broken'), true);
});

test('event log: a denial is logged with its rule, without the path', () => {
  const data = mkdtempSync(path.join(tmpdir(), 'af-guard-'));
  const stdin = JSON.stringify({ session_id: 's', cwd: '/fixtures/project-a', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat .env' } });
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', env: { ...process.env, AF_DATA_DIR: data, HC_TERMINAL_ID: '' } });
  assert.equal(r.status, 0, r.stderr);
  const line = readFileSync(path.join(data, 'metrics', 'events.jsonl'), 'utf8').trim();
  const ev = JSON.parse(line);
  assert.deepEqual([ev.plugin, ev.hook, ev.kind, ev.rule, ev.tool], ['af-controls', 'guard', 'deny', 'secrets-bash', 'Bash']);
  assert.ok(!line.includes('.env'));
});
