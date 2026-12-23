import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { missingTwins, readCases, runCase } from '../../../scripts/lib/hook-cases.ts';
import { applyEdits, changesGrants, makeCall, matchesPrefix, worktreeScope } from '../lib/guard/rules.ts';
import { norm, resolvePath, secretKind } from '../lib/guard/paths.ts';
import { allCommands, commandWords, pathCandidates, redirectTargets, splitSegments, stripHeredocs } from '../lib/guard/shell.ts';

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
    assert.deepEqual(pathCandidates(['grep', '--exclude=.env', '-r', 'x', '.']), ['.']);
    assert.deepEqual(pathCandidates(['jq', '.a', 'f.json']), ['f.json']);
    assert.deepEqual(pathCandidates(['cmd', 'OUT=.env', '<in.txt']), ['.env', 'in.txt']);
  });
  test('grep family: the pattern is not a path, files and includes are', () => {
    assert.deepEqual(pathCandidates(['grep', '\\.env', 'CHANGELOG.md']), ['CHANGELOG.md']);
    assert.deepEqual(pathCandidates(['grep', '-n', '-A', '3', '.env', 'a.ts']), ['a.ts']);
    assert.deepEqual(pathCandidates(['grep', '-rne', '.env', 'src', '.env']), ['src', '.env']);
    assert.deepEqual(pathCandidates(['grep', '-e.env', 'f']), ['f']);
    assert.deepEqual(pathCandidates(['grep', 'x', '-e', 'y', 'f']), ['x', 'f']);
    assert.deepEqual(pathCandidates(['grep', '--regexp', '.env', '--', '-f']), ['-f']);
    assert.deepEqual(pathCandidates(['grep', '-f', 'pats.txt', 'f']), ['pats.txt', 'f']);
    assert.deepEqual(pathCandidates(['grep', '-r', 'x', '--include', '.env', '--exclude=.env.local', '.']), ['.env', '.']);
    assert.deepEqual(pathCandidates(['grep', 'x', '<', '.env']), ['.env']);
    assert.deepEqual(pathCandidates(['rg', '-g', '!.env', '-g', '*.ts', '.env', 'src']), ['*.ts', 'src']);
    assert.deepEqual(pathCandidates(['rg', '--files', 'src']), ['src']);
    assert.deepEqual(pathCandidates(['ag', '-G', '.env', 'TOKEN']), ['.env']);
    assert.deepEqual(pathCandidates(['/usr/bin/egrep', '.env', 'f']), ['f']);
    assert.deepEqual(pathCandidates(['git', '-C', 'repo', 'grep', '-n', '.env', '--', 'src']), ['src']);
    assert.deepEqual(pathCandidates(['git', 'log', '.env']), ['log', '.env']);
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

test('worktree-scope: Windows path forms', () => {
  const home = 'C:\\Users\\u';
  const env = { HOME: home, HC_TERMINAL_ID: 't1', AF_DATA_DIR: path.win32.join(home, 'data') };
  const wt = path.win32.join(home, '.herdr', 'worktrees', 'app', 'feat-x');
  const rule = (file: string) => {
    const r = worktreeScope(makeCall('Write', { file_path: file }, wt, env));
    return r && 'rule' in r ? r.rule : null;
  };
  assert.equal(rule(path.win32.join(home, 'data', 'projects.json')), 'worktree-scope');
  assert.equal(rule(path.win32.join(home, 'app', 'src', 'x.ts')), 'worktree-scope');
  assert.equal(rule(path.win32.join(wt, 'src', 'x.ts')), null);
});

test('changesGrants: settings', () => {
  const before = { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000', OTHER: 'x' }, permissions: { allow: ['Bash(ls)'], deny: ['Bash(npm publish*)', 'Read(x)'] }, model: 'a' };
  const t = JSON.stringify(before);
  const ch = (after: object | string) => changesGrants('settings', t, typeof after === 'string' ? after : JSON.stringify(after));
  assert.equal(ch({ ...before, model: 'b' }), false, 'other keys are free');
  assert.equal(ch({ ...before, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' } }), false, 'other env keys are free');
  assert.equal(ch({ ...before, permissions: { ...before.permissions, deny: [...before.permissions.deny, 'Read(y)'] } }), false, 'a deny rule may be added');
  assert.equal(ch({ ...before, permissions: { ...before.permissions, deny: ['Read(x)'] } }), true, 'a deny rule may not be removed');
  assert.equal(ch({ ...before, permissions: { ...before.permissions, allow: ['Bash(ls)', 'Bash(*)'] } }), true, 'allow may not grow');
  assert.equal(ch({ ...before, permissions: { ...before.permissions, defaultMode: 'bypassPermissions' } }), true);
  assert.equal(ch({ ...before, disableAllHooks: true }), true);
  assert.equal(ch({ ...before, hooks: { Stop: [] } }), true);
  assert.equal(ch({ ...before, enabledPlugins: { 'af-controls@ai-foundation': false } }), true);
  assert.equal(ch({ ...before, cleanupPeriodDays: 30 }), true);
  assert.equal(ch('{ broken'), true);
});

test('changesGrants: MCP servers', () => {
  assert.equal(changesGrants('mcp', '{"mcpServers":{}}', '{"mcpServers":{"x":{"command":"node"}}}'), true);
  assert.equal(changesGrants('claude-json', '{"projects":{"/a":{"x":1}}}', '{"projects":{"/a":{"x":2}}}'), false);
  assert.equal(changesGrants('claude-json', '{"projects":{"/a":{}}}', '{"projects":{"/a":{"mcpServers":{"x":{}}}}}'), true);
});

test('applyEdits', () => {
  assert.equal(applyEdits('{"a":1,"a2":1}', [{ old_string: '1', new_string: '2' }]), '{"a":2,"a2":1}');
  assert.equal(applyEdits('{"a":1,"a2":1}', [{ old_string: '1', new_string: '2', replace_all: true }]), '{"a":2,"a2":2}');
  assert.equal(applyEdits('{}', [{ old_string: 'nope', new_string: 'x' }]), undefined);
  assert.equal(applyEdits('', [{ old_string: '', new_string: '{}' }]), '{}');
});

test('matchesPrefix: flags anywhere, positional words as a run', () => {
  assert.equal(matchesPrefix(['aws', '--profile', 'p', 'secretsmanager', 'get-secret-value', '--secret-id', 'x'], ['aws', 'secretsmanager', 'get-secret-value']), true);
  assert.equal(matchesPrefix(['gpg', '--batch', '-d', 'f.gpg'], ['gpg', '-d']), true);
  assert.equal(matchesPrefix(['gpg', '--list-keys'], ['gpg', '-d']), false);
  assert.equal(matchesPrefix(['/usr/bin/pass', 'email/x'], ['pass']), true);
  assert.equal(matchesPrefix(['op', 'item', 'list'], ['op', 'item', 'get']), false);
});

test('allCommands: sh -c and eval scripts are read too', () => {
  assert.deepEqual(allCommands('bash -lc "cat .env && ls"'), [['bash', '-lc', 'cat .env && ls'], ['cat', '.env'], ['ls']]);
  assert.deepEqual(allCommands("eval 'pass show x'"), [['eval', 'pass show x'], ['pass', 'show', 'x']]);
  assert.deepEqual(allCommands('bash script.sh'), [['bash', 'script.sh']]);
});

test('redirectTargets', () => {
  assert.deepEqual(redirectTargets(['echo', 'x', '>', 'a.json']), ['a.json']);
  assert.deepEqual(redirectTargets(['echo', 'x', '>>b']), ['b']);
  assert.deepEqual(redirectTargets(['cmd', '2>&1']), []);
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

test('event log: a skipped check is logged with the guard rule that could not decide', () => {
  const data = mkdtempSync(path.join(tmpdir(), 'af-guard-'));
  mkdirSync(path.join(data, 'config'), { recursive: true });
  writeFileSync(path.join(data, 'config', 'harness.json'), JSON.stringify({ guard: { agentInHerdr: true } }));
  const stdin = JSON.stringify({ session_id: 's', cwd: '/fixtures/project-a', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt: 'x' } });
  // No `hc` on PATH: the terminal cannot be read.
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', env: { ...process.env, AF_DATA_DIR: data, HC_TERMINAL_ID: 't1', PATH: data } });
  assert.equal(r.status, 0, r.stderr);
  const ev = JSON.parse(readFileSync(path.join(data, 'metrics', 'events.jsonl'), 'utf8').trim());
  assert.deepEqual([ev.kind, ev.rule], ['degraded', 'agent-in-herdr']);
  rmSync(data, { recursive: true, force: true });
});
