/** The relay and notification code are loaded on demand: the check hook runs without them, and a failed load degrades. */
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(tmpdir(), 'af-lazy-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const plugin = path.join(tmp, 'plugin');
for (const dir of ['hooks', 'lib']) cpSync(path.join(import.meta.dirname, '..', dir), path.join(plugin, dir), { recursive: true });
// The installed layout: outside the repository, only the plugin's own package.json applies.
cpSync(path.join(import.meta.dirname, '..', 'package.json'), path.join(plugin, 'package.json'));
rmSync(path.join(plugin, 'lib', 'relay.ts'));
rmSync(path.join(plugin, 'lib', 'shared', 'notify.ts'));

const repo = path.join(tmp, 'repo');
mkdirSync(path.join(repo, '.git'), { recursive: true });
writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
const data = path.join(tmp, 'data');
mkdirSync(path.join(data, 'config'), { recursive: true });
writeFileSync(path.join(data, 'config', 'harness.json'), JSON.stringify({ handoff: { restart: true } }));

const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: tmp, USERPROFILE: tmp, AF_DATA_DIR: data, CLAUDE_PLUGIN_DATA: path.join(tmp, 'plugin-data') };

function hook(script: string, session: string, event: string, tokens: number) {
  const transcript = path.join(tmp, `${session}.jsonl`);
  writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [], usage: { input_tokens: tokens } } })}\n`);
  const r = spawnSync(process.execPath, [path.join(plugin, 'hooks', script)], { input: JSON.stringify({ session_id: session, cwd: repo, transcript_path: transcript, hook_event_name: event }), env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  return { raw: r.stdout.trim(), transcript };
}

describe('relay and notify are loaded only when needed', () => {
  test('check below the budget runs without them', () => {
    assert.equal(hook('check.ts', 'aaaa0001', 'PostToolUse', 1_000).raw, '');
  });
  test('the context warning still arrives when the notification code cannot load', () => {
    assert.match(hook('check.ts', 'aaaa0002', 'UserPromptSubmit', 160_000).raw, /Context budget reached/);
  });
  test('a saved handoff with restart on degrades with a message when the relay cannot load', () => {
    const session = 'aaaa0003';
    const first = hook('stop.ts', session, 'Stop', 160_000);
    const file = /[^\s"`]+-aaaa0003\.md/.exec((JSON.parse(first.raw) as { reason: string }).reason)?.[0];
    assert.ok(file, first.raw);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'handoff\n');
    assert.match(hook('stop.ts', session, 'Stop', 160_000).raw, /check skipped: the handoff relay could not start/);
  });
});
