import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { contextLevel, DEFAULTS, duration, folderName, render, thresholds, tokens, width, type Ctx } from '../scripts/statusline.ts';
import { applySettings } from '../lib/setup.ts';
import { checkStatusline, formatStatusline, statuslineCommand } from '../lib/statusline-setup.ts';
import { DEFAULT_CONFIG } from '../lib/shared/harness-config.ts';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'statusline.ts');
const root = mkdtempSync(path.join(tmpdir(), 'af-statusline-'));
after(() => rmSync(root, { recursive: true, force: true }));
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

const T = { warnTokens: 150_000, strongTokens: 230_000, worktreeDir: '~/.herdr/worktrees' };
const ctx = (extra: Partial<Ctx> = {}): Ctx => ({ now: 1_700_000_000_000, columns: 300, thresholds: T, ...extra });
// Synthetic payload shaped like the documented stdin JSON; no transcript content.
const payload = (over: Record<string, unknown> = {}) => ({
  model: { id: 'claude-x', display_name: 'Opus' },
  workspace: { current_dir: '/w/app/src', project_dir: '/w/app' },
  context_window: { total_input_tokens: 60_000, used_percentage: 20 },
  rate_limits: { five_hour: { used_percentage: 62.4, resets_at: 1_700_000_000 + 4000 }, seven_day: { used_percentage: 10, resets_at: 1_700_100_000 } },
  cost: { total_duration_ms: 780_000, total_cost_usd: 1.234, total_lines_added: 50, total_lines_removed: 10 },
  effort: { level: 'high' },
  ...over,
});

describe('defaults', () => {
  test('pinned to the shipped harness config', () => {
    assert.deepEqual(DEFAULTS, { warnTokens: DEFAULT_CONFIG.handoff.warnTokens, strongTokens: DEFAULT_CONFIG.handoff.strongTokens, worktreeDir: DEFAULT_CONFIG.worktreeDir });
  });
  test('thresholds: valid values from the file, anything else keeps the default', () => {
    assert.deepEqual(thresholds({ handoff: { warnTokens: 80_000, strongTokens: 'x' }, worktreeDir: '/wt' }), { warnTokens: 80_000, strongTokens: DEFAULTS.strongTokens, worktreeDir: '/wt' });
    assert.deepEqual(thresholds({}), DEFAULTS);
  });
});

describe('render', () => {
  test('full payload: every segment', () => {
    const line = strip(render(payload(), ctx({ git: { branch: 'feat/x', changes: 3 }, role: 'lead', account: 'personal' })));
    assert.match(line, /^\[Opus high\] 📁 src \| 🌿 feat\/x \(3\) \| 🧠 🟢█{2}▁{6} 20% 60k\/150k \| ⚡ 5h:62% ↻\S+ 📊 7d:10% \| ⏱ 13m 💰 \$1\.23 📝 \+40 \| 🧭 lead 🔑 personal$/);
  });
  test('context past the handoff thresholds says so, by tokens and not only by percent', () => {
    assert.match(strip(render(payload({ context_window: { total_input_tokens: 160_000, used_percentage: 30 } }), ctx())), /160k\/150k handoff due/);
    assert.match(strip(render(payload({ context_window: { total_input_tokens: 240_000, used_percentage: 40 } }), ctx())), /HANDOFF NOW/);
    assert.equal(contextLevel(96, 1000, T), 'crit');
    assert.equal(contextLevel(10, 160_000, T), 'mid');
    assert.equal(contextLevel(10, 100, T), 'ok');
  });
  test('empty payload and null fields degrade, never throw', () => {
    assert.equal(strip(render({}, ctx())), '[Claude] 📁 unknown | 🧠 —');
    const odd = render({ model: 5, workspace: null, context_window: { used_percentage: null, total_input_tokens: 'x' }, rate_limits: { five_hour: 'no' }, cost: [] }, ctx());
    assert.match(strip(odd), /^\[Claude\]/);
  });
  test('worker role', () => {
    assert.match(strip(render(payload(), ctx({ role: 'worker' }))), /🛠 worker/);
  });
  test('narrow terminal drops the least important segments first and keeps model, folder and context', () => {
    const wide = render(payload(), ctx({ git: { branch: 'b', changes: 0 }, role: 'lead', account: 'a' }));
    const narrow = strip(render(payload(), ctx({ columns: 70, git: { branch: 'b', changes: 0 }, role: 'lead', account: 'a' })));
    assert.ok(width(narrow) <= 66, narrow);
    assert.ok(narrow.length < strip(wide).length);
    assert.match(narrow, /\[Opus high\] 📁 src/);
    assert.match(narrow, /🧠/);
    assert.ok(!/lead/.test(narrow));
  });
  test('helpers', () => {
    assert.equal(tokens(999), '999');
    assert.equal(tokens(62_400), '62k');
    assert.equal(tokens(1_500_000), '1.5M');
    assert.equal(duration(45_000), '45s');
    assert.equal(duration(5_400_000), '1h30m');
    assert.equal(folderName(payload()), 'src');
    assert.equal(folderName({ workspace: { current_dir: '/w/app', project_dir: '/w/app' } }), 'app');
    assert.equal(folderName({ cwd: '/elsewhere/x' }), 'x');
  });
});

