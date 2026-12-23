import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { cleanTheme, commandPath, handoffTopic, ledgerPieces, piecesTopic, promptLeadTitle, promptTopic, readTheme, startLeadTitle, themeReminder, writeTheme } from '../lib/lead-title.ts';

// Synthetic ledgers, prompts and terminals only.
let base: string;
let env: NodeJS.ProcessEnv;
let ledger: string;
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'af-title-'));
  env = { CLAUDE_PLUGIN_DATA: path.join(base, 'plugin-data'), AF_DATA_DIR: path.join(base, 'data') };
  ledger = path.join(base, 'ledger.md');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const section = (name: string, state: string) => `## ${name}\n- worker: w (terminal t9)\n- worktree: /w\n- brief: /b.md\n- verify: npm test\n- state: ${state}\n\n`;
const start = (extra: Record<string, unknown> = {}, e = env) => startLeadTitle({ session_id: 's1', source: 'startup', ...extra }, 't5', ledger, e);
const prompt = (text: string, extra: Record<string, unknown> = {}, e = env) => promptLeadTitle({ session_id: 's1', prompt: text, ...extra }, e);

test('a script command path has no backslashes on Windows', () => {
  assert.equal(commandPath('C:\\plugins\\af-core', 'worker.ts', path.win32), 'C:/plugins/af-core/scripts/worker.ts');
  assert.equal(commandPath('/plugins/af-core', 'worker.ts', path.posix), '/plugins/af-core/scripts/worker.ts');
});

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
    const blocked = { CLAUDE_PLUGIN_DATA: path.join(base, 'file'), AF_DATA_DIR: path.join(base, 'file') };
    writeFileSync(blocked.CLAUDE_PLUGIN_DATA, '');
    assert.equal(start({ session_id: 's9' }, blocked), 'lead t5');
    assert.equal(prompt('go', { session_id: 's9' }, blocked), undefined);
  });
});

