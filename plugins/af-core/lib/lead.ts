import { existsSync } from 'node:fs';
import path from 'node:path';
import { expandHome } from './shared/harness-config.ts';
import { dataDir, projectDir, readRegistry, resolveProject, unregisteredDir } from './shared/project-registry.ts';
import { mainCheckout, type Run } from './worker.ts';

/**
 * The lead at session start (docs/stage-3-plan.md §8, step 3c): who is the lead, the lead rules, start housekeeping.
 *
 * A session is the lead when it runs in an hc terminal (`HC_TERMINAL_ID`) with no parent and no `harness.role=worker`
 * label. Inside a git repository it leads workers; anywhere else it is a research lead, which only starts scouts. The
 * af-controls guard denies the Agent tool to both, so both must get rules with a working scout command
 * (af-controls/tests/lead-agreement.test.ts). Outside herdr nobody is a lead. Every `hc` and `git` call goes through `Run`
 * (in production `runTool`, which strips the session's herdr identity), so tests drive it with a fake `hc`.
 */

export const ROLE_LABEL = 'harness.role';

export type Role =
  | { kind: 'none' }
  | { kind: 'worker' }
  | { kind: 'unknown'; reason: string }
  | { kind: 'lead'; terminal: string; root: string; porcelain: string }
  | { kind: 'research-lead'; terminal: string };