describe('CLI', () => {
  const run = (input: string, env: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8', env: { PATH: process.env.PATH, AF_DATA_DIR: path.join(root, 'nodata'), COLUMNS: '200', ...env } });

  test('prints one line and exits 0, with a git segment inside a repository', () => {
    const r = run(JSON.stringify(payload({ workspace: { current_dir: path.join(import.meta.dirname, '..'), project_dir: path.join(import.meta.dirname, '..') } })));
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim().split('\n').length, 1);
    assert.match(strip(r.stdout), /^\[Opus high\] 📁 af-core.*🧠/);
  });
  test('garbage, empty stdin and a broken harness.json give a fallback line and exit 0', () => {
    for (const input of ['not json', '', '[]', 'null']) {
      const r = run(input);
      assert.equal(r.status, 0, input);
      assert.match(strip(r.stdout), /^\[Claude\]/);
      assert.equal(r.stdout.trim().split('\n').length, 1);
    }
    const data = path.join(root, 'bad');
    mkdirSync(path.join(data, 'config'), { recursive: true });
    writeFileSync(path.join(data, 'config', 'harness.json'), '{ broken');
    const r = run(JSON.stringify(payload()), { AF_DATA_DIR: data });
    assert.equal(r.status, 0);
    assert.match(strip(r.stdout), /60k\/150k/);
  });
  test('thresholds and role come from harness.json and the herdr env; a launcher token shows only its account name', () => {
    const data = path.join(root, 'cfg');
    const home = path.join(root, 'home');
    const wt = path.join(home, 'wt', 'repo', 'feat-x');
    mkdirSync(wt, { recursive: true });
    mkdirSync(path.join(data, 'config'), { recursive: true });
    const SENTINEL = 'zz-sentinel-token-0000';
    writeFileSync(path.join(data, 'config', 'harness.json'), JSON.stringify({ worktreeDir: path.join(home, 'wt'), handoff: { warnTokens: 50_000 }, accounts: { tokens: { p: path.join(data, 'p.token') }, folders: { [wt]: 'p' } } }));
    const input = JSON.stringify(payload({ workspace: { current_dir: wt, project_dir: wt } }));
    const r = run(input, { AF_DATA_DIR: data, HC_TERMINAL_ID: 't1', HOME: home, CLAUDE_CODE_OAUTH_TOKEN: SENTINEL });
    const line = strip(r.stdout);
    assert.match(line, /60k\/50k handoff due/);
    assert.match(line, /🛠 worker 🔑 p/);
    assert.ok(!r.stdout.includes(SENTINEL) && !r.stderr.includes(SENTINEL));
    // A lead runs in the main checkout, outside the worktree folder.
    const leadInput = JSON.stringify(payload({ workspace: { current_dir: home, project_dir: home } }));
    const lead = strip(run(leadInput, { AF_DATA_DIR: data, HC_TERMINAL_ID: 't1', HOME: home }).stdout);
    assert.match(lead, /🧭 lead/);
    assert.ok(!/🔑/.test(lead));
    assert.ok(!/🧭|🛠/.test(strip(run(input, { AF_DATA_DIR: data, HOME: home }).stdout)));
  });
  test('fast: a typical run stays well under the hook latency budget on this machine', () => {
    const input = JSON.stringify(payload());
    const times: number[] = [];
    for (let i = 0; i < 9; i++) {
      const s = process.hrtime.bigint();
      run(input);
      times.push(Number(process.hrtime.bigint() - s) / 1e6);
    }
    times.sort((a, b) => a - b);
    assert.ok(times[4]! < 400, `median ${times[4]!.toFixed(0)} ms`);
  });
});

