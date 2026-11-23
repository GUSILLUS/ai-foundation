import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { KEEP_AUTO, SNAPSHOT_LIMIT, extractFacts, handoffPlace, prune, readTail, renderSnapshot, restore, saveSnapshot } from '../lib/snapshot.ts';
import type { HookOutcome } from '../lib/shared/hook-runtime.ts';

// Synthetic data only.
let tmp: string;
let data: string;
let repo: string;
let env: NodeJS.ProcessEnv;
let transcript: string;

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

const KNOW = () => path.join(data, 'projects', 'acme', '_shared', 'knowledge', 'process', 'deploy.md');
function transcriptLines(): string[] {
  const base = { sessionId: 's1', isSidechain: false };
  const asst = (id: string, content: object[]) => ({ ...base, type: 'assistant', message: { id, role: 'assistant', content } });
  const user = (content: unknown, extra: object = {}) => ({ ...base, type: 'user', message: { role: 'user', content }, ...extra });
  return [
    user('First task: fix checkout', { origin: { kind: 'human' } }),
    user('<command-name>/clear</command-name>'),
    user('service', { isMeta: true }),
    asst('m1', [
      { type: 'text', text: 'Looking at the code.' },
      { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: path.join(repo, 'src', 'a.ts') } },
      { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: KNOW() } },
      { type: 'tool_use', id: 't3', name: 'TaskCreate', input: { subject: 'Fix the cart' } },
    ]),
    user([{ type: 'tool_result', tool_use_id: 't3', content: 'Task #7 created successfully' }]),
    asst('m2', [
      { type: 'tool_use', id: 't4', name: 'Edit', input: { file_path: path.join(repo, 'src', 'a.ts') } },
      { type: 'tool_use', id: 't5', name: 'TaskUpdate', input: { taskId: '7', status: 'in_progress' } },
    ]),
    { ...asst('m3', [{ type: 'tool_use', id: 't6', name: 'Edit', input: { file_path: path.join(repo, 'secret-sub.ts') } }]), isSidechain: true },
    user('Second: add a test', { origin: { kind: 'human' } }),
    user('reminder from the agent', { origin: { kind: 'task-notification' } }),
    asst('m4', [{ type: 'text', text: 'Done: src/a.ts:10, test added.' }]),
  ].map((r) => JSON.stringify(r));
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'af-handoff-'));
  data = path.join(tmp, 'data');
  repo = path.join(tmp, 'work', 'portal');
  env = { AF_DATA_DIR: data };
  write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/portal.git\n');
  write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/cart\n');
  write(path.join(data, 'projects.json'), JSON.stringify({ version: 1, projects: [{ client: 'acme', project: 'portal', remotes: ['github.com/acme/portal'] }] }));
  transcript = path.join(tmp, 'claude', 's1.jsonl');
  write(transcript, transcriptLines().join('\n') + '\n');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const handoffDir = () => path.join(data, 'projects', 'acme', 'portal', 'handoff');
const text = (o: HookOutcome) => (o.kind === 'context' ? o.text : '');

