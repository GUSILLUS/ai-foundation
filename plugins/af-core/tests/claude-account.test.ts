import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findClaude, launchEnv, mainCheckout, matchFolder, SHIM_MARKER, TOKEN_VAR } from '../scripts/claude-account.ts';
import { checkLauncher, checkToken, formatLauncher, installLauncher, shimText } from '../lib/launcher.ts';

const posix = process.platform !== 'win32';
const FAKE = 'fake-oauth-fake-token-for-tests-0000';
const INHERITED = 'fake-oauth-inherited-fake-1111';
// The canonical path, as git prints it: on Windows the temp folder can be an 8.3 short path, which only `.native` expands.
const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'af-account-')));
after(() => rmSync(root, { recursive: true, force: true }));

const home = path.join(root, 'home');
const data = path.join(root, 'data');
const stubDir = path.join(root, 'stub');
for (const d of [path.join(home, 'pet', 'app', 'deep'), path.join(home, 'petx'), path.join(home, 'work'), path.join(data, 'config'), path.join(data, 'accounts'), stubDir]) mkdirSync(d, { recursive: true });
const tokenFile = path.join(data, 'accounts', 'personal.token');
writeFileSync(tokenFile, `${FAKE}\n`, { mode: 0o600 });
const map = (accounts: unknown) => writeFileSync(path.join(data, 'config', 'harness.json'), JSON.stringify({ accounts }));
const MAP = { tokens: { personal: tokenFile, other: path.join(data, 'accounts', 'other.token') }, folders: { '~/pet': 'personal', '~/pet/app/deep': 'other' } };
writeFileSync(path.join(data, 'accounts', 'other.token'), 'fake-oauth-other-fake-2222\n', { mode: 0o600 });

// The fake real claude: says which token it got without printing it, echoes args and stdin, exits with $STUB_EXIT.
writeFileSync(
  path.join(stubDir, 'claude'),
  `#!/bin/sh
case "\${${TOKEN_VAR}-unset}" in unset) t=unset ;; "$WANT") t=match ;; *) t=other ;; esac
echo "token=$t pid=$$ args=$*"
read line && echo "stdin=$line"
echo "to-stderr" >&2
exit "\${STUB_EXIT:-0}"
`,
);
chmodSync(path.join(stubDir, 'claude'), 0o755);

// Only what the shim needs: the real folders of `node` and `dirname` may hold a real `claude` too (a global npm install puts it next to `node`).
const toolDir = path.join(root, 'tools');
mkdirSync(toolDir);
if (posix) {
  symlinkSync(process.execPath, path.join(toolDir, 'node'));
  symlinkSync(['/usr/bin/dirname', '/bin/dirname'].find((f) => existsSync(f))!, path.join(toolDir, 'dirname'));
}

const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  PATH: [path.join(data, 'launcher'), toolDir, stubDir].join(path.delimiter),
  HOME: home,
  AF_DATA_DIR: data,
  ...extra,
});

function run(cwd: string, extra: NodeJS.ProcessEnv = {}, args: string[] = ['-p', 'hi there'], input = 'from-stdin\n') {
  const r = spawnSync(path.join(data, 'launcher', 'claude'), args, { cwd, env: env(extra), input, encoding: 'utf8' });
  const all = `${r.stdout}${r.stderr}`;
  for (const secret of [FAKE, INHERITED, 'other-fake']) assert.ok(!all.includes(secret), `token leaked in output: ${all}`);
  return r;
}