describe('theme', () => {
  const OLD = '0a1b2c3d-0000-4000-8000-000000000001';
  const pinned = (name: string) => ({ ...env, AF_HANDOFF_FILE: path.join(base, 'handoffs', name) });
  const named = (title: string, extra: Record<string, unknown> = {}) => prompt('go on', { session_title: title, ...extra });

  test('input: one line, control characters and a leading "lead -" removed, about 40 characters', () => {
    assert.equal(cleanTheme('  Retry\tuploads\u0007 \u202e now \nsecond line'), 'Retry uploads now');
    assert.equal(cleanTheme('lead - lead - upload retries'), 'upload retries');
    assert.equal(cleanTheme('lead time report'), 'lead time report');
    assert.equal(cleanTheme('alpha beta gamma delta epsilon zeta eta theta'), 'alpha beta gamma delta epsilon zeta eta');
    assert.equal(cleanTheme('x'.repeat(90))?.length, 40);
    for (const empty of ['', ' \n ', 'lead - ', '\u0007']) assert.equal(cleanTheme(empty), undefined);
  });
  test('a theme wins over the ledger pieces and can be replaced', () => {
    writeFileSync(ledger, section('feat/a-piece', 'working'));
    start();
    writeTheme('s1', 'upload retries', env);
    assert.equal(named('lead - a-piece'), 'lead - upload retries');
    assert.equal(named('lead - upload retries'), undefined);
    writeTheme('s1', 'billing export', env);
    assert.equal(named('lead - upload retries'), 'lead - billing export');
  });
  test('two leads in one repository never share a theme', () => {
    start();
    start({ session_id: 's2' });
    writeTheme('s1', 'upload retries', env);
    assert.equal(readTheme('s2', env), undefined);
    assert.equal(prompt('go on please', { session_id: 's2' }), 'lead - go on please');
  });
  test('reminder: only a lead without a theme, not a user-titled one, a research lead or a worker', () => {
    const remind = (id = 's1') => themeReminder({ session_id: id }, '/p/lead-title.ts', env);
    assert.equal(remind(), undefined); // never started as a lead
    start();
    assert.match(remind() ?? '', /node \/p\/lead-title\.ts "<theme/);
    assert.equal((remind() ?? '').includes('\n'), false);
    writeTheme('s1', 'upload retries', env);
    assert.equal(remind(), undefined);
    start({ session_id: 'mine', session_title: 'mine' });
    assert.equal(remind('mine'), undefined);
    startLeadTitle({ session_id: 'research', source: 'startup' }, 't6', '', env);
    assert.equal(remind('research'), undefined);
  });
  test('relay restart: the theme of the session named by the pinned handoff, through several handoffs', () => {
    writeTheme(OLD, 'upload retries', env);
    const first = '1b2c3d4e-0000-4000-8000-000000000002';
    // the file keeps an older name: only its session suffix counts
    assert.equal(start({ session_id: first }, pinned('older-name-0a1b2c3d.md')), 'lead - upload retries');
    assert.equal(start({ session_id: 's3' }, pinned('lead-upload-retries-1b2c3d4e.md')), 'lead - upload retries');
  });
  test('a fork handoff carries no theme', () => {
    writeTheme(OLD, 'upload retries', env);
    assert.equal(start({}, pinned('fork-side-job-0a1b2c3d-20260101000000.md')), 'lead - fork side job 0a1b2c3d 20260101000000'.slice(0, 47));
    assert.equal(readTheme('s1', env), undefined);
  });
  test('/clear: the theme of the previous session in this terminal applies from the next prompt', () => {
    start();
    writeTheme('s1', 'upload retries', env);
    assert.equal(start({ session_id: 's2', source: 'clear' }), undefined);
    assert.equal(prompt('next', { session_id: 's2' }), 'lead - upload retries');
    assert.equal(start({ session_id: 's3', source: 'clear' }), undefined);
    assert.equal(prompt('next', { session_id: 's3' }), 'lead - upload retries');
  });
  test('a carried theme is named once, on the first prompt, with how to replace it', () => {
    const remind = (id: string) => themeReminder({ session_id: id }, '/p/lead-title.ts', env);
    start();
    writeTheme('s1', 'upload retries', env);
    assert.equal(remind('s1'), undefined); // the lead's own theme
    for (const [id, source, e] of [['s2', 'clear', env], ['s3', 'startup', pinned('upload-retries-0a1b2c3d.md')]] as const) {
      writeTheme(OLD, 'upload retries', env);
      start({ session_id: id, source }, e);
      prompt('fix the invoice layout', { session_id: id });
      const line = remind(id) ?? '';
      assert.match(line, /"upload retries".*node \/p\/lead-title\.ts "<theme/);
      assert.equal(line.includes('\n'), false);
      assert.equal(remind(id), undefined);
      start({ session_id: id, source: 'resume' }, e);
      assert.equal(remind(id), undefined);
    }
  });
  test('a carried theme is not named after the lead wrote its own, or under a user title', () => {
    const remind = (id: string) => themeReminder({ session_id: id }, '/p/lead-title.ts', env);
    start();
    writeTheme('s1', 'upload retries', env);
    start({ session_id: 's2', source: 'clear' });
    writeTheme('s2', 'invoice layout', env);
    assert.equal(remind('s2'), undefined);
    start({ session_id: 's3', source: 'clear' });
    prompt('go', { session_id: 's3', session_title: 'my own' });
    assert.equal(remind('s3'), undefined);
  });
  test('/clear that keeps our title: it stays ours, and a new theme still applies', () => {
    start();
    writeTheme('s1', 'upload retries', env);
    assert.equal(prompt('go'), 'lead - upload retries');
    start({ session_id: 's2', source: 'clear', session_title: 'lead - upload retries' });
    writeTheme('s2', 'billing export', env);
    assert.equal(named('lead - upload retries', { session_id: 's2' }), 'lead - billing export');
  });
  test('/clear that keeps a user title: never overridden', () => {
    start();
    prompt('go', { session_title: 'my own' });
    writeTheme('s1', 'upload retries', env);
    start({ session_id: 's2', source: 'clear', session_title: 'my own' });
    assert.equal(named('my own', { session_id: 's2' }), undefined);
    assert.equal(themeReminder({ session_id: 's2' }, '/p/x.ts', env), undefined);
  });
  test('a plain start in the same terminal, or another repository after /clear, inherits nothing', () => {
    start();
    writeTheme('s1', 'upload retries', env);
    assert.equal(start({ session_id: 's2' }), 'lead t5');
    startLeadTitle({ session_id: 's3', source: 'clear' }, 't5', path.join(base, 'other-ledger.md'), env);
    assert.equal(readTheme('s3', env), undefined);
  });
  test('degrade: a broken theme file falls back', () => {
    mkdirSync(path.join(base, 'data', 'lead-themes', 's1.txt'), { recursive: true });
    assert.equal(start(), 'lead t5');
  });
  test('handoff file names do not decay into the fallback topic', () => {
    const topic = (name: string) => handoffTopic(pinned(name));
    assert.equal(topic('lead-lead-outside-git-0a1b2c3d.md'), 'outside git');
    assert.equal(topic('lead-upload-retries-0a1b2c3d.md'), 'upload retries');
    assert.equal(topic('lead-t7q-0a1b2c3d.md'), undefined);
    assert.equal(topic('session-0a1b2c3d.md'), undefined);
  });
});

describe('lead-title script', () => {
  const script = path.join(import.meta.dirname, '..', 'scripts', 'lead-title.ts');
  const run = (args: string[], extra: NodeJS.ProcessEnv = { CLAUDE_CODE_SESSION_ID: 's1' }) => {
    const clean = { ...process.env, ...env, ...extra };
    if (!('CLAUDE_CODE_SESSION_ID' in extra)) delete clean.CLAUDE_CODE_SESSION_ID;
    return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: clean });
  };

  test('stores the cleaned theme for this session', () => {
    const r = run(['lead -', 'upload', 'retries']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readTheme('s1', env), 'upload retries');
  });
  test('no session id or an empty theme: exit 1, nothing stored', () => {
    assert.equal(run(['upload retries'], {}).status, 1);
    assert.equal(run([' ']).status, 1);
    assert.equal(run([]).status, 1);
    assert.equal(readTheme('s1', env), undefined);
  });
});

describe('prompt-hints hook end to end', () => {
  test('a lead without a theme is reminded until it sets one', () => {
    start();
    const hook = path.join(import.meta.dirname, '..', 'hooks', 'prompt-hints.ts');
    const go = () =>
      spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: base, prompt: 'go on please' }), encoding: 'utf8', env: { ...process.env, ...env, HOME: base } });
    assert.match(JSON.parse(go().stdout).hookSpecificOutput.additionalContext, /scripts\/lead-title\.ts/);
    writeTheme('s1', 'upload retries', env);
    const second = JSON.parse(go().stdout).hookSpecificOutput;
    assert.equal(second.sessionTitle, 'lead - upload retries');
    assert.equal(second.additionalContext, undefined);
    assert.equal(go().stdout, '');
  });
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
