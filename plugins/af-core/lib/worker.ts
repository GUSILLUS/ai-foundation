import { constants, copyFileSync, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG, expandHome } from './shared/harness-config.ts';
import { worktreeOf } from './worker-close.ts';

/**
 * Lead and workers on herdr (docs/stage-3-plan.md §8): starting a worker for one piece —
 * a branch and a linked worktree under `worktreeDir`, then a herdr terminal running the `worker` template
 * with the brief — and a read-only scout (`startScout`), which needs neither. Every `git` and `hc` call goes through `Run` (in production `runTool`, which strips the
 * session's herdr identity), so tests drive it with a fake `hc`.
 *
 * A follow-up on a closed piece (its worker closed, worktree and branch kept) reuses that worktree: `start` with the
 * same type and name starts a new worker there with the same labels, once no live terminal works in it.
 */

export const TYPES = ['feat', 'fix', 'refactor', 'chore', 'docs', 'test', 'investigate'] as const;
export type PieceType = (typeof TYPES)[number];

export type Run = (cmd: string, args: string[], opts?: { cwd?: string; timeoutMs?: number }) => { ok: true; stdout: string } | { ok: false };

export interface Piece {
  type: PieceType;
  name: string;
  /** `<type>/<name>` */
  branch: string;
  /** Main checkout: the first `worktree` line of `git worktree list --porcelain`. */
  root: string;
  repo: string;
  /** `<worktreeDir>/<repo>/<type>-<name>` */
  worktree: string;
  /** herdr labels: `wt-<repo>-<type>-<name>` and `tb-<name>`. */
  space: string;
  tab: string;
}

/** Why a worker name is refused, or undefined. hc allows 1–32 of `a-z 0-9 - _` and refuses id-shaped names (`t1`, `t1b`). */
export function nameProblem(name: string): string | undefined {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) return `name "${name}": use 1–32 of a-z, 0-9 and -, starting with a letter or digit`;
  if (/^t\d+[a-z]?$/.test(name)) return `name "${name}" looks like a herdr terminal id; pick a descriptive one`;
  return undefined;
}

/** The main checkout from `git worktree list --porcelain`, in the native form (git prints `C:/…` on Windows). */
export function mainCheckout(porcelain: string): string | undefined {
  const line = porcelain.split(/\r?\n/).find((l) => l.startsWith('worktree '));
  return line ? path.resolve(line.slice('worktree '.length).trim()) : undefined;
}

export function piece(root: string, type: PieceType, name: string, worktreeDir: string): Piece {
  const repo = path.basename(root);
  return {
    type,
    name,
    branch: `${type}/${name}`,
    root,
    repo,
    worktree: path.join(expandHome(worktreeDir), repo, `${type}-${name}`),
    space: `wt-${repo}-${type}-${name}`,
    tab: `tb-${name}`,
  };
}

/** A template's body: the text after its `---` front matter. */
export function templateBody(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return (m ? text.slice(m[0].length) : text).trim();
}

export const TRUST_YES = 'Yes, I trust this folder';

/**
 * Keys that accept Claude's folder-trust prompt on this screen, or undefined when the screen does not show it.
 * The cursor (`❯`) starts on "No, exit"; the keys move it to the "Yes" option by position, then press enter.
 */
export function trustKeys(screen: string): string[] | undefined {
  const lines = screen.split(/\r?\n/);
  const yes = lines.findIndex((l) => l.includes(TRUST_YES));
  if (yes < 0) return undefined;
  const options = lines.slice(Math.max(0, yes - 3), yes + 4);
  const cur = options.findIndex((l) => /^\s*❯/.test(l));
  if (cur < 0) return undefined;
  const offset = Math.max(0, yes - 3) + cur - yes;
  const move = offset < 0 ? Array<string>(-offset).fill('down') : Array<string>(offset).fill('up');
  return [...move, 'enter'];
}

export interface StartOptions {
  type: string;
  name: string;
  brief: string;
  /** The lead's working folder; the worker starts in the same subfolder of its worktree. */
  cwd: string;
  /** The lead's hc terminal id (HC_TERMINAL_ID): the worker's parent, where its reports go. */
  lead: string | undefined;
  worktreeDir: string;
  /**
   * The `worker` template's body. herdr types body + task into Claude once it is ready; the folder-trust prompt
   * swallows that message, so after answering the prompt it is sent again. Missing → the task line alone.
   */
  standingPrompt?: string;
  /** Config `worker.include`: patterns for git-ignored files to copy when the main checkout has no `.worktreeinclude`. */
  include?: string[];
}