const json = (r: ReturnType<Run>): unknown => {
  if (!r.ok) return undefined;
  try {
    return JSON.parse(r.stdout);
  } catch {
    return undefined;
  }
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const filled = (v: unknown) => typeof v === 'string' && v !== '';

const inside = (dir: string, p: string) => {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** The role of the session in `cwd` whose hc terminal id is `terminal` (undefined outside herdr). */
export function sessionRole(cwd: string, terminal: string | undefined, run: Run): Role {
  if (!terminal) return { kind: 'none' };
  const g = obj(json(run('hc', ['get', terminal, '--json'])));
  if (typeof g.address !== 'string') return { kind: 'unknown', reason: `herdr did not describe terminal ${terminal}` };
  if (filled(g.parent) || obj(g.labels)[ROLE_LABEL] === 'worker') return { kind: 'worker' };
  const list = run('git', ['-C', cwd, 'worktree', 'list', '--porcelain']);
  const root = list.ok ? mainCheckout(list.stdout) : undefined;
  if (!list.ok || !root) return { kind: 'research-lead', terminal }; // not a repository: no pieces, only research
  return { kind: 'lead', terminal, root, porcelain: list.stdout };
}

/** The project's data folder: the registered project's, else `unregistered/<main checkout>`. */
export function leadDataDir(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const reg = readRegistry(dataDir(env));
  if (reg.ok) {
    const res = resolveProject(root, reg.projects);
    if (res.kind === 'found') return projectDir(res.entry, env);
  }
  return unregisteredDir(root, env);
}

export interface Housekeeping {
  /** Linked worktrees under `worktreeDir` with uncommitted changes: path, branch and changed-entry count. */
  dirty: { worktree: string; branch: string | undefined; changed: number }[];
  /** Finished harness terminals removed with `hc rm`. */
  removed: string[];
  /** Problems that skipped part of the housekeeping. */
  skipped: string[];
}

/** Linked worktrees of the repository (every `worktree` block after the main checkout). */
function linkedWorktrees(porcelain: string): { worktree: string; branch: string | undefined }[] {
  return porcelain
    .split(/\r?\n\r?\n/)
    .slice(1)
    .map((block) => {
      const lines = block.split(/\r?\n/);
      const wt = lines.find((l) => l.startsWith('worktree '));
      const br = lines.find((l) => l.startsWith('branch '));
      return wt ? { worktree: path.resolve(wt.slice('worktree '.length).trim()), branch: br?.slice('branch refs/heads/'.length).trim() } : undefined;
    })
    .filter((x): x is { worktree: string; branch: string | undefined } => x !== undefined);
}

/**
 * Start housekeeping: list herdr worktrees of this repository with uncommitted changes; remove finished harness
 * terminals — top-level address (no `machine/`), and started by a session (a parent), from a template, or working
 * inside `worktreeDir`. Terminals opened by hand are never touched.
 */
export function housekeeping(porcelain: string, worktreeDir: string, run: Run): Housekeeping {
  const base = expandHome(worktreeDir);
  const out: Housekeeping = { dirty: [], removed: [], skipped: [] };

  for (const w of linkedWorktrees(porcelain).filter((w) => inside(base, w.worktree))) {
    if (!existsSync(w.worktree)) continue; // prunable: git reports it, nothing to look at
    const st = run('git', ['-C', w.worktree, 'status', '--porcelain']);
    if (!st.ok) {
      out.skipped.push(`git status failed in ${w.worktree}`);
      continue;
    }
    const changed = st.stdout.split(/\r?\n/).filter((l) => l.trim()).length;
    if (changed) out.dirty.push({ ...w, changed });
  }

  const list = obj(json(run('hc', ['ls', '--all', '--json']))).terminals;
  if (!Array.isArray(list)) {
    out.skipped.push('herdr did not list terminals (`hc ls`)');
    return out;
  }
  for (const t of list.map(obj)) {
    if (t.state !== 'finished' || typeof t.address !== 'string' || t.address.includes('/')) continue;
    const g = obj(json(run('hc', ['get', t.address, '--json'])));
    if (g.state !== 'finished') continue; // gone or restarted since `hc ls`
    const cwd = typeof g.cwd === 'string' ? g.cwd : typeof t.cwd === 'string' ? t.cwd : undefined;
    const harness = filled(g.parent) || filled(g.template) || (cwd !== undefined && inside(base, cwd));
    if (!harness) continue;
    if (run('hc', ['rm', t.address, '--json']).ok) out.removed.push(typeof g.name === 'string' && g.name ? `${g.name} (${t.address})` : t.address);
    else out.skipped.push(`hc rm ${t.address} failed`);
  }
  return out;
}

export interface LeadPaths {
  /** `node <this>` starts, closes and removes workers. */
  workerScript: string;
  ledger: string;
  briefs: string;
}

export function leadPaths(root: string, workerScript: string, env: NodeJS.ProcessEnv = process.env): LeadPaths {
  const lead = path.join(leadDataDir(root, env), 'lead');
  return { workerScript, ledger: path.join(lead, 'ledger.md'), briefs: path.join(lead, 'briefs') };
}

/** The lead rules with their paths filled in. */
export function renderLeadRules(template: string, p: LeadPaths): string {
  return template.replaceAll('{{worker}}', p.workerScript).replaceAll('{{ledger}}', p.ledger).replaceAll('{{briefs}}', p.briefs).trim();
}

/** The context a research lead gets at start: its rules and terminal id. */
export function researchContext(template: string, role: Extract<Role, { kind: 'research-lead' }>, workerScript: string): string {
  return `${template.replaceAll('{{worker}}', workerScript).trim()}\n\nLead terminal: ${role.terminal}.`;
}

/**
 * herdr did not answer at start, so the role is unknown, but the guard may deny the Agent tool once herdr is back:
 * how to find the role, and the scout command for a lead.
 */
export function unknownRoleContext(terminal: string, workerScript: string): string {
  return `herdr did not answer at start, so this session's role is unknown. If the Agent tool is denied, run \`hc get ${terminal} --json\`: with a \`parent\` or the label \`${ROLE_LABEL}=worker\` this is a worker, which starts nothing. Otherwise it is a lead: send independent questions to parallel scouts, \`node ${workerScript} scout --name <name> --task "<question>"\`, then \`hc wait --children any\`.`;
}

/** The context a lead gets at start: rules, then housekeeping results and the takeover note, each only when there is something. */
export function leadContext(rules: string, role: Extract<Role, { kind: 'lead' }>, p: LeadPaths, hk: Housekeeping): string {
  const parts = [rules, `Lead terminal: ${role.terminal}; main checkout: ${role.root}.`];
  const start: string[] = [];
  for (const d of hk.dirty) start.push(`- uncommitted changes (${d.changed}) in ${d.worktree}${d.branch ? ` (${d.branch})` : ''}`);
  if (hk.removed.length) start.push(`- removed finished worker terminals: ${hk.removed.join(', ')}`);
  for (const s of hk.skipped) start.push(`- skipped: ${s}`);
  if (start.length) parts.push(`Start housekeeping — tell the user in one line at the top of your first reply:\n${start.join('\n')}`);
  if (existsSync(p.ledger))
    parts.push(
      `**Takeover:** a ledger from an earlier lead exists (${p.ledger}). Before new work: compare it with \`git worktree list\` and \`hc ls --all --json\` (a worker is the terminal whose cwd is inside a piece's worktree, whatever its parent says); tell each live worker \`hc send <name> "The lead moved: report to ${role.terminal}."\`; read their screens with \`hc read <name>\`; fix the ledger; continue each piece from its state.`,
    );
  return parts.join('\n\n');
}