describe('folder match', () => {
  const folders = { '~/pet': 'personal', '~/pet/app': 'work-pet' };
  test('longest prefix wins; path boundaries respected', () => {
    assert.equal(matchFolder(path.join(home, 'pet', 'x'), folders, home)?.account, 'personal');
    assert.equal(matchFolder(path.join(home, 'pet', 'app', 'deep'), folders, home)?.account, 'work-pet');
    assert.equal(matchFolder(path.join(home, 'pet'), folders, home)?.account, 'personal');
    assert.equal(matchFolder(path.join(home, 'petx'), folders, home), undefined);
    assert.equal(matchFolder(path.join(home, 'work'), folders, home), undefined);
  });
  test('a trailing slash in a rule changes nothing', () => {
    assert.equal(matchFolder(path.join(home, 'pet', 'x'), { '~/pet/': 'personal' }, home)?.account, 'personal');
    assert.equal(matchFolder(path.join(home, 'petx'), { '~/pet/': 'personal' }, home), undefined);
  });
  test('a rule through a symlink matches the real start folder', { skip: !posix }, () => {
    const link = path.join(root, 'link-to-pet');
    symlinkSync(path.join(home, 'pet'), link);
    assert.equal(matchFolder(path.join(home, 'pet', 'app'), { [link]: 'personal' }, home)?.account, 'personal');
  });
});

describe('launch environment', () => {
  test('match → token set; no match → inherited token removed; note never holds the token', () => {
    map(MAP);
    const a = launchEnv(path.join(home, 'pet', 'app'), { AF_DATA_DIR: data }, home);
    assert.equal(a.env[TOKEN_VAR], FAKE);
    assert.equal(a.note, undefined);
    const b = launchEnv(path.join(home, 'work'), { AF_DATA_DIR: data, [TOKEN_VAR]: INHERITED }, home);
    assert.equal(TOKEN_VAR in b.env, false);
  });
  test('missing or broken map → environment unchanged, one note', () => {
    const inherited = { AF_DATA_DIR: data, [TOKEN_VAR]: INHERITED };
    writeFileSync(path.join(data, 'config', 'harness.json'), '{ broken');
    const r = launchEnv(path.join(home, 'work'), inherited, home);
    assert.equal(r.env[TOKEN_VAR], INHERITED);
    assert.match(r.note!, /unreadable .*harness\.json/);
    writeFileSync(path.join(data, 'config', 'harness.json'), '{}');
    const n = launchEnv(path.join(home, 'work'), inherited, home);
    assert.equal(n.env[TOKEN_VAR], INHERITED);
    assert.match(n.note!, /no "accounts" key/);
    rmSync(path.join(data, 'config', 'harness.json'));
    const m = launchEnv(path.join(home, 'pet'), inherited, home);
    assert.equal(m.env[TOKEN_VAR], INHERITED);
    assert.match(m.note!, /no .*harness\.json/);
    map(MAP);
  });
  describe('matched folder whose token cannot be used → inherited token removed, note names the stored login', () => {
    const inherited = { AF_DATA_DIR: data, [TOKEN_VAR]: INHERITED };
    const cases: [string, () => void, RegExp][] = [
      ['token entry missing', () => map({ tokens: {}, folders: { '~/pet': 'ghost' } }), /"ghost", which has no token file/],
      ['token file missing', () => map({ tokens: { personal: path.join(data, 'accounts', 'nope.token') }, folders: { '~/pet': 'personal' } }), /account "personal": token file .*nope\.token is missing/],
      ['token file unreadable', () => map({ tokens: { personal: path.join(data, 'accounts') }, folders: { '~/pet': 'personal' } }), /account "personal": token file .*accounts is unreadable/],
      ['token file empty', () => {
        writeFileSync(path.join(data, 'accounts', 'empty.token'), '\n');
        map({ tokens: { personal: path.join(data, 'accounts', 'empty.token') }, folders: { '~/pet': 'personal' } });
      }, /account "personal": token file .*empty\.token is empty/],
    ];
    for (const [name, setup, note] of cases) {
      test(name, () => {
        setup();
        const r = launchEnv(path.join(home, 'pet'), inherited, home);
        assert.equal(TOKEN_VAR in r.env, false);
        assert.match(r.note!, note);
        assert.match(r.note!, /stored login/);
        assert.ok(!r.note!.includes(INHERITED));
        map(MAP);
      });
    }
  });
});