describe('facts from the transcript', () => {
  test('human prompts, tasks, files, knowledge records; no subagents or service records', () => {
    const f = extractFacts(readTail(transcript), repo, env);
    assert.deepEqual(f.prompts, ['First task: fix checkout', 'Second: add a test']);
    assert.deepEqual(f.tasks, [{ text: 'Fix the cart', status: 'in_progress' }]);
    assert.deepEqual(f.changed, ['src/a.ts']);
    assert.deepEqual(f.read, []);
    assert.deepEqual(f.knowledge, ['client: process/deploy']);
    assert.equal(f.lastReply, 'Done: src/a.ts:10, test added.');
  });

  test('TodoWrite takes priority over TaskCreate', () => {
    const lines = [...transcriptLines(), JSON.stringify({ type: 'assistant', isSidechain: false, message: { id: 'm9', content: [{ type: 'tool_use', id: 'x', name: 'TodoWrite', input: { todos: [{ content: 'One', status: 'completed' }] } }] } })];
    assert.deepEqual(extractFacts(lines, repo).tasks, [{ text: 'One', status: 'completed' }]);
  });

  test('snapshot within the limit, with branch and task marks', () => {
    const f = extractFacts(readTail(transcript), repo);
    const s = renderSnapshot(f, { trigger: 'compact', when: new Date('2026-11-23T10:00:00Z'), label: 'acme/portal', branch: 'feat/cart', candidates: 2 });
    assert.match(s, /^# Session snapshot before context compaction — 2026-11-23 10:00 UTC/);
    assert.match(s, /branch: feat\/cart/);
    assert.match(s, /- \[~\] Fix the cart/);
    assert.match(s, /2 in _inbox/);
    const long = renderSnapshot({ ...f, lastReply: 'x'.repeat(10_000), changed: Array.from({ length: 200 }, (_, i) => `f${i}.ts`) }, { trigger: 'clear', when: new Date(), label: 'x', candidates: 0 });
    assert.ok(long.length <= SNAPSHOT_LIMIT + 1);
    assert.match(long, /… 180 more/);
  });

  test('tail of a large file — whole lines', () => {
    const lines = readTail(transcript, 200);
    assert.ok(lines.length > 0);
    for (const l of lines) JSON.parse(l);
  });
});

describe('saving and restoring', () => {
  const input = (extra: object) => ({ hook_event_name: 'PreCompact', cwd: repo, session_id: 's1-session', transcript_path: transcript, ...extra });

  test('PreCompact → snapshot in the project folder → SessionStart(compact) returns it', () => {
    assert.equal(saveSnapshot(input({}), 'compact', env, new Date()).kind, 'pass');
    const files = readdirSync(handoffDir());
    assert.equal(files.length, 1);
    assert.match(files[0] ?? '', /^\d{8}-\d{6}-compact-s1-sessi\.md$/);
    const o = restore({ hook_event_name: 'SessionStart', source: 'compact', cwd: repo, session_id: 's1-session' }, env);
    assert.match(text(o), /before compaction[\s\S]*# Session snapshot/);
  });

  test('another session does not get the compact snapshot', () => {
    saveSnapshot(input({}), 'compact', env);
    assert.equal(restore({ hook_event_name: 'SessionStart', source: 'compact', cwd: repo, session_id: 'other' }, env).kind, 'pass');
  });

  test('clear — only a pointer to the snapshot, and only a fresh one', () => {
    saveSnapshot(input({ hook_event_name: 'SessionEnd' }), 'clear', env);
    const o = restore({ hook_event_name: 'SessionStart', source: 'clear', cwd: repo, session_id: 'new' }, env);
    assert.match(text(o), /^There is a snapshot of the previous session before \/clear: .*-clear-.*\.md/);
    assert.ok(!text(o).includes('# Session snapshot'));
    const later = new Date(Date.now() + 3 * 3_600_000);
    assert.equal(restore({ hook_event_name: 'SessionStart', source: 'clear', cwd: repo, session_id: 'new' }, env, later).kind, 'pass');
  });

  test('startup — pointer to a manual handoff within a week', () => {
    write(path.join(handoffDir(), '20261120-100000-manual.md'), '# Handoff');
    assert.match(text(restore({ hook_event_name: 'SessionStart', source: 'startup', cwd: repo }, env)), /Latest project handoff: .*manual\.md/);
    const old = path.join(handoffDir(), '20261120-100000-manual.md');
    const t = new Date(Date.now() - 8 * 24 * 3_600_000);
    utimesSync(old, t, t);
    assert.equal(restore({ hook_event_name: 'SessionStart', source: 'startup', cwd: repo }, env).kind, 'pass');
  });

  test('unregistered folder — kept apart from clients', () => {
    const other = path.join(tmp, 'work', 'other');
    mkdirSync(other, { recursive: true });
    const p = handoffPlace(other, env);
    assert.equal(p.label, 'unregistered folder');
    assert.ok(p.dir.startsWith(path.join(data, 'unregistered')));
  });

  test('no transcript_path — degradation', () => {
    assert.equal(saveSnapshot({ hook_event_name: 'PreCompact', cwd: repo }, 'compact', env).kind, 'degrade');
  });

  test('rotation: the latest automatic snapshots stay, manual ones are not touched', () => {
    mkdirSync(handoffDir(), { recursive: true });
    for (let i = 0; i < KEEP_AUTO + 5; i++) write(path.join(handoffDir(), `202611${String(i).padStart(2, '0')}-000000-compact-x.md`), '');
    write(path.join(handoffDir(), '20261101-000000-manual.md'), '');
    prune(handoffDir());
    const left = readdirSync(handoffDir());
    assert.equal(left.filter((x) => x.includes('-compact-')).length, KEEP_AUTO);
    assert.ok(left.includes('20261101-000000-manual.md'));
  });
});

describe('processes', () => {
  test('PreCompact hook saves a snapshot, exit 0', () => {
    const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'hooks', 'pre-compact.ts')], {
      input: JSON.stringify({ hook_event_name: 'PreCompact', trigger: 'auto', cwd: repo, session_id: 'p1', transcript_path: transcript }),
      encoding: 'utf8',
      env: { ...process.env, ...env },
      timeout: 20_000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(handoffDir()));
  });

  test('snapshot script prints a snapshot by session id', () => {
    const config = path.join(tmp, 'cfg');
    write(path.join(config, 'projects', 'any', 's1.jsonl'), readFileSync(transcript, 'utf8'));
    const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'scripts', 'handoff.ts'), 'snapshot', '--session', 's1', '--cwd', repo], {
      encoding: 'utf8',
      env: { ...process.env, ...env, CLAUDE_CONFIG_DIR: config },
      timeout: 20_000,
    });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /# Session snapshot on request/);
    assert.match(r.stdout, /Project: acme\/portal · branch: feat\/cart/);
  });
});
