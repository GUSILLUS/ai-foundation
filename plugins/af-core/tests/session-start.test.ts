import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import {
  CARD_LIMIT,
  SESSION_START_LIMIT,
  buildSessionContext,
  normalizePath,
  normalizeRemote,
  readRemotes,
  truncateCard,
} from '../lib/session-context.ts';

// Synthetic clients, projects and paths only.
const HOOK = path.join(import.meta.dirname, '..', 'hooks', 'session-start.ts');
const RULES = '# Rules\n\n1. Low noise.';

let tmp: string;
let data: string;
let work: string;

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'af-core-'));
  data = path.join(tmp, 'data');
  work = path.join(tmp, 'work');
  mkdirSync(data, { recursive: true });
  mkdirSync(work, { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function write(file: string, content: string | object): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

/** Repository without git: only .git/config with a remote. */
function makeRepo(name: string, url: string): string {
  const dir = path.join(work, name);
  write(path.join(dir, '.git', 'config'), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
  return dir;
}

function registry(projects: object[]): void {
  write(path.join(data, 'projects.json'), { version: 1, projects });
}

const env = () => ({ AF_DATA_DIR: data });
const build = (cwd: string | undefined) =>
  buildSessionContext({ hook_event_name: 'SessionStart', source: 'startup', ...(cwd ? { cwd } : {}) }, { rules: RULES, env: env() });
const text = (o: ReturnType<typeof build>) => (o.kind === 'context' ? o.text : '');
const notice = (o: ReturnType<typeof build>) => (o.kind === 'context' ? o.notice : undefined);

describe('remotes and paths', () => {
  test('remote normalization', () => {
    for (const url of [
      'git@github.com:Acme/Portal.git',
      'https://github.com/acme/portal',
      'https://user@github.com/acme/portal.git/',
      'ssh://git@github.com:22/acme/portal.git',
    ]) {
      assert.equal(normalizeRemote(url), 'github.com/acme/portal', url);
    }
  });

  test('origin first among remotes', () => {
    const cfg = '[remote "upstream"]\n\turl = https://example.com/u/x\n[remote "origin"]\n\turl = https://example.com/o/x\n[branch "main"]\n\turl = nope\n';
    assert.deepEqual(readRemotes(cfg), ['https://example.com/o/x', 'https://example.com/u/x']);
  });

  test('Windows paths compare case-insensitively', () => {
    assert.equal(normalizePath('C:\\Work\\Portal\\', 'win32'), 'c:/work/portal');
    assert.equal(normalizePath('/work/Portal/', 'linux'), '/work/Portal');
  });
});

describe('context at session start', () => {
  test('project registered by remote — rules + card + path to knowledge', () => {
    const repo = makeRepo('portal', 'git@github.com:acme/portal.git');
    registry([{ client: 'acme', project: 'portal', remotes: ['github.com/acme/portal'] }]);
    write(path.join(data, 'projects', 'acme', 'portal', 'context.md'), '# acme/portal\n\nStack: synthetic.');
    const o = build(path.join(repo, 'src', 'deep'));
    assert.equal(o.kind, 'context');
    assert.match(text(o), /^# Rules/);
    assert.match(text(o), /# Project acme\/portal\n\n# acme\/portal\n\nStack: synthetic\./);
    assert.ok(text(o).includes(path.join(data, 'projects', 'acme', '_shared', 'knowledge')));
    assert.equal(notice(o), undefined);
  });

  test('remotes as a string instead of an array (PowerShell 5.1)', () => {
    const repo = makeRepo('portal', 'https://github.com/acme/portal.git');
    registry([{ client: 'acme', project: 'portal', remotes: 'https://github.com/acme/portal.git' }]);
    write(path.join(data, 'projects', 'acme', 'portal', 'context.md'), 'card');
    assert.match(text(build(repo)), /# Project acme\/portal/);
  });

  test('worktree finds the shared config via commondir', () => {
    const main = makeRepo('portal', 'https://github.com/acme/portal.git');
    const wtGit = path.join(main, '.git', 'worktrees', 'feat');
    write(path.join(wtGit, 'commondir'), '../..\n');
    const wt = path.join(work, 'portal-feat');
    write(path.join(wt, '.git'), `gitdir: ${wtGit}\n`);
    registry([{ client: 'acme', project: 'portal', remotes: ['github.com/acme/portal'] }]);
    write(path.join(data, 'projects', 'acme', 'portal', 'context.md'), 'card');
    assert.match(text(build(wt)), /# Project acme\/portal/);
  });

  test('by path when there is no remote', () => {
    const dir = path.join(work, 'no-git');
    mkdirSync(dir);
    registry([{ client: 'acme', project: 'local', paths: [dir] }]);
    write(path.join(data, 'projects', 'acme', 'local', 'context.md'), 'card');
    assert.match(text(build(dir)), /# Project acme\/local/);
  });

  test('unregistered folder — only rules and a hint, no other project\'s card', () => {
    const repo = makeRepo('other', 'https://github.com/zeta/other');
    registry([{ client: 'acme', project: 'portal', remotes: ['github.com/acme/portal'] }]);
    write(path.join(data, 'projects', 'acme', 'portal', 'context.md'), 'SECRET CARD');
    const o = build(repo);
    assert.match(text(o), /not registered/);
    assert.ok(!text(o).includes('SECRET'));
    assert.equal(notice(o), undefined);
  });

  test('unregistered repository — registration offered once, then only the hint', () => {
    const repo = makeRepo('offer', 'https://github.com/zeta/offer');
    registry([{ client: 'acme', project: 'portal', remotes: ['github.com/acme/portal'] }]);
    const first = text(build(repo));
    assert.match(first, /offer the user in one line to register/);
    assert.match(first, /af-core:project-knowledge/);
    const second = text(build(path.join(repo)));
    assert.match(second, /not registered/);
    assert.doesNotMatch(second, /offer the user/);
  });

  test('linked worktree (a worker) — no offer', () => {
    const dir = path.join(work, 'wt-feat');
    mkdirSync(dir, { recursive: true });
    write(path.join(dir, '.git'), 'gitdir: /somewhere/.git/worktrees/wt-feat\n');
    registry([{ client: 'acme', project: 'portal', remotes: ['github.com/acme/portal'] }]);
    const t = text(build(dir));
    assert.match(t, /not registered/);
    assert.doesNotMatch(t, /offer the user/);
  });

  test('unregistered folder outside a repository — no offer', () => {
    const dir = path.join(work, 'plain-folder');
    mkdirSync(dir, { recursive: true });
    registry([{ client: 'acme', project: 'portal', remotes: ['github.com/acme/portal'] }]);
    assert.doesNotMatch(text(build(dir)), /offer the user/);
  });

  test('no registry — rules and a hint without a warning', () => {
    const o = build(makeRepo('x', 'https://github.com/acme/x'));
    assert.match(text(o), /no project registry yet/);
    assert.equal(notice(o), undefined);
  });

  test('broken registry — rules and a warning for the user', () => {
    write(path.join(data, 'projects.json'), '{ broken');
    const o = build(work);
    assert.equal(text(o), RULES);
    assert.match(notice(o) ?? '', /not valid JSON/);
  });

  test('unsafe names in the registry are rejected', () => {
    registry([{ client: '../evil', project: 'p', paths: [work] }]);
    assert.match(notice(build(work)) ?? '', /slug/);
  });

  test('ambiguous remote — no card', () => {
    const repo = makeRepo('portal', 'https://github.com/acme/portal');
    registry([
      { client: 'acme', project: 'a', remotes: ['github.com/acme/portal'] },
      { client: 'beta', project: 'b', remotes: ['github.com/acme/portal'] },
    ]);
    const o = build(repo);
    assert.equal(text(o), RULES);
    assert.match(notice(o) ?? '', /several projects/);
  });

  test('project without a card — warning', () => {
    const repo = makeRepo('portal', 'https://github.com/acme/portal');
    registry([{ client: 'acme', project: 'portal', remotes: ['github.com/acme/portal'] }]);
    assert.match(notice(build(repo)) ?? '', /no project card for acme\/portal yet/);
  });

  test('a long card is cut at a section, the total limit holds', () => {
    const repo = makeRepo('portal', 'https://github.com/acme/portal');
    registry([{ client: 'acme', project: 'portal', remotes: ['github.com/acme/portal'] }]);
    const card = `# acme/portal\n\n## First\n${'a'.repeat(4_000)}\n\n## Second\n${'b'.repeat(4_000)}\n`;
    write(path.join(data, 'projects', 'acme', 'portal', 'context.md'), card);
    const o = build(repo);
    assert.ok(text(o).includes('## First'));
    assert.ok(!text(o).includes('## Second'));
    assert.match(text(o), /Card cut/);
    assert.match(notice(o) ?? '', /cut/);
    assert.ok(text(o).length <= SESSION_START_LIMIT);
  });

  test('truncateCard without sections cuts at the limit', () => {
    const r = truncateCard('x'.repeat(CARD_LIMIT + 10));
    assert.equal(r.truncated, true);
    assert.equal(r.text.length, CARD_LIMIT);
  });
});

describe('hook as a process', () => {
  const run = (stdin: string) =>
    spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', env: { ...process.env, AF_DATA_DIR: data }, timeout: 20_000 });

  test('real global rules and SessionStart JSON output, exit 0', () => {
    const r = run(JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: work }));
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(out.hookSpecificOutput.additionalContext, /AI Foundation — working rules/);
    // A bare slash command has no words to take the language from: fallback, never the card's language.
    assert.match(out.hookSpecificOutput.additionalContext, /bare slash command\) — their previous message's language, otherwise English\. Never infer it from the card/);
    // The response style forbids preambles; starting any skill (ours or third-party) is the one exception.
    assert.match(out.hookSpecificOutput.additionalContext, /When starting any skill, ours or third-party, open with one line: "Using <skill> to <purpose>"/);
  });

  test('broken input — degradation, exit 0', () => {
    const r = run('not json');
    assert.equal(r.status, 0);
    assert.match(JSON.parse(r.stdout).systemMessage, /^\[af-core\/session-start\] check skipped/);
  });
});