describe('linked git worktree outside the mapped folder', () => {
  // Main repo inside ~/pet; its worktree elsewhere (as herdr puts workers under ~/.herdr/worktrees/).
  const repo = path.join(home, 'pet', 'repo');
  const wt = path.join(home, '.herdr', 'worktrees', 'repo', 'feat-x');
  mkdirSync(path.join(repo, '.git', 'worktrees', 'feat-x'), { recursive: true });
  mkdirSync(path.join(wt, 'src'), { recursive: true });
  writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'feat-x')}\n`);
  const plain = path.join(home, 'work', 'plain');
  mkdirSync(path.join(plain, '.git'), { recursive: true });

  test('mainCheckout: worktree file → main; nested folder walks up; plain repo and no repo → none', () => {
    assert.equal(mainCheckout(wt), repo);
    assert.equal(mainCheckout(path.join(wt, 'src')), repo);
    assert.equal(mainCheckout(repo), undefined);
    assert.equal(mainCheckout(plain), undefined);
    assert.equal(mainCheckout(path.join(home, 'petx')), undefined);
  });
  test('a relative gitdir resolves from the worktree; a submodule gitdir is not a worktree', () => {
    const rel = path.join(home, '.herdr', 'worktrees', 'repo', 'feat-rel');
    mkdirSync(rel, { recursive: true });
    writeFileSync(path.join(rel, '.git'), `gitdir: ${path.relative(rel, path.join(repo, '.git', 'worktrees', 'feat-rel'))}\n`);
    assert.equal(mainCheckout(rel), repo);
    const sub = path.join(home, 'work', 'sub');
    mkdirSync(sub, { recursive: true });
    writeFileSync(path.join(sub, '.git'), `gitdir: ${path.join(home, 'work', '.git', 'modules', 'sub')}\n`);
    assert.equal(mainCheckout(sub), undefined);
  });
  test('worktree of a mapped repo → that account\'s token; plain unmapped repo → inherited token removed', () => {
    map(MAP);
    const a = launchEnv(path.join(wt, 'src'), { AF_DATA_DIR: data, [TOKEN_VAR]: INHERITED }, home);
    assert.equal(a.env[TOKEN_VAR], FAKE);
    const b = launchEnv(plain, { AF_DATA_DIR: data, [TOKEN_VAR]: INHERITED }, home);
    assert.equal(TOKEN_VAR in b.env, false);
    assert.equal(b.note, undefined);
  });
});

describe('linked worktree: main checkout first', () => {
  const workToken = path.join(data, 'accounts', 'work.token');
  writeFileSync(workToken, 'fake-oauth-work-fake-3333\n', { mode: 0o600 });
  const broad = { tokens: { personal: tokenFile, work: workToken }, folders: { '~': 'work', '~/pet': 'personal' } };
  const mk = (repoRel: string, wtRel: string, name: string) => {
    const repo = path.join(home, repoRel);
    const wt = path.join(home, wtRel);
    mkdirSync(path.join(repo, '.git', 'worktrees', name), { recursive: true });
    mkdirSync(wt, { recursive: true });
    writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', name)}\n`);
    return wt;
  };
  test('worktree under ~ (broad rule), main checkout under ~/pet → the main checkout\'s account', () => {
    map(broad);
    const wt = mk(path.join('pet', 'first-repo'), path.join('.herdr', 'worktrees', 'first-repo', 'feat-a'), 'feat-a');
    assert.equal(matchFolder(wt, broad.folders, home)?.account, 'work');
    assert.equal(launchEnv(wt, { AF_DATA_DIR: data }, home).env[TOKEN_VAR], FAKE);
    assert.equal(launchEnv(wt, { AF_DATA_DIR: data }, home).account, 'personal');
  });
  test('main checkout matches no rule → the start folder\'s own match', () => {
    map({ tokens: broad.tokens, folders: { '~/pet': 'personal' } });
    const wt = mk(path.join('elsewhere', 'repo'), path.join('pet', 'wt-in-pet'), 'wt-in-pet');
    assert.equal(launchEnv(wt, { AF_DATA_DIR: data }, home).account, 'personal');
    const wt2 = mk(path.join('elsewhere', 'repo2'), path.join('nowhere', 'wt'), 'wt');
    assert.equal(launchEnv(wt2, { AF_DATA_DIR: data, [TOKEN_VAR]: INHERITED }, home).account, undefined);
  });
  test('not a worktree → the start folder\'s own match, as before', () => {
    map(broad);
    assert.equal(launchEnv(path.join(home, 'work'), { AF_DATA_DIR: data }, home).account, 'work');
    assert.equal(launchEnv(path.join(home, 'pet', 'app'), { AF_DATA_DIR: data }, home).account, 'personal');
    map(MAP);
  });
});

