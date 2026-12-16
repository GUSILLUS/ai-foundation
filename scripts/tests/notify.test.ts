import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEDUPE_MS, WSL_POWERSHELL, commandsFor, isWsl, notify, titleFor, toastScript, xmlSafe, type Command, type Notice } from '../../shared/notify.ts';

// Synthetic data only; spawn is always stubbed — no real toast in tests.

function sandbox(config?: unknown): NodeJS.ProcessEnv {
  const dir = mkdtempSync(path.join(tmpdir(), 'af-notify-'));
  if (config !== undefined) {
    mkdirSync(path.join(dir, 'data', 'config'), { recursive: true });
    writeFileSync(path.join(dir, 'data', 'config', 'harness.json'), JSON.stringify(config));
  }
  return { AF_DATA_DIR: path.join(dir, 'data'), CLAUDE_PLUGIN_DATA: path.join(dir, 'plugin-data'), PATH: '/usr/bin' };
}

const ON = { notify: { enabled: true } };
const notice: Notice = { group: 'attention', event: 'needs permission', body: 'Claude needs your permission to continue.', session: 's1', cwd: '/work/my-repo' };
const decode = (c: Command) => Buffer.from(c.args[c.args.indexOf('-EncodedCommand') + 1]!, 'base64').toString('utf16le');

function run(n: Notice, env: NodeJS.ProcessEnv, extra: { platform?: NodeJS.Platform; now?: number; files?: string[]; start?: (c: Command) => void } = {}) {
  const started: Command[] = [];
  const files = new Set(extra.files ?? ['/usr/bin/notify-send']);
  const result = notify(n, {
    env,
    platform: extra.platform ?? 'linux',
    now: extra.now ?? 1_000_000,
    readText: () => 'Linux version 6.6 (gcc)',
    exists: (f) => files.has(f),
    start: extra.start ?? ((c) => started.push(c)),
  });
  return { result, started };
}

describe('config gates', () => {
  test('disabled by default → nothing spawned', () => {
    const r = run(notice, sandbox());
    assert.equal(r.result, 'disabled');
    assert.equal(r.started.length, 0);
  });

  test('a group switched off → nothing spawned; stop is off unless asked', () => {
    assert.equal(run(notice, sandbox({ notify: { enabled: true, events: { attention: false } } })).result, 'disabled');
    assert.equal(run({ ...notice, group: 'stop', event: 'turn finished' }, sandbox(ON)).result, 'disabled');
    assert.equal(run({ ...notice, group: 'stop', event: 'turn finished' }, sandbox({ notify: { enabled: true, events: { stop: true } } })).result, 'sent');
  });
});

