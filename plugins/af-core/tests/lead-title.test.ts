import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { ledgerPieces, piecesTopic, promptLeadTitle, promptTopic, startLeadTitle } from '../lib/lead-title.ts';

// Synthetic ledgers, prompts and terminals only.
let base: string;
let env: NodeJS.ProcessEnv;
let ledger: string;
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'af-title-'));
  env = { CLAUDE_PLUGIN_DATA: path.join(base, 'plugin-data') };
  ledger = path.join(base, 'ledger.md');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const section = (name: string, state: string) => `## ${name}\n- worker: w (terminal t9)\n- worktree: /w\n- brief: /b.md\n- verify: npm test\n- state: ${state}\n\n`;
const start = (extra: Record<string, unknown> = {}, e = env) => startLeadTitle({ session_id: 's1', source: 'startup', ...extra }, 't5', ledger, e);
const prompt = (text: string, extra: Record<string, unknown> = {}, e = env) => promptLeadTitle({ session_id: 's1', prompt: text, ...extra }, e);

describe('topic sources', () => {
  test('ledger pieces: active ones only, the type prefix dropped', () => {
    const text = section('feat/lead-title-topic', 'working') + section('fix/old', 'merged') + section('feat/statusline-wsl', 'findings round 1 — a:1 x') + section('plain', 'review passed');
    assert.deepEqual(ledgerPieces(text), ['lead-title-topic', 'statusline-wsl', 'plain']);
    assert.deepEqual(ledgerPieces(''), []);
  });
  test('many pieces are cut to a length with a count', () => {
    const t = piecesTopic(['alpha-feature-one', 'beta-feature-two', 'gamma-feature-three', 'delta']);
    assert.equal(t, 'alpha-feature-one, beta-feature-two, +2');
    assert.equal(piecesTopic(['a', 'b']), 'a, b');
    assert.equal(piecesTopic([]), undefined);
  });
  test('prompt topic: first words, cleaned, about 40 characters; none for slash commands and stubs', () => {
    assert.equal(promptTopic('Fix the `login` redirect, see https://example.invalid/x now please and then more words'), 'Fix the login redirect, see now please');
    assert.equal(promptTopic('/clear'), undefined);
    assert.equal(promptTopic('ok'), undefined);
    assert.equal(promptTopic('```\ncode only\n```'), undefined);
    assert.ok((promptTopic('x'.repeat(100)) ?? '').length <= 40);
  });
});

describe('startLeadTitle', () => {
  test('no ledger, no handoff: lead <terminal>', () => assert.equal(start(), 'lead t5'));
  test('ledger pieces', () => {
    writeFileSync(ledger, section('feat/a-piece', 'working') + section('fix/b-piece', 'working'));
    assert.equal(start(), 'lead - a-piece, b-piece');
  });
  test('a pinned handoff when the ledger has no pieces; pieces win over it', () => {
    const e = { ...env, AF_HANDOFF_FILE: '/d/handoffs/fix-login-flow-0a1b2c3d.md' };
    assert.equal(start({}, e), 'lead - fix login flow');
    writeFileSync(ledger, section('feat/a-piece', 'working'));
    assert.equal(start({ session_id: 's2' }, e), 'lead - a-piece');
  });
  test('titles on startup, resume and fork; none on clear or compact', () => {
    for (const source of ['resume', 'fork']) assert.equal(start({ source, session_id: source }), 'lead t5');
    for (const source of ['clear', 'compact', undefined]) assert.equal(start({ source, session_id: String(source) }), undefined);
  });
  test('a custom title is never overridden, here or on later prompts', () => {
    assert.equal(start({ session_title: 'mine' }), undefined);
    writeFileSync(ledger, section('feat/a-piece', 'working'));
    assert.equal(prompt('hello there friend'), undefined);
  });
});

describe('promptLeadTitle', () => {
  test('a session that never started as a lead (a worker, no herdr) gets nothing', () => assert.equal(prompt('write the parser for me'), undefined));
  test('first prompt names a lead with no topic; the topic then stays', () => {
    start();
    assert.equal(prompt('Add retries to the upload client'), 'lead - Add retries to the upload client');
    assert.equal(prompt('and something else entirely'), undefined);
  });
  test('only on change: pieces appear, finish, and nothing is emitted in between', () => {
    start();
    assert.equal(prompt('/clear'), undefined); // a stub gives no topic, and later prompts do not name the lead
    writeFileSync(ledger, section('feat/a-piece', 'working'));
    assert.equal(prompt('go on'), 'lead - a-piece');
    assert.equal(prompt('go on'), undefined);
    writeFileSync(ledger, section('feat/a-piece', 'working') + section('fix/b-piece', 'working'));
    assert.equal(prompt('go on'), 'lead - a-piece, b-piece');
    writeFileSync(ledger, section('feat/a-piece', 'merged') + section('fix/b-piece', 'merged'));
    assert.equal(prompt('go on'), 'lead t5');
    assert.equal(prompt('go on'), undefined);
  });
  test('a title the user sets later is respected for good', () => {
    start();
    writeFileSync(ledger, section('feat/a-piece', 'working'));
    assert.equal(prompt('go', { session_title: 'my own' }), undefined);
    assert.equal(prompt('go', { session_title: 'lead t5' }), undefined);
  });
  test('our own title coming back in the input is not a custom title', () => {
    start();
    writeFileSync(ledger, section('feat/a-piece', 'working'));
    assert.equal(prompt('go', { session_title: 'lead t5' }), 'lead - a-piece');
    writeFileSync(ledger, section('feat/a-piece', 'working') + section('fix/b', 'working'));
    assert.equal(prompt('go', { session_title: 'lead - a-piece' }), 'lead - a-piece, b');
  });
  test('degrade: unreadable ledger and unwritable state give no title and no throw', () => {
    mkdirSync(ledger); // a directory, not a file
    assert.equal(start(), 'lead t5');
    assert.equal(prompt('go on please'), 'lead - go on please');
    const blocked = { CLAUDE_PLUGIN_DATA: path.join(base, 'file') };
    writeFileSync(blocked.CLAUDE_PLUGIN_DATA, '');
    assert.equal(start({ session_id: 's9' }, blocked), 'lead t5');
    assert.equal(prompt('go', { session_id: 's9' }, blocked), undefined);
  });
});

describe('prompt-hints hook end to end', () => {
  test('SessionStart state + a prompt: the title is emitted once, hints untouched, exit 0', () => {
    start();
    writeFileSync(ledger, section('feat/a-piece', 'working'));
    const hook = path.join(import.meta.dirname, '..', 'hooks', 'prompt-hints.ts');
    const go = () =>
      spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: base, prompt: 'go on' }), encoding: 'utf8', env: { ...process.env, ...env, HOME: base } });
    const first = go();
    assert.equal(first.status, 0);
    assert.equal(JSON.parse(first.stdout).hookSpecificOutput.sessionTitle, 'lead - a-piece');
    const second = go();
    assert.equal(second.status, 0);
    assert.equal(second.stdout.includes('sessionTitle'), false);
  });
});
