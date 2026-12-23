/**
 * On Windows every spelling of a path is that path: any letter case, and Git Bash `/c/…` as `C:/…`.
 * Windows paths are injected (a drive letter in home or cwd), so these run on every OS.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseGitCommit } from '../lib/guard/review-gate.ts';
import { makeCall, managedConfig, secretsBash, secretsFile, worktreeScope, type Rule } from '../lib/guard/rules.ts';
import { pathContext, resolvePath, secretKind } from '../lib/guard/paths.ts';

const env = {
  HOME: 'C:\\Users\\u',
  AF_DATA_DIR: 'C:\\Users\\u\\data',
  TMPDIR: 'C:\\Scratch',
  HC_TERMINAL_ID: 't1',
};
const WT = 'C:\\Users\\u\\.herdr\\worktrees\\app\\feat-x';

const ruleOf = (rule: Rule, tool: string, input: Record<string, unknown>, cwd = 'C:\\repo') => {
  const r = rule(makeCall(tool, input, cwd, env));
  return r && 'rule' in r ? r.rule : null;
};

/** The same file, spelled four ways. */
const spellings = (rest: string) => [`C:/Users/u/${rest}`, `C:/users/U/${rest.toUpperCase()}`, `/c/Users/u/${rest}`, `/C/USERS/u/${rest}`];

describe('windows: secret files', () => {
  const ctx = pathContext('C:\\repo', env);
  const cases: Array<[string, string]> = [
    ['.aws/credentials', 'credentials file'],
    ['.gnupg/pubring.kbx', 'credentials file'],
    ['.config/ai-foundation/secrets/db', 'AI Foundation secrets folder'],
    ['data/accounts/work', 'Claude account token file'],
  ];
  for (const [rest, kind] of cases) {
    test(rest, () => {
      for (const p of spellings(rest)) assert.equal(secretKind(resolvePath(p, ctx), ctx), kind, p);
    });
  }

  test('a token file named in the config', () => {
    const withToken = { ...ctx, accountTokens: { dir: 'c:/Users/u/data/accounts', files: [resolvePath('/c/Keys/Work.tok', ctx)] } };
    for (const p of ['C:\\keys\\work.TOK', '/c/Keys/Work.tok']) assert.equal(secretKind(resolvePath(p, withToken), withToken), 'Claude account token file', p);
  });

  test('a home in /c/ form is the same home', () => {
    const c = pathContext('C:\\repo', { ...env, HOME: '/c/Users/u' });
    assert.equal(secretKind(resolvePath('C:\\Users\\u\\.npmrc', c), c), 'credentials file');
  });

  test('through the Read and Bash rules', () => {
    assert.equal(ruleOf(secretsFile, 'Read', { file_path: 'c:\\USERS\\u\\.Kube\\Config' }), 'secrets-file');
    assert.equal(ruleOf(secretsBash, 'Bash', { command: 'cat /c/users/u/.aws/credentials' }), 'secrets-bash');
  });
});

describe('windows: protected config', () => {
  const locked = ['.claude/hooks/x.js', '.claude/plugins/cache/m/p/hooks.json', 'data/config/harness.json'];
  for (const rest of locked) {
    test(rest, () => {
      for (const p of spellings(rest)) assert.equal(ruleOf(managedConfig, 'Write', { file_path: p, content: 'x' }), 'managed-config', p);
    });
  }
  test('settings, .claude.json and .mcp.json are checked by key', () => {
    const hooks = JSON.stringify({ hooks: { Stop: [] } });
    const servers = JSON.stringify({ mcpServers: { x: {} } });
    for (const p of spellings('.claude/settings.json')) assert.equal(ruleOf(managedConfig, 'Write', { file_path: p, content: hooks }), 'managed-config', p);
    for (const p of spellings('.claude.json')) assert.equal(ruleOf(managedConfig, 'Write', { file_path: p, content: servers }), 'managed-config', p);
    assert.equal(ruleOf(managedConfig, 'Write', { file_path: 'C:/repo/.MCP.JSON', content: servers }), 'managed-config');
    assert.equal(ruleOf(managedConfig, 'Write', { file_path: 'C:/repo/.Claude/Settings.Local.json', content: hooks }), 'managed-config');
  });
});

describe('windows: worktree-scope', () => {
  const write = (file: string, cwd = WT) => ruleOf(worktreeScope, 'Write', { file_path: file }, cwd);

  test('the worktree, scratch and handoff folders are allowed under any spelling', () => {
    for (const p of spellings('.herdr/worktrees/app/feat-x/a.ts')) assert.equal(write(p), null, p);
    for (const p of spellings('.claude/projects/p/memory/m.md')) assert.equal(write(p), null, p);
    for (const p of spellings('data/projects/c/p/handoff/h.md')) assert.equal(write(p), null, p);
    assert.equal(write('/c/scratch/x'), null);
  });

  test('the rule still applies when the session folder is spelled differently', () => {
    assert.equal(write('C:/repo/x', WT.toUpperCase()), 'worktree-scope');
    assert.equal(write('C:/repo/x', '/c/Users/u/.herdr/worktrees/app/feat-x'), 'worktree-scope');
  });

  test('what is outside stays outside', () => {
    for (const p of [...spellings('.herdr/worktrees/app/other/a.ts'), ...spellings('data/projects.json'), '/c/scratchy/x', '/d/scratch/x']) {
      assert.equal(write(p), 'worktree-scope', p);
    }
  });
});

describe('windows: review gate', () => {
  test('git -C takes the /c/ form', () => {
    for (const dir of ['/c/repo', 'C:/repo', 'C:\\repo']) {
      assert.equal(parseGitCommit(['git', '-C', dir, 'commit'], 'C:\\work')?.dir, 'C:\\repo', dir);
    }
    assert.equal(parseGitCommit(['git', '-C', '/c/repo', '-C', 'sub', 'commit'], 'C:\\work')?.dir, 'C:\\repo\\sub');
  });
});

describe('posix is unchanged', () => {
  const ctx = { cwd: '/w/app', home: '/h' };
  test('case matters', () => {
    assert.equal(secretKind('/h/.aws/credentials', ctx), 'credentials file');
    assert.equal(secretKind('/H/.aws/credentials', ctx), null);
    assert.equal(secretKind('/h/.AWS/credentials', ctx), null);
    assert.equal(secretKind('/h/.GnuPG/x', ctx), null);
  });
  test('/c/ is an ordinary folder', () => {
    assert.equal(resolvePath('/c/Users/u', ctx), '/c/Users/u');
    assert.equal(parseGitCommit(['git', '-C', '/c/repo', 'commit'], '/w')?.dir, path.resolve('/w', '/c/repo'));
  });
});
