import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applySettings, checkSettings, formatState, RECOMMENDED } from '../lib/setup.ts';
import { DENY_RULES, MANAGED_KEYS } from '../lib/shared/managed-settings.ts';

const CLI = path.join(import.meta.dirname, '..', 'scripts', 'setup.ts');
const SENTINEL = 'zz-sentinel-token-0000';
const root = mkdtempSync(path.join(tmpdir(), 'af-setup-'));
after(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
function settingsFile(content?: string | object): string {
  const dir = path.join(root, String(++n));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'settings.json');
  if (content !== undefined) writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return file;
}

describe('check', () => {
  test('no settings.json — both missing', () => {
    const s = checkSettings(settingsFile());
    assert.equal(s.exists, false);
    assert.deepEqual(s.checks.map((c) => c.status), ['missing', 'missing']);
  });

  test('exact and atLeast: a higher retention is ok, a lower one differs; other env values are not exposed', () => {
    const s = checkSettings(settingsFile({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000', SECRET: SENTINEL }, cleanupPeriodDays: 500 }));
    assert.deepEqual(s.checks.map((c) => c.status), ['ok', 'ok']);
    const low = checkSettings(settingsFile({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' }, cleanupPeriodDays: 30 }));
    assert.deepEqual(low.checks.map((c) => c.status), ['differs', 'differs']);
    assert.ok(!JSON.stringify(s).includes(SENTINEL));
    assert.ok(!formatState(s).includes(SENTINEL));
  });

  test('invalid JSON or a non-object — invalid', () => {
    assert.equal(checkSettings(settingsFile('{ broken')).invalid, true);
    assert.equal(checkSettings(settingsFile('[]')).invalid, true);
  });
});

describe('herdr templates through the CLI', () => {
  test('--templates-dir: check lists, --apply writes there', () => {
    const dir = path.dirname(settingsFile({}));
    const tpl = path.join(dir, 'templates');
    // An empty data folder: the shipped config, not this machine's harness.json.
    const env = { ...process.env, AF_DATA_DIR: path.join(dir, 'data') };
    const cli = (...a: string[]) => spawnSync(process.execPath, [CLI, '--config-dir', dir, '--templates-dir', tpl, ...a], { encoding: 'utf8', env });
    assert.match(cli().stdout, /\| `worker` \| missing \|/);
    assert.ok(!existsSync(tpl));
    assert.match(cli().stdout, /\| `scout` \| missing \| `claude --model haiku --disallowedTools Edit Write NotebookEdit Agent` \|/);
    assert.match(cli('--apply').stdout, /herdr templates written: worker, scout/);
    assert.match(readFileSync(path.join(tpl, 'worker.md'), 'utf8'), /^---\nname: worker\n/);
    assert.match(readFileSync(path.join(tpl, 'scout.md'), 'utf8'), /^---\nname: scout\ndescription: .+\ncommand: claude --model haiku --disallowedTools Edit Write NotebookEdit Agent\n/);
  });
});

describe('apply', () => {
  test('writes only managed keys, keeps the rest, makes a backup', () => {
    const file = settingsFile({ env: { SECRET: SENTINEL }, cleanupPeriodDays: 30, theme: 'dark' });
    const changed = applySettings(file, RECOMMENDED, []);
    assert.deepEqual(changed, ['env.CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'cleanupPeriodDays']);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(after, { env: { SECRET: SENTINEL, CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' }, cleanupPeriodDays: 365, theme: 'dark' });
    assert.equal(JSON.parse(readFileSync(`${file}.bak`, 'utf8')).cleanupPeriodDays, 30);
    assert.deepEqual(applySettings(file, RECOMMENDED, []), []);
  });

  test('deny rules: missing ones are appended, the user\'s own are kept, nothing is duplicated', () => {
    const file = settingsFile({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' }, cleanupPeriodDays: 400, permissions: { deny: ['Read(./secrets/**)', DENY_RULES[0]!.rule], allow: ['Bash(npm test)'] } });
    const before = checkSettings(file);
    assert.equal(before.deny.status, 'missing');
    assert.equal(before.deny.present, 1);
    assert.match(formatState(before), new RegExp(`permissions.deny\` \\| missing \\| 1 of ${DENY_RULES.length}`));
    assert.deepEqual(applySettings(file), [`permissions.deny (+${DENY_RULES.length - 1})`]);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(after.permissions.deny[0], 'Read(./secrets/**)');
    assert.equal(after.permissions.deny.length, DENY_RULES.length + 1);
    assert.deepEqual(after.permissions.allow, ['Bash(npm test)']);
    assert.equal(checkSettings(file).deny.status, 'ok');
    assert.deepEqual(applySettings(file), []);
  });

  test('deny that is not an array — setup refuses', () => {
    const file = settingsFile({ permissions: { deny: 'Bash(rm *)' } });
    assert.equal(checkSettings(file).deny.status, 'differs');
    assert.throws(() => applySettings(file), /not an array/);
  });

  test('recommended keys are the managed keys the guard protects', () => {
    assert.deepEqual(RECOMMENDED.map((r) => r.key), [...MANAGED_KEYS]);
  });

  test('no file — created without a backup', () => {
    const file = settingsFile();
    applySettings(file);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).cleanupPeriodDays, 365);
    assert.equal(existsSync(`${file}.bak`), false);
  });

  test('invalid settings.json — throws, file untouched', () => {
    const file = settingsFile('{ broken');
    assert.throws(() => applySettings(file), /not a JSON object/);
    assert.equal(readFileSync(file, 'utf8'), '{ broken');
  });
});

describe('CLI', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

  test('check writes nothing; --apply writes', () => {
    const file = settingsFile({ theme: 'dark' });
    const dir = path.dirname(file);
    const check = run('--config-dir', dir);
    assert.equal(check.status, 0);
    assert.match(check.stdout, /3 setting\(s\) to apply/);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).cleanupPeriodDays, undefined);
    const apply = run('--config-dir', dir, '--apply');
    assert.doesNotMatch(apply.stdout, /herdr templates/, 'a run for another Claude folder never writes the real herdr templates');
    assert.equal(apply.status, 0);
    assert.match(apply.stdout, /Applied: env\.CLAUDE_CODE_AUTO_COMPACT_WINDOW, cleanupPeriodDays, permissions\.deny \(\+\d+\)/);
    assert.match(run('--config-dir', dir).stdout, /All recommended settings are in place/);
  });

  test('invalid settings — exit 1; bad flag — exit 2', () => {
    const dir = path.dirname(settingsFile('{ broken'));
    assert.equal(run('--config-dir', dir).status, 1);
    assert.equal(run('--config-dir', dir, '--apply').status, 1);
    assert.equal(run('--nope').status, 2);
  });
});
