import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { expandHome } from './shared/harness-config.ts';

/**
 * Lead and workers on herdr (docs/stage-3-plan.md §8): starting a worker for one piece —
 * a branch and a linked worktree under `worktreeDir`, then a herdr terminal running the `worker` template
 * with the brief. Every `git` and `hc` call goes through `Run` (in production `runTool`, which strips the
 * session's herdr identity), so tests drive it with a fake `hc`.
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

/** The main checkout from `git worktree list --porcelain`. */
export function mainCheckout(porcelain: string): string | undefined {
  const line = porcelain.split(/\r?\n/).find((l) => l.startsWith('worktree '));
  return line ? line.slice('worktree '.length).trim() : undefined;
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
}

export type StartResult =
  | { ok: true; piece: Piece; terminal: string; cwd: string; brief: string; trust: 'answered' | 'not-asked'; notes: string[] }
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

export function startWorker(o: StartOptions, run: Run): StartResult {
  if (!(TYPES as readonly string[]).includes(o.type)) return { ok: false, reason: `type "${o.type}": use one of ${TYPES.join(', ')}` };
  const bad = nameProblem(o.name);
  if (bad) return { ok: false, reason: bad };
  if (!o.lead)
    return {
      ok: false,
      reason:
        'this session is not an hc terminal (no HC_TERMINAL_ID), so a worker would have nowhere to report. Start the lead with `hc run --bg --name <name> claude` (a pane opened in the herdr app is not an hc terminal).',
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

  if (existsSync(p.worktree)) return { ok: false, reason: `worktree folder already exists: ${p.worktree}` };
  if (run('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `refs/heads/${p.branch}`]).ok) return { ok: false, reason: `branch ${p.branch} already exists` };
  if (json(run('hc', ['get', p.name, '--json'])) !== undefined) return { ok: false, reason: `a herdr terminal named ${p.name} already exists` };

  if (!run('git', ['-C', root, 'worktree', 'add', '-b', p.branch, p.worktree], { timeoutMs: 60_000 }).ok)
    return { ok: false, reason: `git worktree add -b ${p.branch} ${p.worktree} failed` };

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
    // Roll back: nothing ran in the new worktree yet.
    run('git', ['-C', root, 'worktree', 'remove', p.worktree], { timeoutMs: 30_000 });
    run('git', ['-C', root, 'branch', '-d', p.branch]);
    return { ok: false, reason: 'hc run failed; the worktree and branch were removed again' };
  }

  const notes: string[] = [];
  let trust: 'answered' | 'not-asked' = 'not-asked';
  const wait = () => field(json(run('hc', ['wait', p.name, '--json', '--timeout', '20'], { timeoutMs: 40_000 })), 'status');
  if (wait() === 'blocked') {
    const screen = run('hc', ['read', p.name], { timeoutMs: 10_000 });
    const keys = screen.ok ? trustKeys(screen.stdout) : undefined;
    if (keys) {
      run('hc', ['keys', p.name, ...keys], { timeoutMs: 10_000 });
      trust = 'answered';
      wait();
      const after = run('hc', ['read', p.name], { timeoutMs: 10_000 });
      if (after.ok && trustKeys(after.stdout)) {
        notes.push(`the folder-trust prompt is still on screen: answer it with \`hc attach ${p.name}\`, then send the task again`);
      } else {
        const body = o.standingPrompt?.trim();
        const resent = run('hc', ['send', p.name, body ? `${body}\n\n${task}` : task], { timeoutMs: 10_000 }).ok;
        if (!resent) notes.push(`the task could not be sent again after the trust prompt: \`hc send ${p.name} "${task}"\``);
      }
    } else {
      notes.push(`the worker is waiting for input that is not the trust prompt: look with \`hc read ${p.name}\``);
    }
  }
  return { ok: true, piece: p, terminal, cwd, brief, trust, notes };
}

export function formatStart(r: StartResult): string {
  if (!r.ok) return `Worker not started: ${r.reason}\n`;
  const p = r.piece;
  const L = [
    `Worker started: ${p.name} (terminal ${r.terminal})`,
    `- branch: ${p.branch}`,
    `- worktree: ${p.worktree}`,
    `- brief: ${r.brief}`,
    `- herdr: space ${p.space}, tab ${p.tab}`,
    `- trust prompt: ${r.trust === 'answered' ? 'answered' : 'not asked'}`,
    ...r.notes.map((n) => `- note: ${n}`),
    `Wait for its report with \`hc wait --children any\`.`,
  ];
  return L.join('\n') + '\n';
}
