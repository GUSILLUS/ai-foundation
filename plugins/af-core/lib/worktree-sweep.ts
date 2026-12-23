/**
 * One-time cleanup of what removed worktrees and vanished temp folders left behind (docs/stage-3-plan.md §9):
 * Claude's transcript folders and the `unregistered/` data folders. Planning changes nothing. A folder is moved or
 * deleted only when the working folder it is named after is known for certain, is gone and has no live terminal; a
 * removed worktree moves only into the one repository that has its name and its branch. Of a transcript only the
 * `cwd` field is read.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { expandHome } from './shared/harness-config.ts';
import { dataDir, findMainCheckout, projectData, readRegistry, unregisteredDir } from './shared/project-registry.ts';
import { transcriptDir } from './worker-close.ts';
import { TYPES, type Run } from './worker.ts';
import { formatMove, measure, moveInto } from './worktree-data.ts';

export interface SweepOptions {
  claudeDir: string;
  env: NodeJS.ProcessEnv;
  worktreeDir: string;
  tempDirs: string[];
}

export interface SweepItem {
  kind: 'transcripts' | 'data';
  dir: string;
  /** The vanished working folder the item is named after. */
  cwd: string;
  files: number;
  bytes: number;
}

export interface SweepPlan {
  move: (SweepItem & { to: string })[];
  remove: SweepItem[];
  skip: { dir: string; reason: string }[];
}

const inside = (dir: string, p: string) => {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

const folders = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => path.join(dir, e.name))
        .sort()
    : [];

/** The `cwd` values of every transcript under `dir`; nothing else of an entry is kept. */
function cwdsIn(dir: string, out = new Set<string>()): Set<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) cwdsIn(file, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.includes('"cwd"')) continue;
        try {
          const cwd = (JSON.parse(line) as { cwd?: unknown }).cwd;
          if (typeof cwd === 'string' && path.isAbsolute(cwd)) out.add(path.resolve(cwd));
        } catch {
          // a torn line: skip it
        }
      }
    }
  }
  return out;
}

/** Working folders of live terminals, or undefined when herdr does not answer. */
function liveCwds(run: Run): string[] | undefined {
  const r = run('hc', ['ls', '--all', '--json']);
  if (!r.ok) return undefined;
  try {
    const list = (JSON.parse(r.stdout) as { terminals?: unknown }).terminals;
    if (!Array.isArray(list)) return undefined;
    return (list as { cwd?: unknown; state?: unknown }[]).filter((t) => t.state !== 'finished' && typeof t.cwd === 'string').map((t) => t.cwd as string);
  } catch {
    return undefined;
  }
}

/** Whether the repository has, or merged, `branch`: a ref, a HEAD reflog entry or a merge commit that names it. */
function hasBranch(root: string, branch: string, run: Run): boolean {
  const named = new RegExp(`(^|[\\s'"/:])${branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[\\s'":,)])`, 'm');
  return [
    ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'],
    ['reflog', 'show', '--format=%gs', 'HEAD'],
    ['log', '--all', '--merges', '--format=%s'],
  ].some((args) => {
    const r = run('git', ['-C', root, ...args]);
    return r.ok && named.test(r.stdout);
  });
}

/** The main checkout a removed worktree `<worktreeDir>/<repo>/<type>-<name>` belonged to, or why it is not certain. */
function mainOf(repo: string, piece: string, repos: string[], run: Run): { main: string } | { reason: string } {
  const m = new RegExp(`^(${TYPES.join('|')})-(.+)$`).exec(piece);
  if (!m) return { reason: 'not a worker worktree name (<type>-<name>)' };
  const branch = `${m[1]}/${m[2]}`;
  const hits = repos.filter((r) => path.basename(r) === repo && hasBranch(r, branch, run));
  if (hits.length === 1) return { main: hits[0]! };
  return { reason: `main checkout not identified: ${hits.length ? `${hits.length} repositories` : 'no known repository'} named ${repo} with branch ${branch}` };
}

