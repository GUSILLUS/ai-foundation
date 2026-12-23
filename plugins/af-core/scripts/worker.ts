#!/usr/bin/env node
/**
 * Lead and workers on herdr (docs/stage-3-plan.md §8, §9). Called by the lead as
 * `node ${CLAUDE_PLUGIN_ROOT}/scripts/worker.ts <command> …`.
 *
 *   start --type <type> --name <name> --brief <file>
 *       branch <type>/<name>, worktree <worktreeDir>/<repo>/<type>-<name>, then a herdr terminal running
 *       the `worker` template with the brief; answers Claude's folder-trust prompt when it appears.
 *   scout --name <name> --task <question>
 *       a read-only `scout` template terminal in the main checkout (outside git: in the current folder), in a new tab of the lead's own herdr space,
 *       with the lead as parent; no branch, no worktree. Its answer comes back with `hc send`.
 *   close <branch>
 *       ends the herdr terminals started in the branch's worktree (after "Review passed", none working);
 *       worktree and branch stay. Terminals opened by hand are left and listed.
 *   remove <branch>
 *       close, then `git worktree remove` and `git branch -d`; only for a merged branch with a clean worktree. The
 *       removed worktree's transcripts then move into the main checkout's transcript folder.
 *   sweep [--apply [--delete-temp]]
 *       the one-time cleanup of leftovers of earlier removed worktrees and vanished temp folders (lib/worktree-sweep.ts);
 *       without --apply it only lists; --apply moves, --delete-temp also deletes the temp leftovers.
 *
 * Exit: 0 — done; 1 — refused (the reason is printed); 2 — bad flags.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { templatesDir } from '../lib/roles.ts';
import { loadHarnessConfig } from '../lib/shared/harness-config.ts';
import { herdrTerminal, runTool } from '../lib/shared/hook-runtime.ts';
import { closeWorker, defaultClaudeDir, formatCleanup, removeWorker } from '../lib/worker-close.ts';
import { applySweep, formatSweep, planSweep } from '../lib/worktree-sweep.ts';
import { formatScout, formatStart, startScout, startWorker, templateBody } from '../lib/worker.ts';

const USAGE = 'usage: worker.ts start --type <type> --name <name> --brief <file> | scout --name <name> --task <question> | close <branch> | remove <branch> | sweep [--apply [--delete-temp]]\n';
const [command, ...rest] = process.argv.slice(2);

if (command === 'close' || command === 'remove') {
  if (rest.length !== 1 || !rest[0] || rest[0].startsWith('-')) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const o = { branch: rest[0], cwd: process.cwd(), claudeDir: defaultClaudeDir() };
  const r = command === 'close' ? closeWorker(o, runTool) : removeWorker(o, runTool);
  process.stdout.write(formatCleanup(command, o.branch, r));
  process.exit(r.ok ? 0 : 1);
}

if (command === 'sweep') {
  if (rest.some((a) => a !== '--apply' && a !== '--delete-temp') || (rest.includes('--delete-temp') && !rest.includes('--apply'))) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const temps = [tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp'])].flatMap((t) => [t, realpathSync(t)]);
  const o = { claudeDir: defaultClaudeDir(), env: process.env, worktreeDir: loadHarnessConfig().worktreeDir, tempDirs: [...new Set(temps)] };
  const plan = planSweep(o, runTool);
  process.stdout.write(formatSweep(plan));
  if (rest.includes('--apply')) process.stdout.write(`\nApplied:\n${applySweep(plan, { deleteTemp: rest.includes('--delete-temp') }, o, runTool)}`);
  else process.stdout.write('\nNothing was changed. `--apply` moves; `--apply --delete-temp` also deletes the temp leftovers.\n');
  process.exit(0);
}

/** A role template's body, or undefined when the template is not installed. */
const standing = (role: string): string | undefined => {
  try {
    return templateBody(readFileSync(path.join(templatesDir(), `${role}.md`), 'utf8'));
  } catch {
    return undefined;
  }
};

if (command === 'scout') {
  let v: { name?: string; task?: string };
  try {
    ({ values: v } = parseArgs({ args: rest, options: { name: { type: 'string' }, task: { type: 'string' } } }));
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(2);
  }
  if (!v.name || !v.task) {
    process.stderr.write('scout needs --name and --task\n');
    process.exit(2);
  }
  const r = startScout({ name: v.name, task: v.task, cwd: process.cwd(), lead: herdrTerminal(), standingPrompt: standing('scout') }, runTool);
  process.stdout.write(formatScout(r));
  process.exit(r.ok ? 0 : 1);
}

if (command !== 'start') {
  process.stderr.write(USAGE);
  process.exit(2);
}

let values: { type?: string; name?: string; brief?: string };
try {
  ({ values } = parseArgs({ args: rest, options: { type: { type: 'string' }, name: { type: 'string' }, brief: { type: 'string' } } }));
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(2);
}
if (!values.type || !values.name || !values.brief) {
  process.stderr.write('start needs --type, --name and --brief\n');
  process.exit(2);
}

const config = loadHarnessConfig();
const result = startWorker(
  {
    type: values.type,
    name: values.name,
    brief: values.brief,
    cwd: process.cwd(),
    lead: herdrTerminal(),
    worktreeDir: config.worktreeDir,
    include: config.worker.include,
    standingPrompt: standing('worker'),
  },
  runTool,
);
process.stdout.write(formatStart(result));
process.exit(result.ok ? 0 : 1);
