import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import {
  CARD_END,
  CARD_START,
  GEN_START,
  autoMemoryDir,
  buildIndex,
  lintRecords,
  locate,
  parseFrontmatter,
  readRecords,
  registerProject,
  staleness,
  updateCardKnowledge,
} from '../lib/knowledge.ts';

// Synthetic clients, projects and paths only.
const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'knowledge.ts');
let tmp: string;
let data: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'af-knowledge-'));
  data = path.join(tmp, 'data');
  env = { AF_DATA_DIR: data, CLAUDE_CONFIG_DIR: path.join(tmp, 'claude') };
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function repo(name: string, url?: string): string {
  const dir = path.join(tmp, 'work', name);
  mkdirSync(dir, { recursive: true });
  if (url) write(path.join(dir, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`);
  return dir;
}

const record = (fm: string, body = 'Text.') => `---\n${fm}\n---\n\n${body}\n`;

describe('frontmatter', () => {
  test('strings, inline lists and block lists', () => {
    const { fields } = parseFrontmatter('---\nsummary: "Deploy"\naliases: [deploy, release]\nsources:\n  - a.yml:1\n  - from the user\n---\n');
    assert.deepEqual(fields, { summary: 'Deploy', aliases: ['deploy', 'release'], sources: ['a.yml:1', 'from the user'] });
  });
});

describe('registration', () => {
  test('new project by remote; again — the existing entry unchanged', () => {
    const dir = repo('portal', 'git@github.com:acme/portal.git');
    const r1 = registerProject(dir, 'acme', 'portal', env);
    assert.ok(r1.ok && r1.created, JSON.stringify(r1));
    const before = readFileSync(path.join(data, 'projects.json'), 'utf8');
    const r2 = registerProject(dir, 'acme', 'other', env);
    assert.ok(r2.ok && !r2.created);
    assert.match(r2.message, /already registered as acme\/portal/);
    assert.equal(readFileSync(path.join(data, 'projects.json'), 'utf8'), before);
  });

  test('without git — by path; extra registry fields are kept', () => {
    write(path.join(data, 'projects.json'), JSON.stringify({ version: 1, note: 'mine', projects: [] }));
    const r = registerProject(repo('local'), 'acme', 'local', env);
    assert.ok(r.ok && r.created);
    const reg = JSON.parse(readFileSync(path.join(data, 'projects.json'), 'utf8'));
    assert.equal(reg.note, 'mine');
    assert.equal(reg.projects[0].paths.length, 1);
  });

  test('a broken registry is not overwritten', () => {
    write(path.join(data, 'projects.json'), '{ broken');
    const r = registerProject(repo('x', 'https://github.com/acme/x'), 'acme', 'x', env);
    assert.equal(r.ok, false);
    assert.equal(readFileSync(path.join(data, 'projects.json'), 'utf8'), '{ broken');
  });

  test('bad names and _shared are rejected', () => {
    const dir = repo('x', 'https://github.com/acme/x');
    assert.equal(registerProject(dir, '../evil', 'x', env).ok, false);
    assert.equal(registerProject(dir, 'acme', '_shared', env).ok, false);
  });

  test('same name with another remote — refused', () => {
    registerProject(repo('a', 'https://github.com/acme/a'), 'acme', 'portal', env);
    const r = registerProject(repo('b', 'https://github.com/acme/b'), 'acme', 'portal', env);
    assert.equal(r.ok, false);
  });
});

describe('knowledge tree', () => {
  const setup = () => {
    const loc = locate({ client: 'acme', project: 'portal' }, env);
    write(
      path.join(loc.knowledgeDir, 'features', 'checkout', 'overview.md'),
      record('summary: How checkout works\ntype: feature\nsources: [src/checkout.ts:1]\nverified: 2026-11-21 abc1234'),
    );
    write(path.join(loc.knowledgeDir, 'features', 'checkout', 'edge-cases.md'), record('summary: Edge cases\ntype: edge-case'));
    write(path.join(loc.knowledgeDir, '_inbox', 'c1.md'), record('target: features/checkout/overview.md'));
    write(path.join(loc.sharedDir, 'process', 'deploy.md'), record('summary: Deploy to prod\ntype: process\nsources: [ci.yml:3]'));
    return loc;
  };

  test('records without service files; field checks', () => {
    const loc = setup();
    const recs = readRecords(loc.knowledgeDir);
    assert.deepEqual(recs.map((r) => r.rel), ['features/checkout/edge-cases.md', 'features/checkout/overview.md']);
    assert.deepEqual(lintRecords(recs), ['features/checkout/edge-cases.md: no sources']);
  });

  test('_topic.md keeps the hand-written paragraph, _index.md — the tree with a stale mark', () => {
    const loc = setup();
    const topic = path.join(loc.knowledgeDir, 'features', '_topic.md');
    write(topic, `# features\n\nProduct features.\n\n${GEN_START}\nold\n<!-- af:generated:end -->\n`);
    buildIndex(loc.knowledgeDir, new Map([['features/checkout/overview.md', { rel: 'features/checkout/overview.md', state: 'stale' as const }]]));
    const t = readFileSync(topic, 'utf8');
    assert.match(t, /Product features\./);
    assert.match(t, /\[\[features\/checkout\/_topic\]\]/);
    assert.ok(!t.includes('old'));
    const idx = readFileSync(path.join(loc.knowledgeDir, '_index.md'), 'utf8');
    assert.match(idx, /- \*\*features\/\*\* — Product features\./);
    assert.match(idx, /\[\[features\/checkout\/overview\]\] — How checkout works ⚠ may be stale/);
    assert.ok(existsSync(path.join(loc.knowledgeDir, 'features', 'checkout', '_topic.md')));
  });

  test('the card\'s Knowledge section between markers; the rest of the card is unchanged', () => {
    const loc = setup();
    write(loc.cardFile, `# acme/portal\n\n## Stack\n\nTS\n\n## Knowledge\n\n${CARD_START}\nold\n${CARD_END}\n\n## After\n`);
    assert.ok(updateCardKnowledge(loc));
    const card = readFileSync(loc.cardFile, 'utf8');
    assert.match(card, /## Stack\n\nTS/);
    assert.match(card, /Project:\n- \*\*features\/\*\* \(checkout\)/);
    assert.match(card, /Client shared:\n- \*\*process\/\*\* \(deploy\)/);
    assert.match(card, /## After/);
  });

  test('staleness by git: a file under paths changed after the commit', () => {
    const dir = repo('git-real');
    const git = (...a: string[]) =>
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@fixtures.invalid', '-C', dir, ...a], { encoding: 'utf8' });
    git('init', '-q');
    write(path.join(dir, 'src', 'a.ts'), '1\n');
    git('add', '-A');
    git('commit', '-qm', 'one');
    const base = git('rev-parse', '--short', 'HEAD').stdout.trim();
    const k = path.join(tmp, 'k');
    write(path.join(k, 'a.md'), record(`summary: a\ntype: flow\nsources: [x]\npaths: [src/**]\nverified: 2026-11-21 ${base}`));
    write(path.join(k, 'b.md'), record('summary: b\ntype: flow\nsources: [x]'));
    assert.deepEqual(staleness(readRecords(k), dir).map((s) => s.state), ['fresh', 'unknown']);
    write(path.join(dir, 'src', 'a.ts'), '2\n');
    git('commit', '-qam', 'two');
    assert.equal(staleness(readRecords(k), dir)[0]?.state, 'stale');
  });
});

test('auto memory: folder by repository root, shared for worktrees', () => {
  const main = repo('portal', 'https://github.com/acme/portal');
  const expected = path.join(tmp, 'claude', 'projects', main.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
  assert.equal(autoMemoryDir(path.join(main, 'src'), env), expected);
  const wtGit = path.join(main, '.git', 'worktrees', 'feat');
  write(path.join(wtGit, 'commondir'), '../..\n');
  const wt = path.join(tmp, 'work', 'portal-feat');
  write(path.join(wt, '.git'), `gitdir: ${wtGit}\n`);
  assert.equal(autoMemoryDir(wt, env), expected);
});

describe('script', () => {
  const run = (cwd: string, ...args: string[]) =>
    spawnSync(process.execPath, [SCRIPT, ...args, '--cwd', cwd], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 20_000 });

  test('where → register → where → index; always exit 0', () => {
    const dir = repo('portal', 'https://github.com/acme/portal.git');
    let r = run(dir, 'where');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /no projects\.json yet/);
    r = run(dir, 'register', '--client', 'acme', '--project', 'portal');
    assert.match(r.stdout, /registered acme\/portal by remote github\.com\/acme\/portal/);
    r = run(dir, 'where');
    assert.match(r.stdout, /Project: acme\/portal \(found by remote\)/);
    assert.match(r.stdout, /Card: none/);
    r = run(dir, 'index');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /No card yet/);
  });

  test('unknown command and no arguments — text, exit 0', () => {
    const dir = repo('x');
    assert.equal(run(dir, 'nope').status, 0);
    assert.match(run(dir, 'register').stdout, /--client and --project are required/);
  });
});
