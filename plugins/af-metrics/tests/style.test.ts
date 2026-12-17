import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildStyleReport, collectReplies, percentile, periodStats, replyTraits } from '../lib/style.ts';
import { findTranscriptFiles } from '../lib/transcripts.ts';

/** Synthetic transcripts only (CLAUDE.md, fixtures). */

const CLI = path.join(import.meta.dirname, '..', 'scripts', 'analyze-history.ts');
const root = mkdtempSync(path.join(tmpdir(), 'af-style-'));
after(() => rmSync(root, { recursive: true, force: true }));
const config = path.join(root, '.claude');
const projects = path.join(config, 'projects');

describe('replyTraits', () => {
  test('forbidden openers on the first line, case-insensitive, markdown stripped', () => {
    for (const t of ['Great question! Here it is.', "Let me check that.", "I'll run the tests.", 'I’ll run it.', 'Sure! Done.', 'Looking at your code, …', 'To answer your question: yes.', '**Let me** explain.', '\n\n  let me see']) {
      assert.equal(replyTraits(t).opener, true, t);
    }
    for (const t of ['Run `npm test`.', 'Letters are fine.', 'Done: tests pass.\nLet me know if…']) {
      assert.equal(replyTraits(t).opener, false, t);
    }
  });

  test('forbidden closers only in the last paragraph', () => {
    assert.equal(replyTraits('Fixed.\n\nLet me know if you need anything else.').closer, true);
    assert.equal(replyTraits('Fixed. Hope this helps!').closer, true);
    assert.equal(replyTraits('Feel free to ask.\n\nNext: run `npm test`.').closer, false);
  });

  test('numbered list and a list over five items', () => {
    const numbered = 'Steps:\n\n1. Open\n2. Edit\n3. Run';
    assert.deepEqual([replyTraits(numbered).numberedList, replyTraits(numbered).longList], [true, false]);
    const six = Array.from({ length: 6 }, (_, i) => `- item ${i}`).join('\n');
    assert.deepEqual([replyTraits(six).numberedList, replyTraits(six).longList], [false, true]);
    const five = Array.from({ length: 5 }, (_, i) => `- item ${i}\n  detail`).join('\n\n');
    assert.equal(replyTraits(five).longList, false, 'five items with continuations and blank lines');
    const split = `${Array.from({ length: 3 }, (_, i) => `- a${i}`).join('\n')}\n\nParagraph.\n\n${Array.from({ length: 3 }, (_, i) => `- b${i}`).join('\n')}`;
    assert.equal(replyTraits(split).longList, false, 'two runs of three');
    const nested = `1. one\n${Array.from({ length: 6 }, (_, i) => `   - sub ${i}`).join('\n')}\n2. two`;
    assert.equal(replyTraits(nested).longList, false, 'nested items do not count');
    const fenced = '```\n' + Array.from({ length: 7 }, (_, i) => `${i + 1}. not a list`).join('\n') + '\n```';
    assert.deepEqual([replyTraits(fenced).numberedList, replyTraits(fenced).longList], [false, false]);
  });

  test('first-line action proxy: a code block or an inline code span on the first line', () => {
    assert.equal(replyTraits('```bash\nnpm test\n```').actionFirst, true);
    assert.equal(replyTraits('Edit `src/a.ts:42` to fix it.').actionFirst, true);
    assert.equal(replyTraits('The tests pass now.\n\n`npm test`').actionFirst, false);
  });

  test('length in characters', () => {
    assert.equal(replyTraits('abcde').chars, 5);
  });
});

test('percentile and an empty period', () => {
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
  const empty = periodStats([]);
  assert.equal(empty.turns, 0);
  assert.deepEqual(empty.chars, { median: null, p90: null });
  assert.equal(empty.shares.opener, null);
});

// --- transcripts ---

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