export type StartResult =
  | {
      ok: true;
      piece: Piece;
      terminal: string;
      cwd: string;
      brief: string;
      worktree: 'created' | 'reused';
      trust: 'answered' | 'not-asked';
      /** Git-ignored files copied from the main checkout, relative paths. */
      copied: string[];
      notes: string[];
    }
  | { ok: false; reason: string };

const json = (r: ReturnType<Run>): unknown => {
  if (!r.ok) return undefined;
  try {
    return JSON.parse(r.stdout);
  } catch {
    return undefined;
  }
};
const field = (o: unknown, k: string): unknown => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined);

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const inside = (dir: string, p: string) => {
  const rel = path.relative(real(dir), real(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Whether an existing piece can be reused: its branch is checked out in a linked worktree at exactly the expected
 * path, and no live herdr terminal works in it. Otherwise the refusal, naming the condition that failed.
 */
function reuseProblem(p: Piece, porcelain: string, hasBranch: boolean, run: Run): string | undefined {
  const folder = existsSync(p.worktree);
  if (!hasBranch) return `worktree folder already exists: ${p.worktree}`;
  const wt = worktreeOf(porcelain, p.branch);
  if (!wt) return folder ? `worktree folder already exists and is not the worktree of ${p.branch}: ${p.worktree}` : `branch ${p.branch} already exists`;
  if (!folder || real(wt) !== real(p.worktree)) return `branch ${p.branch} already exists, checked out at ${wt}, not ${p.worktree}`;
  const terminals = field(json(run('hc', ['ls', '--all', '--json'])), 'terminals');
  if (!Array.isArray(terminals)) return 'herdr did not answer (`hc ls`), so the worktree cannot be checked for a live worker';
  const live = terminals.find((t) => field(t, 'state') === 'live' && typeof field(t, 'cwd') === 'string' && inside(p.worktree, field(t, 'cwd') as string));
  if (live) {
    const who = field(live, 'name') ?? field(live, 'address');
    return `terminal ${String(who)} is still live in ${p.worktree}: close it first (\`worker.ts close ${p.branch}\`)`;
  }
  return undefined;
}

/**
 * After `hc run`: when the terminal is blocked on Claude's folder-trust prompt, answers it from the screen and sends
 * the first message (template body + task) again, since the prompt swallowed it. Anything worth telling goes to `notes`.
 */
function answerTrust(name: string, task: string, standingPrompt: string | undefined, notes: string[], run: Run): 'answered' | 'not-asked' {
  let trust: 'answered' | 'not-asked' = 'not-asked';
  const wait = () => field(json(run('hc', ['wait', name, '--json', '--timeout', '20'], { timeoutMs: 40_000 })), 'status');
  if (wait() === 'blocked') {
    const screen = run('hc', ['read', name], { timeoutMs: 10_000 });
    const keys = screen.ok ? trustKeys(screen.stdout) : undefined;
    if (keys) {
      run('hc', ['keys', name, ...keys], { timeoutMs: 10_000 });
      trust = 'answered';
      wait();
      const after = run('hc', ['read', name], { timeoutMs: 10_000 });
      if (after.ok && trustKeys(after.stdout)) {
        notes.push(`the folder-trust prompt is still on screen: answer it with \`hc attach ${name}\`, then send the task again`);
      } else {
        const body = standingPrompt?.trim();
        const resent = run('hc', ['send', name, body ? `${body}\n\n${task}` : task], { timeoutMs: 10_000 }).ok;
        if (!resent) notes.push(`the task could not be sent again after the trust prompt: \`hc send ${name} "${task}"\``);
      }
    } else {
      notes.push(`the terminal is waiting for input that is not the trust prompt: look with \`hc read ${name}\``);
    }
  }
  return trust;
}

export type CopyFile = (src: string, dest: string) => void;

/** Copies one file; refuses to overwrite (a file that appeared meanwhile stays). Follows a symlink: the copy is a file. */
const copyNew: CopyFile = (src, dest) => {
  mkdirSync(path.dirname(dest), { recursive: true });
  copyFileSync(src, dest, constants.COPYFILE_EXCL);
};

/** Pathspec arguments per `git ls-files` call: well under the Windows command-line limit. */
const ARG_CHARS = 8_000;

/**
 * Git-ignored files of the main checkout that a worktree needs (`.env`): Claude Code's `.worktreeinclude` convention
 * (gitignore syntax, ADR 0001). Patterns come from `<root>/.worktreeinclude` when it exists, else from `include`
 * (config `worker.include`). Candidates are the ignored files git lists with `--directory`, so an ignored folder
 * (`node_modules/`) is one entry and is never walked or copied; tracked and non-ignored files are never candidates.
 * Each candidate that matches the patterns and is missing in the worktree is copied; an existing file is never
 * overwritten. Only names are handled here, never content. Anything that fails becomes a note.
 */
export function copyIgnored(
  root: string,
  worktree: string,
  include: readonly string[],
  run: Run,
  notes: string[],
  copy: CopyFile = copyNew,
): string[] {
  const own = path.join(root, '.worktreeinclude');
  const fromFile = existsSync(own);
  const patterns = fromFile ? [`--exclude-from=${own}`] : include.flatMap((x) => ['-x', x]);
  if (!patterns.length) return [];
  const ignored = run('git', ['-C', root, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { timeoutMs: 30_000 });
  if (!ignored.ok) {
    notes.push('ignored files were not copied: git could not list them');
    return [];
  }
  const files = ignored.stdout.split('\0').filter((f) => f && !f.endsWith('/'));
  // The same listing with only the patterns, limited to the candidates (literal pathspecs), keeps those that match.
  const matched: string[] = [];
  const batches: string[][] = [];
  let size = ARG_CHARS;
  for (const f of files) {
    if (size + f.length > ARG_CHARS) {
      batches.push([]);
      size = 0;
    }
    batches.at(-1)!.push(f);
    size += f.length + 1;
  }
  for (const batch of batches) {
    const m = run('git', ['--literal-pathspecs', '-C', root, 'ls-files', '-z', '--others', '--ignored', ...patterns, '--', ...batch], { timeoutMs: 30_000 });
    if (!m.ok) {
      notes.push(`ignored files were not copied: git could not match them against ${fromFile ? '.worktreeinclude' : 'worker.include'}`);
      return [];
    }
    matched.push(...m.stdout.split('\0').filter(Boolean));
  }
  const copied: string[] = [];
  const failed: string[] = [];
  for (const rel of matched) {
    const dest = path.join(worktree, rel);
    if (existsSync(dest)) continue;
    try {
      copy(path.join(root, rel), dest);
      copied.push(rel);
    } catch {
      failed.push(rel);
    }
  }
  if (failed.length) notes.push(`could not copy ignored files: ${failed.join(', ')}`);
  return copied;
}

export function startWorker(o: StartOptions, run: Run): StartResult {
  if (!(TYPES as readonly string[]).includes(o.type)) return { ok: false, reason: `type "${o.type}": use one of ${TYPES.join(', ')}` };
  const bad = nameProblem(o.name);
  if (bad) return { ok: false, reason: bad };
  if (!o.lead)
    return {
      ok: false,
      reason:
        'this session is not an hc terminal (no HC_TERMINAL_ID), so a worker would have nowhere to report. Open the lead in a herdr-app terminal (a herdr TUI pane is not an hc terminal).',
    };
  const brief = path.resolve(o.cwd, o.brief);
  if (!existsSync(brief) || !statSync(brief).isFile()) return { ok: false, reason: `brief not found: ${brief}` };

  const templates = field(json(run('hc', ['templates', '--json'])), 'templates');
  const hasWorker = Array.isArray(templates) && templates.some((t) => t === 'worker' || field(t, 'name') === 'worker');
  if (!hasWorker) return { ok: false, reason: 'herdr has no `worker` template: run /af-core:setup and apply it' };

  const list = run('git', ['-C', o.cwd, 'worktree', 'list', '--porcelain']);
  const root = list.ok ? mainCheckout(list.stdout) : undefined;
  if (!root) return { ok: false, reason: `not inside a git repository: ${o.cwd}` };
  const p = piece(root, o.type as PieceType, o.name, o.worktreeDir);

  // A closed piece (worktree and branch kept) is reused; anything else in the way is refused.
  const hasBranch = run('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `refs/heads/${p.branch}`]).ok;
  const reused = hasBranch || existsSync(p.worktree);
  if (reused) {
    const problem = reuseProblem(p, list.ok ? list.stdout : '', hasBranch, run);
    if (problem) return { ok: false, reason: problem };
  }
  if (json(run('hc', ['get', p.name, '--json'])) !== undefined)
    return { ok: false, reason: `a herdr terminal named ${p.name} already exists${reused ? ': close it first' : ''}` };

  const notes: string[] = [];
  if (reused) {
    const status = run('git', ['-C', p.worktree, 'status', '--porcelain']);
    if (status.ok && status.stdout.trim()) notes.push('the reused worktree has uncommitted changes; the worker continues with them');
  } else if (!run('git', ['-C', root, 'worktree', 'add', '-b', p.branch, p.worktree], { timeoutMs: 60_000 }).ok)
    return { ok: false, reason: `git worktree add -b ${p.branch} ${p.worktree} failed` };

  // Before `hc run`: the worker's Claude starts with `.env` and the like in place. Never fails the start (principle 6).
  let copied: string[] = [];
  try {
    copied = copyIgnored(root, p.worktree, o.include ?? DEFAULT_CONFIG.worker.include, run, notes);
  } catch {
    notes.push('ignored files were not copied: unexpected error');
  }

  // Same subfolder as the lead, when the worktree has it.
  const top = run('git', ['-C', o.cwd, 'rev-parse', '--show-toplevel']);
  const rel = top.ok ? path.relative(top.stdout.trim(), o.cwd) : '';
  const sub = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(p.worktree, rel) : p.worktree;
  const cwd = existsSync(sub) ? sub : p.worktree;

  const task = `Read the brief ${brief} and do exactly that task.`;
  const started = json(
    run(
      'hc',
      [
        'run', '--bg', '--json', '--rm', '--outlive-parent',
        '--parent', o.lead,
        '--name', p.name,
        '--cwd', cwd,
        '--label', `herdr.space=${p.space}`,
        '--label', `herdr.tab=${p.tab}`,
        '--label', 'harness.role=worker',
        'worker', task,
      ],
      { timeoutMs: 30_000 },
    ),
  );
  const terminal = field(started, 'address');
  if (typeof terminal !== 'string') {
    // A slow `hc run` may still have started the terminal: never remove a worktree under it.
    if (json(run('hc', ['get', p.name, '--json'])) !== undefined)
      return { ok: false, reason: `hc run did not answer in time, but terminal ${p.name} exists: check it with \`hc read ${p.name}\`; worktree ${p.worktree} was kept` };
    if (reused) return { ok: false, reason: `hc run failed; the reused worktree ${p.worktree} and branch ${p.branch} were kept` };
    // Roll back: nothing ran in the new worktree yet.
    run('git', ['-C', root, 'worktree', 'remove', p.worktree], { timeoutMs: 30_000 });
    run('git', ['-C', root, 'branch', '-d', p.branch]);
    return { ok: false, reason: 'hc run failed; the worktree and branch were removed again' };
  }

  const trust = answerTrust(p.name, task, o.standingPrompt, notes, run);
  return { ok: true, piece: p, terminal, cwd, brief, worktree: reused ? 'reused' : 'created', trust, copied, notes };
}

export function formatStart(r: StartResult): string {
  if (!r.ok) return `Worker not started: ${r.reason}\n`;
  const p = r.piece;
  const L = [
    `Worker started: ${p.name} (terminal ${r.terminal})`,
    `- branch: ${p.branch}`,
    `- worktree: ${p.worktree} (${r.worktree})`,
    `- brief: ${r.brief}`,
    `- herdr: space ${p.space}, tab ${p.tab}`,
    `- trust prompt: ${r.trust === 'answered' ? 'answered' : 'not asked'}`,
    ...(r.copied.length ? [`- copied ignored files: ${r.copied.join(', ')}`] : []),
    ...r.notes.map((n) => `- note: ${n}`),
    `Wait for its report with \`hc wait --children any\`.`,
  ];
  return L.join('\n') + '\n';
}

export interface ScoutOptions {
  name: string;
  /** The question, sent as the task line. */
  task: string;
  /** The lead's working folder: the scout runs in this repository's main checkout, or here when it is not in one. */
  cwd: string;
  lead: string | undefined;
  /** The `scout` template's body, for the resend after the folder-trust prompt. */
  standingPrompt?: string;
}

export type ScoutResult =
  | { ok: true; name: string; terminal: string; cwd: string; space: string; tab: string; trust: 'answered' | 'not-asked'; notes: string[] }
  | { ok: false; reason: string };

/**
 * A scout (ADR 0008 T12; plan §8): a read-only helper for one lookup. It runs the herdr `scout` template in the main
 * checkout (outside a git repository: in the lead's own folder), in a new tab of the lead's own space (`herdr.space` from `hc get <lead>`), with the lead as parent — no
 * branch, no worktree. Its answer comes back with `hc send`; the lead waits with `hc wait --children any`.
 */
export function startScout(o: ScoutOptions, run: Run): ScoutResult {
  const bad = nameProblem(o.name);
  if (bad) return { ok: false, reason: bad };
  const task = o.task.trim();
  if (!task) return { ok: false, reason: 'the question (--task) is empty' };
  if (!o.lead)
    return { ok: false, reason: 'this session is not an hc terminal (no HC_TERMINAL_ID), so a scout would have nowhere to report. Open the lead in a herdr-app terminal.' };

  const templates = field(json(run('hc', ['templates', '--json'])), 'templates');
  const has = Array.isArray(templates) && templates.some((t) => t === 'scout' || field(t, 'name') === 'scout');
  if (!has) return { ok: false, reason: 'herdr has no `scout` template: run /af-core:setup and apply it' };

  const list = run('git', ['-C', o.cwd, 'worktree', 'list', '--porcelain']);
  const cwd = (list.ok ? mainCheckout(list.stdout) : undefined) ?? path.resolve(o.cwd);

  const labels = field(json(run('hc', ['get', o.lead, '--json'])), 'labels');
  const space = field(labels, 'herdr.space');
  if (typeof space !== 'string' || !space)
    return { ok: false, reason: `the lead terminal ${o.lead} has no herdr.space label (or herdr did not answer), so the scout would not show in the app` };
  if (json(run('hc', ['get', o.name, '--json'])) !== undefined) return { ok: false, reason: `a herdr terminal named ${o.name} already exists: pick another name or end it with \`hc kill ${o.name}\`` };

  const tab = `tb-${o.name}`;
  const started = json(
    run(
      'hc',
      [
        'run', '--bg', '--json', '--rm',
        '--parent', o.lead,
        '--name', o.name,
        '--cwd', cwd,
        '--label', `herdr.space=${space}`,
        '--label', `herdr.tab=${tab}`,
        '--label', 'harness.role=scout',
        'scout', task,
      ],
      { timeoutMs: 30_000 },
    ),
  );
  const terminal = field(started, 'address');
  if (typeof terminal !== 'string') {
    if (json(run('hc', ['get', o.name, '--json'])) !== undefined)
      return { ok: false, reason: `hc run did not answer in time, but terminal ${o.name} exists: check it with \`hc read ${o.name}\`` };
    return { ok: false, reason: 'hc run failed' };
  }
  const notes: string[] = [];
  const trust = answerTrust(o.name, task, o.standingPrompt, notes, run);
  return { ok: true, name: o.name, terminal, cwd, space, tab, trust, notes };
}

export function formatScout(r: ScoutResult): string {
  if (!r.ok) return `Scout not started: ${r.reason}\n`;
  const L = [
    `Scout started: ${r.name} (terminal ${r.terminal}), read-only in ${r.cwd}`,
    `- herdr: space ${r.space}, tab ${r.tab}`,
    `- trust prompt: ${r.trust === 'answered' ? 'answered' : 'not asked'}`,
    ...r.notes.map((n) => `- note: ${n}`),
    `Wait for its answer with \`hc wait --children any\`; check its \`path:line\` or source URLs against the source. Follow-up: \`hc send ${r.name} "<question>"\`; done: \`hc kill ${r.name}\`.`,
  ];
  return L.join('\n') + '\n';
}
