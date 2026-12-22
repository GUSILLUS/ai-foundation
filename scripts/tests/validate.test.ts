import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeBin } from '../checks/claude.ts';
import { run } from '../lib/proc.ts';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { writeValidateLog } from '../lib/validate-log.ts';
import { dataDirFor, makeFakeRepo, runValidate, type FakeRepo } from './helpers/fake-repo.ts';

/** Our checks that need neither Claude Code, node_modules nor nested tests. */
const OWN = ['--only', 'manifests,skills,budget,hooks,secrets,fixtures'];

let repo: FakeRepo;
beforeEach(() => {
  repo = makeFakeRepo();
});
afterEach(() => repo.cleanup());

function expectFail(fragment: string | RegExp): void {
  const r = runValidate(repo.root, OWN);
  assert.equal(r.code, 1, `expected exit code 1, output:\n${r.out}`);
  if (typeof fragment === 'string') assert.ok(r.out.includes(fragment), `no "${fragment}" in the output:\n${r.out}`);
  else assert.match(r.out, fragment);
}

test('a clean synthetic repository passes our checks', () => {
  const r = runValidate(repo.root, OWN);
  assert.equal(r.code, 0, r.out);
});

describe('manifests', () => {
  test('broken JSON in plugin.json', () => {
    repo.write('plugins/af-core/.claude-plugin/plugin.json', '{ "name": "af-core", ');
    expectFail('plugins/af-core/.claude-plugin/plugin.json: invalid JSON');
  });

  test('version is not semver', () => {
    repo.write('plugins/af-core/.claude-plugin/plugin.json', { name: 'af-core', version: 'banana', license: 'MIT', description: 'x' });
    expectFail('not semver');
  });

  test('name does not match the folder', () => {
    repo.write('plugins/af-core/.claude-plugin/plugin.json', { name: 'af-kernel', version: '0.1.0', license: 'MIT', description: 'x' });
    expectFail('does not match the folder name');
  });

  test('version in a marketplace entry', () => {
    repo.write('.claude-plugin/marketplace.json', {
      name: 'fake-market',
      owner: { name: 'T' },
      plugins: [
        { name: 'af-core', source: './plugins/af-core', version: '0.1.0', description: 'c' },
        { name: 'af-metrics', source: './plugins/af-metrics', description: 'm' },
      ],
    });
    expectFail('version is set only in plugin.json');
  });

  test('plugin folder without a marketplace entry', () => {
    repo.write('plugins/af-extra/.claude-plugin/plugin.json', { name: 'af-extra', version: '0.1.0', license: 'MIT', description: 'x' });
    expectFail('plugins/af-extra: no entry');
  });

  test('name without the af- prefix', () => {
    repo.write('plugins/core/.claude-plugin/plugin.json', { name: 'core', version: '0.1.0', license: 'MIT', description: 'x' });
    expectFail('must start with "af-"');
  });

  test('backslash in a path', () => {
    repo.write('plugins/af-core/.claude-plugin/plugin.json', {
      name: 'af-core', version: '0.1.0', license: 'MIT', description: 'x', skills: ['.\\extra'],
    });
    expectFail('backslash in skills[0]');
  });
});

describe('inter-plugin dependencies', () => {
  const metrics = (deps: unknown) => ({ name: 'af-metrics', version: '0.1.0', license: 'MIT', description: 'x', dependencies: deps });

  test('af-core cannot have dependencies', () => {
    repo.write('plugins/af-core/.claude-plugin/plugin.json', {
      name: 'af-core', version: '0.1.0', license: 'MIT', description: 'x', dependencies: [{ name: 'af-metrics', version: '>=0.1.0' }],
    });
    expectFail('af-core depends on nothing');
  });

  test('a dependency without a minimum version', () => {
    repo.write('plugins/af-metrics/.claude-plugin/plugin.json', metrics(['af-core']));
    expectFail('give a minimum version');
  });

  test('a minimum version newer than the existing one', () => {
    repo.write('plugins/af-metrics/.claude-plugin/plugin.json', metrics([{ name: 'af-core', version: '>=9.0.0' }]));
    expectFail('newer than the current af-core 0.1.0');
  });

  test('a valid dependency passes', () => {
    repo.write('plugins/af-metrics/.claude-plugin/plugin.json', metrics([{ name: 'af-core', version: '>=0.1.0' }]));
    assert.equal(runValidate(repo.root, OWN).code, 0);
  });
});

