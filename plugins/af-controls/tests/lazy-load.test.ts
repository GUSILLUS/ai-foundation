/** Modules that only some events need are loaded on demand: the hot path runs without them, and a failed load degrades. */
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(tmpdir(), 'af-lazy-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const plugin = path.join(tmp, 'plugin');
for (const dir of ['hooks', 'lib']) cpSync(path.join(import.meta.dirname, '..', dir), path.join(plugin, dir), { recursive: true });
// The installed layout: outside the repository, only the plugin's own package.json applies.
cpSync(path.join(import.meta.dirname, '..', 'package.json'), path.join(plugin, 'package.json'));
for (const f of ['review-diff.ts', 'review-record.ts']) rmSync(path.join(plugin, 'lib', 'shared', f));

const env: NodeJS.ProcessEnv = { ...process.env, AF_DATA_DIR: path.join(tmp, 'data'), CLAUDE_PLUGIN_DATA: path.join(tmp, 'plugin-data') };
delete env.HC_TERMINAL_ID;

const repo = path.join(tmp, 'repo');
mkdirSync(path.join(repo, 'src'), { recursive: true });
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
git('init', '-q', '-b', 'main');
writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
git('add', '.');
git('commit', '-q', '-m', 'init');

function hook(script: string, input: Record<string, unknown>) {
  const r = spawnSync(process.execPath, [path.join(plugin, 'hooks', script)], { input: JSON.stringify({ session_id: 's-1', cwd: repo, ...input }), env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  return r.stdout.trim() === '' ? {} : (JSON.parse(r.stdout) as { systemMessage?: string; hookSpecificOutput?: { permissionDecision?: string } });
}
const bash = (command: string) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });

describe('review code is loaded only when needed', () => {
  test('guard: a command other than git commit runs without it, and other rules still deny', () => {
    assert.deepEqual(hook('guard.ts', bash('git status')), {});
    assert.equal(hook('guard.ts', bash('cat .env')).hookSpecificOutput?.permissionDecision, 'deny');
  });
  test('guard: git commit degrades with a message when it cannot load', () => {
    const out = hook('guard.ts', bash('git commit -m x'));
    assert.equal(out.hookSpecificOutput, undefined);
    assert.match(out.systemMessage ?? '', /check skipped: review-gate/);
  });
  test('turn: UserPromptSubmit runs without it; Stop with a change degrades with a message', () => {
    assert.deepEqual(hook('turn.ts', { hook_event_name: 'UserPromptSubmit', prompt: 'x' }), {});
    writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 2;\n');
    assert.match(hook('turn.ts', { hook_event_name: 'Stop' }).systemMessage ?? '', /check skipped: review/);
  });
});