describe('platform commands', () => {
  test('WSL by WSL_DISTRO_NAME or /proc/version', () => {
    assert.equal(isWsl({ WSL_DISTRO_NAME: 'Ubuntu' }, 'linux', () => undefined), true);
    assert.equal(isWsl({}, 'linux', () => 'Linux version 6.6.87.2-microsoft-standard-WSL2'), true);
    assert.equal(isWsl({}, 'linux', () => 'Linux version 6.6 (gcc)'), false);
    assert.equal(isWsl({ WSL_DISTRO_NAME: 'Ubuntu' }, 'darwin', () => undefined), false);
  });

  test('WSL: powershell.exe from PATH first, then the absolute Windows path; toast with sound', () => {
    const env = { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin:/mnt/c/WINDOWS/System32/WindowsPowerShell/v1.0' };
    const onPath = '/mnt/c/WINDOWS/System32/WindowsPowerShell/v1.0/powershell.exe';
    const a = commandsFor('t', 'b', true, { env, platform: 'linux', exists: (f) => f === onPath });
    assert.equal(a.length, 1);
    assert.equal(a[0]!.cmd, onPath);
    assert.match(decode(a[0]!), /<audio silent="true"\/>/);
    assert.match(decode(a[0]!), /Media\.SoundPlayer/);
    const b = commandsFor('t', 'b', true, { env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin' }, platform: 'linux', exists: (f) => f === WSL_POWERSHELL });
    assert.equal(b[0]!.cmd, WSL_POWERSHELL);
    assert.deepEqual(commandsFor('t', 'b', true, { env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin' }, platform: 'linux', exists: () => false }), []);
  });

  test('native Windows: powershell.exe, falling back to SystemRoot', () => {
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const c = commandsFor('t', 'b', false, { env: { PATH: 'C:\\nothing', SystemRoot: 'C:\\Windows' }, platform: 'win32', exists: (f) => f === ps });
    assert.equal(c[0]!.cmd, ps);
    assert.match(decode(c[0]!), /<audio silent="true"\/>/);
    assert.doesNotMatch(decode(c[0]!), /SoundPlayer/);
  });

  test('Windows sound: silent toast first, then the notify wav in try/catch, only if the file exists', () => {
    const script = toastScript('t', 'b', true);
    const lines = script.split('\n');
    const show = lines.findIndex((l) => l.includes('.Show($t)'));
    const play = lines.findIndex((l) => l.includes('Media.SoundPlayer'));
    assert.ok(show >= 0 && play > show, 'sound after the toast');
    assert.match(lines[play]!, /^try \{ .*Join-Path \$env:SystemRoot 'Media\\Windows Notify System Generic\.wav'.*Test-Path -LiteralPath \$w.*PlaySync\(\).*\} catch \{ \}$/);
    assert.doesNotMatch(script, /ms-winsoundevent/);
    assert.doesNotMatch(toastScript('t', 'b', false), /SoundPlayer/);
  });

  test('macOS: osascript with title and body as argv, sound only when asked', () => {
    const [c] = commandsFor('repo: x', 'say "hi"', true, { env: {}, platform: 'darwin' });
    assert.equal(c!.cmd, 'osascript');
    assert.deepEqual(c!.args.slice(-2), ['repo: x', 'say "hi"']);
    assert.match(c!.args.join(' '), /sound name "Glass"/);
    assert.doesNotMatch(commandsFor('t', 'b', false, { env: {}, platform: 'darwin' })[0]!.args.join(' '), /sound name/);
  });

  test('Linux: notify-send and paplay when present; canberra as fallback; nothing → empty', () => {
    const env = { PATH: '/usr/bin' };
    const all = new Set(['/usr/bin/notify-send', '/usr/bin/paplay', '/usr/share/sounds/freedesktop/stereo/complete.oga', '/usr/bin/canberra-gtk-play']);
    const a = commandsFor('t', 'b', true, { env, platform: 'linux', readText: () => '', exists: (f) => all.has(f) });
    assert.deepEqual(a.map((c) => path.basename(c.cmd)), ['notify-send', 'paplay']);
    const b = commandsFor('t', 'b', true, { env, platform: 'linux', readText: () => '', exists: (f) => f.endsWith('canberra-gtk-play') });
    assert.deepEqual(b.map((c) => path.basename(c.cmd)), ['canberra-gtk-play']);
    assert.deepEqual(commandsFor('t', 'b', true, { env, platform: 'linux', readText: () => '', exists: () => false }), []);
    assert.deepEqual(a[0]!.args, ['--app-name=Claude Code', '--', 't', 'b'], 'a title starting with - is not an option');
    const quiet = commandsFor('t', 'b', false, { env, platform: 'linux', readText: () => '', exists: (f) => all.has(f) });
    assert.deepEqual(quiet.map((c) => path.basename(c.cmd)), ['notify-send']);
  });

  test('inside herdr: toast without our sound', () => {
    for (const marker of [{ HC_TERMINAL_ID: 't1' }, { HERDR_ENV: '1' }]) {
      const env = { ...sandbox(ON), ...marker, WSL_DISTRO_NAME: 'Ubuntu' };
      const r = run(notice, env, { files: [WSL_POWERSHELL] });
      assert.equal(r.result, 'sent');
      assert.match(decode(r.started[0]!), /<audio silent="true"\/>/);
      assert.doesNotMatch(decode(r.started[0]!), /SoundPlayer/);
    }
  });

  test('missing tool → unavailable, nothing spawned', () => {
    const r = run(notice, sandbox(ON), { files: [] });
    assert.equal(r.result, 'unavailable');
    assert.equal(r.started.length, 0);
  });
});

describe('text', () => {
  test('title: project folder basename and the event', () => {
    assert.equal(titleFor(notice), 'my-repo: needs permission');
    assert.equal(titleFor({ ...notice, cwd: undefined }), 'Claude Code: needs permission');
  });

  test('toast text cannot break out of the XML or the PowerShell string', () => {
    assert.equal(xmlSafe("a'b<c>&$`\u2019"), 'a&#39;b&#60;c&#62;&#38;&#36;&#96;&#8217;');
    const script = toastScript("x'); Remove-Item C:\\ #", 'b', true);
    const loadLine = script.split('\n').find((l) => l.startsWith('$x.LoadXml'))!;
    assert.equal(loadLine.split("'").length, 3, 'exactly one pair of quotes on the LoadXml line');
  });
});

describe('dedupe and failure', () => {
  test('same event + session within 60 s → one notification; after 60 s or another session → again', () => {
    const env = sandbox(ON);
    assert.equal(run(notice, env, { now: Date.now() }).result, 'sent');
    assert.equal(run(notice, env, { now: Date.now() + 1 }).result, 'duplicate');
    assert.equal(run({ ...notice, session: 's2' }, env).result, 'sent');
    assert.equal(run({ ...notice, event: 'waiting for input' }, env).result, 'sent');
    assert.equal(run(notice, env, { now: Date.now() + DEDUPE_MS + 1 }).result, 'sent');
  });

  test('a spawn that throws → failed, never thrown; child env has no herdr identity', () => {
    const env = { ...sandbox(ON), HC_TERMINAL_ID: 't1', HC_SCOPE: 'x' };
    assert.equal(run(notice, env, { start: () => { throw new Error('ENOENT'); } }).result, 'failed');
    let childEnv: NodeJS.ProcessEnv = {};
    notify({ ...notice, session: 's9' }, { env, platform: 'linux', readText: () => '', exists: (f) => f === '/usr/bin/notify-send', start: (_c, e) => { childEnv = e; } });
    assert.equal(childEnv.HC_TERMINAL_ID, undefined);
    assert.equal(childEnv.HC_SCOPE, undefined);
  });
});