describe('skills', () => {
  test('a description longer than 1536 characters', () => {
    repo.write('plugins/af-core/skills/long/SKILL.md', `---\nname: long\ndescription: ${'a'.repeat(1600)}\n---\nBody\n`);
    expectFail(/1600 characters, limit 1536/);
  });

  test('a skill without frontmatter', () => {
    repo.write('plugins/af-core/skills/bare/SKILL.md', '# Bare\n');
    expectFail('frontmatter is missing');
  });

  test('a valid skill passes', () => {
    repo.write('plugins/af-core/skills/ok/SKILL.md', '---\nname: ok\ndescription: Short description\n---\nBody\n');
    assert.equal(runValidate(repo.root, OWN).code, 0);
  });

  test('name does not match the folder', () => {
    repo.write('plugins/af-core/skills/folder/SKILL.md', '---\nname: other\ndescription: d\n---\nBody\n');
    expectFail('name "other" does not match the folder "folder"');
  });

  test('link to a missing file — markdown and backticks', () => {
    repo.write('plugins/af-core/skills/refs/SKILL.md', '---\nname: refs\ndescription: d\n---\nSee the [guide](references/guide.md).\n');
    expectFail('SKILL.md:5: link to a missing file references/guide.md');
    repo.write('plugins/af-core/skills/refs/SKILL.md', '---\nname: refs\ndescription: d\n---\nRun `scripts/run.ts`.\n');
    expectFail('link to a missing file scripts/run.ts');
  });

  test('a link in a reference file resolves from that file', () => {
    repo.write('plugins/af-core/skills/refs/SKILL.md', '---\nname: refs\ndescription: d\n---\n[guide](references/guide.md)\n');
    repo.write('plugins/af-core/skills/refs/references/guide.md', '[back](../SKILL.md), [out](missing.md)\n');
    expectFail('references/guide.md:1: link to a missing file missing.md');
  });

  test('unclosed code block', () => {
    repo.write('plugins/af-core/skills/fence/SKILL.md', '---\nname: fence\ndescription: d\n---\n```ts\nconst a = 1;\n');
    expectFail('SKILL.md:5: unclosed code block');
  });

  test('links inside a code block, external links and anchors are not checked', () => {
    repo.write(
      'plugins/af-core/skills/ok2/SKILL.md',
      '---\nname: ok2\ndescription: d\n---\n```md\n[x](references/none.md)\n```\n[doc](https://example.com) [a](#top) [p](${CLAUDE_SKILL_DIR}/x.md)\n',
    );
    assert.equal(runValidate(repo.root, OWN).code, 0, runValidate(repo.root, OWN).out);
  });
});

describe('context budget', () => {
  test('exceeding it — a warning, not an error', () => {
    repo.write('plugins/af-core/context/global-rules.md', 'x'.repeat(2_500));
    repo.write('plugins/af-core/templates/context.md', 'y'.repeat(8_000));
    const r = runValidate(repo.root, ['--only', 'budget']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /global rules — 2500 characters, limit 2000/);
    assert.match(r.out, /project card template — 8000 characters, limit 6000/);
    assert.match(r.out, /10500 characters in total — over the SessionStart limit 10000/);
  });

  test('within the budget — no warnings', () => {
    repo.write('plugins/af-core/context/global-rules.md', 'x'.repeat(1_000));
    const r = runValidate(repo.root, ['--only', 'budget']);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /⚠/);
    assert.match(r.out, /1000 \/ 10000 characters/);
  });
});

