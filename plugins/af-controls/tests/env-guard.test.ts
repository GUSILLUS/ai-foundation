import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DENY_REASON, isEnvFile } from '../lib/env-guard.ts';

const HOOK = path.join(import.meta.dirname, '..', 'hooks', 'env-guard.ts');
const fixture = (name: string) => readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');

// A temporary data folder: denials and degradations are written to the event log, never to the real ~/ai-foundation-data.
const DATA = mkdtempSync(path.join(tmpdir(), 'af-env-guard-'));
const EVENTS = path.join(DATA, 'metrics', 'events.jsonl');

/** Run the hook the way Claude Code does: node + script, input on stdin. */
function runHook(stdin: string): { code: number | null; out: Record<string, any> | null; raw: string } {
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', timeout: 10_000, env: { ...process.env, AF_DATA_DIR: DATA } });
  const raw = r.stdout.trim();
  return { code: r.status, out: raw ? JSON.parse(raw) : null, raw: raw + r.stderr };
}

const decision = (out: Record<string, any> | null) => out?.hookSpecificOutput?.permissionDecision;

describe('env-guard: normal path', () => {
  for (const name of ['read-normal', 'read-env-example', 'bash-command']) {
    test(`${name} — allowed without output`, () => {
      const r = runHook(fixture(`${name}.json`));
      assert.equal(r.code, 0, r.raw);
      assert.equal(r.out, null, r.raw);
    });
  }
});

describe('env-guard: blocking', () => {
  for (const name of ['read-env', 'read-env-local-relative', 'edit-env-windows', 'write-production-env']) {
    test(`${name} — deny with a reason`, () => {
      const r = runHook(fixture(`${name}.json`));
      assert.equal(r.code, 0, r.raw);
      assert.equal(decision(r.out), 'deny', r.raw);
      assert.equal(r.out?.hookSpecificOutput?.permissionDecisionReason, `[af-controls/env-guard] ${DENY_REASON}`);
    });
  }
});

describe('env-guard: degradation — exit 0, the action is not blocked, the user sees a message', () => {
  const cases: Array<[string, string]> = [
    ['broken JSON', fixture('broken.json.txt')],
    ['empty input', ''],
    ['no tool_name', fixture('no-tool-name.json')],
    ['no file path', fixture('read-no-path.json')],
  ];
  for (const [label, stdin] of cases) {
    test(label, () => {
      const r = runHook(stdin);
      assert.equal(r.code, 0, r.raw);
      assert.equal(decision(r.out), undefined, r.raw);
      assert.match(r.out?.systemMessage ?? '', /^\[af-controls\/env-guard\] check skipped/, r.raw);
    });
  }
});

test('isEnvFile: edge cases of names', () => {
  for (const f of ['.env', '.env.local', '.env.production', 'app/.ENV', 'prod.env', '.envrc', 'C:\\x\\.env.test']) assert.equal(isEnvFile(f), true, f);
  for (const f of ['.env.example', '.env.sample', '.env.template', '.env.dist', 'env.ts', 'environment.md', '.env-notes', 'src/.env/readme.md']) {
    assert.equal(isEnvFile(f), false, f);
  }
});

describe('env-guard: event log', () => {
  test('a denial is logged once with its rule, without the path', () => {
    const before = existsSync(EVENTS) ? readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean).length : 0;
    runHook(fixture('read-env.json'));
    const lines = readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, before + 1);
    const ev = JSON.parse(lines.at(-1)!);
    assert.equal(ev.plugin, 'af-controls');
    assert.equal(ev.hook, 'env-guard');
    assert.equal(ev.kind, 'deny');
    assert.equal(ev.rule, 'secrets-file');
    assert.ok(!lines.at(-1)!.includes('.env'), 'the event must not contain the file path');
  });
});