export function planSweep(o: SweepOptions, run: Run): SweepPlan {
  const plan: SweepPlan = { move: [], remove: [], skip: [] };
  const transcripts = folders(path.join(o.claudeDir, 'projects')).map((dir) => ({ dir, cwds: cwdsIn(dir) }));
  const all = [...new Set(transcripts.flatMap((t) => [...t.cwds]))];
  const reg = readRegistry(dataDir(o.env));
  const known = [...all, ...(reg.ok ? reg.projects.flatMap((p) => p.paths) : [])];
  const repos = [...new Set(known.filter((c) => existsSync(c)).flatMap((c) => findMainCheckout(c) ?? []).map((r) => realpathSync(r)))];
  const live = liveCwds(run);
  const worktrees = path.resolve(expandHome(o.worktreeDir));

  const place = (kind: SweepItem['kind'], dir: string, names: string[]) => {
    const skip = (reason: string) => void plan.skip.push({ dir, reason });
    if (names.length !== 1) return skip(names.length ? `working folder ambiguous: ${names.join(', ')}` : 'working folder unknown');
    const cwd = names[0]!;
    if (existsSync(cwd)) return skip(`working folder still exists: ${cwd}`);
    if (!live) return skip('herdr did not answer (`hc ls`): live terminals cannot be ruled out');
    if (live.some((c) => path.resolve(c) === cwd || inside(cwd, c))) return skip(`a live terminal works in ${cwd}`);
    const item: SweepItem = { kind, dir, cwd, ...measure(dir) };
    if (inside(worktrees, cwd)) {
      const [repo, piece] = path.relative(worktrees, cwd).split(path.sep);
      if (!repo || !piece) return skip(`not a worktree folder: ${cwd}`);
      if (existsSync(path.join(worktrees, repo, piece))) return skip(`its worktree still exists: ${cwd}`);
      const found = mainOf(repo, piece, repos, run);
      if ('reason' in found) return skip(found.reason);
      const to = kind === 'transcripts' ? transcriptDir(o.claudeDir, found.main) : projectData(found.main, o.env).dir;
      return void plan.move.push({ ...item, to });
    }
    if (o.tempDirs.some((t) => inside(t, cwd))) return void plan.remove.push(item);
    skip(`not under the worktree or temp directory: ${cwd}`);
  };

  const slug = (cwd: string) => path.basename(unregisteredDir(cwd, o.env));
  for (const t of transcripts) {
    const encodes = (c: string) => transcriptDir(o.claudeDir, c) === t.dir;
    const own = [...t.cwds].filter(encodes);
    place('transcripts', t.dir, own.length ? own : all.filter(encodes));
  }
  for (const dir of folders(path.join(dataDir(o.env), 'unregistered'))) {
    place('data', dir, all.filter((c) => slug(c) === path.basename(dir)));
  }
  return plan;
}

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const total = (items: SweepItem[]) => `total: ${items.length} folder(s), ${items.reduce((n, i) => n + i.files, 0)} file(s), ${size(items.reduce((n, i) => n + i.bytes, 0))}`;
const line = (i: SweepItem) => `- ${i.dir} (${i.files} file(s), ${size(i.bytes)})`;

/** Names and sizes only. */
export function formatSweep(p: SweepPlan): string {
  return (
    [
      'Move into the main checkout (removed worktrees):',
      ...p.move.map((i) => `${line(i)} -> ${i.to}`),
      total(p.move),
      '',
      'Delete (vanished temp folders):',
      ...p.remove.map(line),
      total(p.remove),
      '',
      `Skipped (${p.skip.length}):`,
      ...p.skip.map((s) => `- ${s.dir}: ${s.reason}`),
    ].join('\n') + '\n'
  );
}

/** Deletes one leftover, or says why not. */
function removeLeftover(i: SweepItem, planned: Set<string>, run: Run): string | undefined {
  if (existsSync(i.cwd)) return `working folder exists again: ${i.cwd}`;
  if (i.kind === 'data') {
    rmSync(i.dir, { recursive: true, force: true });
    return undefined;
  }
  // `claude purge` takes every folder nested in the path, existing ones included: ask it first what it would delete.
  const purge = (flag: string) => run('claude', ['purge', i.cwd, flag], { timeoutMs: 60_000 });
  const dry = purge('--dry-run');
  if (!dry.ok) return `\`claude purge ${i.cwd} --dry-run\` failed`;
  const listed = [...dry.stdout.matchAll(/^\s*dir:\s+(.+?)\s*$/gm)].map((m) => m[1]!).filter((d) => path.dirname(d) === path.dirname(i.dir));
  if (!listed.includes(i.dir)) return `\`claude purge ${i.cwd} --dry-run\` does not list it`;
  const others = listed.filter((d) => !planned.has(d));
  if (others.length) return `\`claude purge ${i.cwd}\` would also delete ${others.join(', ')}`;
  // Claude's own command also drops the project's tasks, file history and settings entry.
  return purge('--yes').ok ? undefined : `\`claude purge ${i.cwd}\` failed`;
}

export function applySweep(p: SweepPlan, flags: { deleteTemp: boolean }, o: SweepOptions, run: Run): string {
  const out: string[] = [];
  for (const i of p.move) {
    const m = moveInto(i.dir, i.to);
    if (m) out.push(...formatMove(m));
  }
  if (!flags.deleteTemp) {
    if (p.remove.length) out.push(`- ${p.remove.length} temp leftover(s) kept: add --delete-temp to delete them`);
  } else {
    let deleted = 0;
    const planned = new Set(p.remove.map((i) => i.dir));
    // Deepest first: purging a folder also purges the folders nested in it, and their own purge would then fail.
    for (const i of [...p.remove].sort((x, y) => y.cwd.length - x.cwd.length)) {
      const problem = removeLeftover(i, planned, run);
      if (!existsSync(i.dir)) deleted++;
      else {
        planned.delete(i.dir); // kept: a parent's purge must not take it either
        out.push(`- ${problem ? `not deleted, ${problem}` : 'partly deleted, Claude kept some files'}: ${i.dir}`);
      }
    }
    out.push(`- deleted ${deleted} folder(s)`);
  }
  return out.join('\n') + '\n';
}