describe('finding the real claude', () => {
  test('skips its own folder and any launcher shim', { skip: !posix }, () => {
    const own = path.join(root, 'own');
    const other = path.join(root, 'other-shim');
    for (const d of [own, other]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(path.join(d, 'claude'), `#!/bin/sh\n# ${SHIM_MARKER}\n`, { mode: 0o755 });
    }
    assert.equal(findClaude([own, other, stubDir].join(path.delimiter), own), path.join(stubDir, 'claude'));
    assert.equal(findClaude([own, other].join(path.delimiter), own), undefined);
  });
});

describe('launcher end to end (shim + copy, fake claude on PATH)', { skip: !posix }, () => {
  installLauncher({ AF_DATA_DIR: data });
  map(MAP);

  test('mapped folder: token from the file; args, stdin, stderr passed through; claude replaces the launcher (same pid)', () => {
    const r = run(path.join(home, 'pet', 'app'), { WANT: FAKE });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `token=match pid=${r.pid} args=-p hi there\nstdin=from-stdin\n`);
    assert.equal(r.stderr, 'to-stderr\n');
  });
  test('longest rule wins end to end', () => {
    assert.match(run(path.join(home, 'pet', 'app', 'deep'), { WANT: FAKE }).stdout, /token=other/);
  });
  test('unmapped folder: an inherited token is removed', () => {
    assert.match(run(path.join(home, 'petx'), { [TOKEN_VAR]: INHERITED, WANT: FAKE }).stdout, /token=unset/);
    assert.match(run(path.join(home, 'work'), { [TOKEN_VAR]: INHERITED }).stdout, /token=unset/);
  });
  test('linked worktree of a mapped repo, started from outside the mapped folder: token set', () => {
    const repo = path.join(home, 'pet', 'e2e-repo');
    const wt = path.join(root, 'herdr-wt', 'e2e');
    mkdirSync(path.join(repo, '.git', 'worktrees', 'e2e'), { recursive: true });
    mkdirSync(wt, { recursive: true });
    writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'e2e')}\n`);
    assert.match(run(wt, { [TOKEN_VAR]: INHERITED, WANT: FAKE }).stdout, /token=match/);
  });
  test('exit code passed through', () => {
    assert.equal(run(path.join(home, 'work'), { STUB_EXIT: '7' }).status, 7);
  });
  test('missing token file: claude starts on the stored login, one stderr line names account and file', () => {
    map({ tokens: { personal: path.join(data, 'accounts', 'gone.token') }, folders: { '~/pet': 'personal' } });
    const r = run(path.join(home, 'pet'), { [TOKEN_VAR]: INHERITED, WANT: INHERITED });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /token=unset/);
    const notes = r.stderr.split('\n').filter((l) => l.startsWith('[af-core/claude-account]'));
    assert.equal(notes.length, 1);
    assert.match(notes[0]!, /account "personal": token file .*gone\.token is missing/);
    map(MAP);
  });
  test('no real claude: exit 127 with a note', () => {
    const r = spawnSync(path.join(data, 'launcher', 'claude'), [], { cwd: home, env: { ...env(), PATH: [path.join(data, 'launcher'), toolDir].join(path.delimiter) }, encoding: 'utf8' });
    assert.equal(r.status, 127);
    assert.match(r.stderr, /real claude was not found/);
  });
});

describe('setup: install and check', { skip: !posix }, () => {
  test('install writes the shim and the copy; a second install writes nothing', () => {
    const d = path.join(root, 'data2');
    assert.deepEqual(installLauncher({ AF_DATA_DIR: d }, { nodePath: '/x/node' }).sort(), ['claude', 'claude-account.ts']);
    assert.deepEqual(installLauncher({ AF_DATA_DIR: d }, { nodePath: '/x/node' }), []);
    assert.equal(readFileSync(path.join(d, 'launcher', 'claude'), 'utf8'), shimText('/x/node'));
  });
  test('check: PATH order, map, token mode and expiry — the token is never read', () => {
    map(MAP);
    const now = Date.parse('2026-12-18T00:00:00Z');
    utimesSync(tokenFile, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
    const c = checkLauncher(env(), { home, now });
    assert.equal(c.files, 'ok');
    assert.equal(c.path, 'ok');
    assert.equal(c.realClaude, path.join(stubDir, 'claude'));
    assert.equal(c.map.status, 'ok');
    assert.deepEqual(c.tokens.map((t) => [t.account, t.status, t.mode]), [['personal', 'ok', '600'], ['other', 'ok', '600']]);
    assert.equal(c.tokens[0]!.expires, '2027-12-01');
    const after = checkLauncher({ ...env(), PATH: [stubDir, path.join(data, 'launcher')].join(path.delimiter) }, { home, now });
    assert.equal(after.path, 'after');
    assert.equal(checkLauncher({ ...env(), PATH: stubDir }, { home, now }).path, 'not-on-path');
    chmodSync(tokenFile, 0o644);
    const loose = checkLauncher(env(), { home, now });
    assert.equal(loose.tokens[0]!.status, 'mode');
    const text = formatLauncher(loose, home);
    assert.match(text, /chmod 600/);
    assert.ok(!text.includes(FAKE));
    chmodSync(tokenFile, 0o600);
  });
  test('checkToken: a missing file and an old token', () => {
    assert.equal(checkToken('x', path.join(root, 'none')).status, 'missing');
    utimesSync(tokenFile, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
    const t = checkToken('personal', tokenFile, Date.parse('2026-12-18T00:00:00Z'));
    assert.ok(t.daysLeft! < 30);
    assert.match(formatLauncher({ ...checkLauncher(env(), { home }), tokens: [t] }, home), /renew the "personal" token/);
  });
  test('setup.ts: --install-launcher and the check section', () => {
    const d = path.join(root, 'data3');
    mkdirSync(path.join(d, 'config'), { recursive: true });
    const cli = path.join(import.meta.dirname, '..', 'scripts', 'setup.ts');
    const cfg = path.join(root, 'cfg3');
    mkdirSync(cfg, { recursive: true });
    let r = spawnSync(process.execPath, [cli, '--config-dir', cfg], { env: { ...process.env, AF_DATA_DIR: d }, encoding: 'utf8' });
    assert.match(r.stdout, /account by folder \(ADR 0009\): not set up/);
    r = spawnSync(process.execPath, [cli, '--install-launcher'], { env: { ...process.env, AF_DATA_DIR: d }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Launcher written: claude-account\.ts, claude/);
    assert.match(r.stdout, /\| PATH \| not-on-path \|/);
    r = spawnSync(process.execPath, [cli, '--config-dir', cfg], { env: { ...process.env, AF_DATA_DIR: d }, encoding: 'utf8' });
    assert.match(r.stdout, /\| launcher files \| ok \|/);
  });
});