describe('setup of the statusLine setting', () => {
  let n = 0;
  const fresh = (settings?: object) => {
    const dir = path.join(root, `s${++n}`);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'settings.json');
    if (settings) writeFileSync(file, JSON.stringify(settings));
    return { file, env: { AF_DATA_DIR: path.join(dir, 'data') } as NodeJS.ProcessEnv };
  };
  const rec = [] as never[];

  test('missing: check says so, apply writes the entry and the copies, keeps other keys, backs up', () => {
    const { file, env } = fresh({ theme: 'dark' });
    const before = checkStatusline(file, env);
    assert.equal(before.setting, 'missing');
    assert.equal(before.files, 'missing');
    assert.deepEqual(applySettings(file, rec, [], { env, replace: false }), ['statusLine', 'statusline files']);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(after, { theme: 'dark', statusLine: { type: 'command', command: statuslineCommand(env) } });
    assert.equal(JSON.parse(readFileSync(`${file}.bak`, 'utf8')).statusLine, undefined);
    assert.equal(checkStatusline(file, env).setting, 'ok');
    assert.equal(checkStatusline(file, env).files, 'ok');
    assert.deepEqual(applySettings(file, rec, [], { env, replace: false }), []);
  });
  test('a different statusLine is not overwritten without the replace choice, and its files are not copied', () => {
    const mine = { type: 'command', command: 'python mine.py' };
    const { file, env } = fresh({ statusLine: mine });
    assert.equal(checkStatusline(file, env).setting, 'differs');
    assert.match(formatStatusline(checkStatusline(file, env)), /python mine\.py/);
    assert.deepEqual(applySettings(file, rec, [], { env, replace: false }), []);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).statusLine, mine);
    assert.equal(checkStatusline(file, env).files, 'missing');
    assert.deepEqual(applySettings(file, rec, [], { env, replace: true }), ['statusLine', 'statusline files']);
    assert.equal(JSON.parse(readFileSync(`${file}.bak`, 'utf8')).statusLine.command, 'python mine.py');
  });
  test('stale copies are refreshed without touching settings.json', () => {
    const { file, env } = fresh({});
    applySettings(file, rec, [], { env, replace: false });
    const copy = path.join(env.AF_DATA_DIR!, 'statusline', 'statusline.ts');
    writeFileSync(copy, '// old');
    assert.equal(checkStatusline(file, env).files, 'differs');
    const bak = readFileSync(`${file}.bak`, 'utf8');
    assert.deepEqual(applySettings(file, rec, [], { env, replace: false }), ['statusline files']);
    assert.equal(checkStatusline(file, env).files, 'ok');
    assert.equal(readFileSync(`${file}.bak`, 'utf8'), bak);
  });
  test('the copy runs: the installed command works from the data folder', () => {
    const { file, env } = fresh({});
    applySettings(file, rec, [], { env, replace: false });
    const r = spawnSync(process.execPath, [path.join(env.AF_DATA_DIR!, 'statusline', 'statusline.ts')], { input: JSON.stringify(payload()), encoding: 'utf8', env: { PATH: process.env.PATH, AF_DATA_DIR: env.AF_DATA_DIR } });
    assert.equal(r.status, 0);
    assert.match(strip(r.stdout), /^\[Opus high\]/);
  });
  test('without the statusline option nothing about it is touched', () => {
    const { file } = fresh({ statusLine: { type: 'command', command: 'x' } });
    applySettings(file);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).statusLine.command, 'x');
  });
});