function writeSession(project: string, id: string, records: object[]): void {
  const dir = path.join(projects, `-fixtures-${project}`);
  mkdirSync(dir, { recursive: true });
  const cwd = `/fixtures/${project}`;
  writeFileSync(path.join(dir, `${id}.jsonl`), records.map((r) => JSON.stringify({ uuid: uuid(), sessionId: id, cwd, version: '2.1.333', ...r })).join('\n') + '\n');
}
const human = (at: string) => ({ type: 'user', timestamp: at, origin: { kind: 'human' }, message: { role: 'user', content: 'synthetic prompt' } });
const text = (at: string, msgId: string, t: string, extra: object = {}) => ({ type: 'assistant', timestamp: at, message: { id: msgId, model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] }, ...extra });
const toolUse = (at: string, msgId: string) => ({ type: 'assistant', timestamp: at, message: { id: msgId, model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: `tu-${msgId}`, name: 'Read', input: {} }] } });
const toolResult = (at: string, msgId: string) => ({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${msgId}`, content: 'x' }] } });

// Before the cutoff: one turn with an intermediate text, a tool call and a final text; one turn without text.
writeSession('project-a', 's-before', [
  human('2026-12-05T10:00:00.000Z'),
  text('2026-12-05T10:00:01.000Z', 'm1', "Let me look at the code."),
  toolUse('2026-12-05T10:00:02.000Z', 'm1'),
  toolResult('2026-12-05T10:00:03.000Z', 'm1'),
  text('2026-12-05T10:00:04.000Z', 'm2', 'Fixed it.\n\nHope this helps!'),
  text('2026-12-05T10:00:05.000Z', 'm2s', 'subagent text', { isSidechain: true }),
  { type: 'user', timestamp: '2026-12-05T10:01:00.000Z', isMeta: true, message: { role: 'user', content: 'meta' } },
  human('2026-12-05T10:02:00.000Z'),
  toolUse('2026-12-05T10:02:01.000Z', 'm3'),
]);
// After the cutoff: two turns in another project; the second reply spans two records of one message.
writeSession('project-b', 's-after', [
  human('2026-12-11T09:00:00.000Z'),
  text('2026-12-11T09:00:01.000Z', 'm4', 'Run `npm test`.\n\n1. Open\n2. Edit'),
  human('2026-12-11T09:05:00.000Z'),
  text('2026-12-11T09:05:01.000Z', 'm5', '- a\n- b\n- c'),
  text('2026-12-11T09:05:02.000Z', 'm5', '- d\n- e\n- f'),
  { type: 'assistant', timestamp: '2026-12-11T09:05:03.000Z', isApiErrorMessage: true, message: { id: 'm6', model: '<synthetic>', content: [{ type: 'text', text: 'API Error' }] } },
]);

describe('collectReplies', async () => {
  const replies = await collectReplies(findTranscriptFiles(config), projects);

  test('one reply per turn with text: the last main-thread text, not intermediate, subagent or error text', () => {
    assert.equal(replies.length, 3);
    const [first] = replies;
    assert.equal(first?.project, 'project-a');
    assert.equal(first?.traits.opener, false, 'the intermediate "Let me" text is not the reply');
    assert.equal(first?.traits.closer, true);
    assert.equal(first?.traits.chars, 'Fixed it.\n\nHope this helps!'.length);
  });

  test('records of one message are joined', () => {
    assert.equal(replies[2]?.traits.longList, true);
  });

  test('before/after split on the cutoff, counts only', () => {
    const r = buildStyleReport(replies, { cutoff: '2026-12-10T00:00:00.000Z', analyzer: 'test', anonymize: true });
    assert.equal(r.periods.before.turns, 1);
    assert.equal(r.periods.after.turns, 2);
    assert.equal(r.periods.before.shares.closer, 1);
    assert.equal(r.periods.after.shares.actionFirst, 0.5);
    assert.equal(r.periods.after.shares.numberedList, 0.5);
    assert.equal(r.periods.after.shares.longList, 0.5);
    assert.deepEqual(r.byProject, { 'project-1': { before: 1, after: 0 }, 'project-2': { before: 0, after: 2 } });
    const empty = buildStyleReport(replies, { cutoff: '2027-01-01T00:00:00.000Z', analyzer: 'test' });
    assert.equal(empty.periods.after.turns, 0);
    assert.equal(empty.periods.after.chars.median, null);
  });
});

describe('CLI --style', () => {
  test('writes style-<date>.md and .json without reply text', () => {
    const out = mkdtempSync(path.join(root, 'out-'));
    const r = spawnSync(process.execPath, [CLI, '--style', '--style-since', '2026-12-10', '--config-dir', config, '--out', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const files = readdirSync(out).sort();
    assert.equal(files.length, 2);
    assert.match(files[0] ?? '', /^style-\d{4}-\d{2}-\d{2}\.json$/);
    assert.match(files[1] ?? '', /^style-\d{4}-\d{2}-\d{2}\.md$/);
    const all = files.map((f) => readFileSync(path.join(out, f), 'utf8')).join('\n') + r.stdout;
    for (const banned of ['Hope this helps', 'Let me look', 'npm test', 'synthetic prompt', 'API Error']) assert.ok(!all.includes(banned), banned);
    const saved = JSON.parse(readFileSync(path.join(out, files[0]!), 'utf8'));
    assert.equal(saved.periods.after.turns, 2);
  });

  test('--style-since validates the date; it needs --style', () => {
    const bad = spawnSync(process.execPath, [CLI, '--style', '--style-since', '2026-13-45', '--config-dir', config], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /--style-since expects a date/);
    const alone = spawnSync(process.execPath, [CLI, '--style-since', '2026-12-10', '--config-dir', config], { encoding: 'utf8' });
    assert.equal(alone.status, 2);
    assert.match(alone.stderr, /only with --style/);
  });
});
