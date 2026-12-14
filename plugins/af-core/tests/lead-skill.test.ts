import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

// The lead skill's templates against the contracts in ADR 0008 T6/T7 and stage-3-plan §8.
const PLUGIN = path.join(import.meta.dirname, '..');
const SKILL_DIR = path.join(PLUGIN, 'skills', 'lead');
const read = (...p: string[]) => readFileSync(path.join(...p), 'utf8');

const skill = read(SKILL_DIR, 'SKILL.md');
const brief = read(SKILL_DIR, 'assets', 'brief.md');
const ledger = read(SKILL_DIR, 'assets', 'ledger-section.md');
const rules = read(PLUGIN, 'context', 'lead-rules.md');
const worker = read(PLUGIN, 'templates', 'roles', 'worker.md');

/** The state chain `a` → `b` → … as a list, from the first such chain in a text. */
function states(text: string): string[] {
  const chain = /`[^`]+`(?:\s*→\s*`[^`]+`)+/.exec(text);
  assert.ok(chain, 'no state chain found');
  return [...chain[0].matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);
}

const REPORT_PARTS = ['what changed', 'files', 'how it was verified', 'real result', 'what was not done', 'open questions'];

describe('lead skill', () => {
  test('the brief template has every T7 section, in order', () => {
    const headings = [...brief.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    assert.deepEqual(headings, [
      "User's request, word for word",
      'Goal',
      'Files in scope',
      'Out of scope',
      'Acceptance criteria',
      'Verify command',
      'What the lead already knows',
      'Rules for this piece',
    ]);
    assert.match(brief, /Do not commit before the lead sends a message starting with "Review passed"/);
    assert.match(brief, /hc send <lead id>/);
  });

  test('the ledger section template has every §8 field', () => {
    assert.match(ledger, /^## <type>\/<name>$/m);
    const fields = [...ledger.matchAll(/^- (\w+): /gm)].map((m) => m[1]);
    assert.deepEqual(fields, ['worker', 'worktree', 'brief', 'verify', 'state']);
    assert.match(ledger, /^- worker: .*\(terminal <id>\)$/m);
  });

  test('the ledger states in the skill match the lead rules', () => {
    const fromRules = states(rules);
    assert.deepEqual(fromRules, ['working', 'findings round N', 'review passed', 'committed <sha>', 'merged']);
    assert.deepEqual(states(skill), fromRules);
    assert.match(ledger, new RegExp(`^- state: ${fromRules[0]}$`, 'm'));
  });

  test('the report contract is the same in the skill and the worker template', () => {
    for (const part of REPORT_PARTS) {
      assert.ok(skill.includes(part), `skill misses "${part}"`);
      assert.ok(worker.includes(part), `worker template misses "${part}"`);
    }
  });

  test('the skill covers findings and takeover and points to its templates', () => {
    assert.match(skill, /path:line — the problem — a concrete failure scenario/);
    for (const step of ['git worktree list', 'hc ls --all --json', 'The lead moved: report to', 'hc read']) assert.ok(skill.includes(step), step);
    assert.ok(skill.includes('`assets/brief.md`') && skill.includes('`assets/ledger-section.md`'));
  });

  test('the skill uses the paths from the lead rules, not a hard-coded data folder', () => {
    assert.doesNotMatch(skill, /ai-foundation-data/);
    assert.doesNotMatch(brief + ledger, /ai-foundation-data/);
  });

  test('the lead rules point to the skill', () => {
    assert.match(rules, /`af-core:lead` skill/);
  });
});