describe('hooks', () => {
  const hooks = (hook: object) => ({ hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', ...hook }] }] } });

  test('shell form is forbidden', () => {
    repo.write('plugins/af-core/hooks/hooks.json', hooks({ command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/x.ts"', timeout: 5 }));
    expectFail('exec form required');
  });

  test('no timeout', () => {
    repo.write('plugins/af-core/hooks/x.ts', 'export {};\n');
    repo.write('plugins/af-core/hooks/hooks.json', hooks({ command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/x.ts'] }));
    expectFail('an explicit timeout');
  });

  test('script does not exist', () => {
    repo.write('plugins/af-core/hooks/hooks.json', hooks({ command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/missing.ts'], timeout: 5 }));
    expectFail('file hooks/missing.ts does not exist');
  });

  test('a plugin with hooks needs its own package.json with type module', () => {
    repo.write('plugins/af-core/hooks/x.ts', 'export {};\n');
    repo.write('plugins/af-core/hooks/hooks.json', hooks({ command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/x.ts'], timeout: 5 }));
    repo.write('plugins/af-core/package.json', { private: true });
    expectFail('plugins/af-core/package.json: "type": "module" is required');
    rmSync(path.join(repo.root, 'plugins/af-core/package.json'));
    expectFail('plugins/af-core/package.json: "type": "module" is required');
  });

  test('a valid hook passes', () => {
    repo.write('plugins/af-core/hooks/x.ts', 'export {};\n');
    repo.write('plugins/af-core/hooks/hooks.json', hooks({ command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/x.ts'], timeout: 5 }));
    assert.equal(runValidate(repo.root, OWN).code, 0);
  });
});

describe('secrets', () => {
  // Fake values are assembled at runtime so the repository has no secret-like strings.
  const fakeGithub = 'gh' + 'p_' + 'A1b2C3d4'.repeat(5);

  test('.env file is forbidden', () => {
    repo.write('.env', 'X=1\n');
    expectFail('.env: environment file');
  });

  test('a token in a file is found and the value is not printed', () => {
    repo.write('notes.md', `token here: ${fakeGithub}\n`);
    const r = runValidate(repo.root, OWN);
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes('notes.md:1: GitHub token'), r.out);
    assert.ok(!r.out.includes(fakeGithub), 'the secret value reached the output');
  });

  test('a line with the allow marker is skipped', () => {
    repo.write('notes.md', `example ${fakeGithub} af-validate:allow-secret\n`);
    assert.equal(runValidate(repo.root, OWN).code, 0);
  });
});

describe('fixtures', () => {
  const fx = 'plugins/af-core/tests/fixtures/';

  test('synthetic values pass', () => {
    repo.write(`${fx}ok.json`, {
      session_id: '00000000-0000-4000-8000-000000000001',
      cwd: '/fixtures/project-a',
      win: 'C:\\fixtures\\project-a\\.env',
      rel: 'config/.env.local',
      timestamp: '2026-11-20T10:00:00.000Z',
      model: 'claude-opus-5-5',
      text: '<fixture>',
      tokens: 42,
    });
    repo.write(`${fx}ok.jsonl`, '{"type":"user","message":{"content":"<fixture>"}}\n{"type":"assistant"}\n');
    assert.equal(runValidate(repo.root, OWN).code, 0);
  });

  test('a real path fails and the value is not printed', () => {
    const secretPath = ['', 'home', 'ivan', 'client-x', 'src', 'a.ts'].join('/');
    repo.write(`${fx}real.json`, { tool_input: { file_path: secretPath } });
    const r = runValidate(repo.root, OWN);
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes('real.json → tool_input.file_path: absolute path outside /fixtures/'), r.out);
    assert.ok(!r.out.includes('client-x'), 'the value reached the output');
  });

  test('a Windows path outside C:/fixtures fails', () => {
    repo.write(`${fx}win.json`, { cwd: 'D:\\Work\\client' });
    expectFail('win.json → cwd: absolute path outside /fixtures/');
  });

  test('an e-mail fails', () => {
    repo.write(`${fx}mail.jsonl`, JSON.stringify({ userEmail: ['someone', 'example.com'].join('@') }) + '\n');
    expectFail('mail.jsonl:1 → userEmail: e-mail');
  });

  test('free text instead of a placeholder fails', () => {
    repo.write(`${fx}text.json`, { message: { content: 'please refactor the billing module' } });
    expectFail('text.json → message.content: free text');
  });
});

/** Stage 1 checklist item: validate fails on a deliberately broken manifest — via Claude Code too. */
describe('claude plugin validate', () => {
  const v = run(claudeBin(), ['--version'], { cwd: process.cwd(), timeoutMs: 30_000 });
  const available = !v.error && v.code === 0;
  const opts = available ? {} : { skip: 'Claude Code CLI unavailable (it is installed in CI)' };

  test('a valid repository passes', opts, () => {
    const r = runValidate(repo.root, ['--only', 'claude']);
    assert.equal(r.code, 0, r.out);
  });

  test('a broken manifest fails', opts, () => {
    repo.write('plugins/af-core/.claude-plugin/plugin.json', { name: 'af-core', version: '0.1.0', homepage: 'not a url' });
    const r = runValidate(repo.root, ['--only', 'claude']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /homepage/);
  });
});

describe('validate log', () => {
  const logs = () => {
    const dir = path.join(dataDirFor(repo.root), 'metrics');
    return { last: path.join(dir, 'validate-last.txt'), failed: path.join(dir, 'validate-last-failed.txt') };
  };

  test('a passing run keeps its full output with each check time; no failed log', () => {
    const r = runValidate(repo.root, OWN);
    assert.equal(r.code, 0, r.out);
    const text = readFileSync(logs().last, 'utf8');
    assert.match(text, /validate\.ts --root .* --only manifests,skills/);
    assert.match(text, /\[manifests\].* — \d+\.\d s/);
    assert.match(text, /All checks passed/);
    assert.ok(!existsSync(logs().failed));
    assert.ok(r.out.includes(`Full output: ${logs().last}`), r.out);
  });

  test('a failed run is kept in the failed log; a passing rerun does not erase it', () => {
    repo.write('plugins/af-core/.claude-plugin/plugin.json', '{ "name": "af-core", ');
    assert.equal(runValidate(repo.root, OWN).code, 1);
    assert.match(readFileSync(logs().failed, 'utf8'), /✘ .*invalid JSON/);
    repo.write('plugins/af-core/.claude-plugin/plugin.json', { name: 'af-core', version: '0.1.0', license: 'MIT', description: 'x' });
    assert.equal(runValidate(repo.root, OWN).code, 0);
    assert.match(readFileSync(logs().last, 'utf8'), /All checks passed/);
    assert.match(readFileSync(logs().failed, 'utf8'), /invalid JSON/);
  });

  test('a log that cannot be written is reported, not thrown', () => {
    const blocker = `${dataDirFor(repo.root)}-file`;
    writeFileSync(blocker, 'not a folder');
    try {
      const r = writeValidateLog('x', true, { AF_DATA_DIR: blocker });
      assert.ok('error' in r);
    } finally {
      rmSync(blocker, { force: true });
    }
  });
});
