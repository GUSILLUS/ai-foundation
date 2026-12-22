/**
 * Review rounds and findings (Stage 3 plan, steps 2c, 2f, 2g; ADR 0003 §3 rounds).
 * The skill drives it through scripts/review.ts; the commit gate reads the `passed` trees.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { formatFinding, type Finding, type Severity } from '../shared/finding.ts';
import { projectLabel } from '../shared/hook-runtime.ts';
import { dataDir } from '../shared/project-registry.ts';
import { movedWhere, parseDiff, planDiff, residueKey, type FileDiff } from '../shared/review-diff.ts';
import { currentBranch, diffText, diffTrees, headSha, repoRoot, stagedTree } from '../shared/review-git.ts';
import { cycleRounds, MAX_ROUNDS, passedOrMinor, readRecord, recordPath, writeRecord, type RecordedFinding, type ReviewRecord, type Round, type Verdict } from '../shared/review-record.ts';
import { buildPlan, formatPlan, type ReviewPlan } from './plan.ts';

export interface Ctx {
  root: string;
  branch: string;
  file: string;
  record: ReviewRecord;
  env: NodeJS.ProcessEnv;
}

export type Out = { ok: true; lines: string[]; ctx?: Ctx } | { ok: false; error: string };

export function open(cwd: string, env: NodeJS.ProcessEnv = process.env): { ok: true; ctx: Ctx } | { ok: false; error: string } {
  const root = repoRoot(cwd);
  if (!root) return { ok: false, error: 'not a git repository' };
  const branch = currentBranch(root) ?? 'detached';
  const file = recordPath(root, branch, env);
  const record = readRecord(file, branch);
  if (!record) return { ok: false, error: `the review record is unreadable: ${file}` };
  return { ok: true, ctx: { root, branch, file, record, env } };
}

const fmt = (f: RecordedFinding) => `${f.id} ${formatFinding(f)}`;

/** The current review cycle: rounds since the last commit, and its open findings. */
function cycleOf(ctx: Ctx): { rounds: Round[]; open: RecordedFinding[] } {
  const rounds = cycleRounds(ctx.record, headSha(ctx.root));
  const seqs = new Set(rounds.map((r) => r.round));
  return { rounds, open: ctx.record.findings.filter((f) => f.verdict === 'open' && seqs.has(f.round)) };
}

/** Open findings whose `path:line` the new diff touches (±3 lines) count as fixed — "acted" without asking. */
export function touchedFindings(findings: RecordedFinding[], diff: string): string[] {
  const files = parseDiff(diff);
  const ids: string[] = [];
  for (const f of findings) {
    const m = /^(.+?):(\d+)$/.exec(f.where);
    const file = files.find((d) => d.path === (m ? m[1] : f.where) || d.oldPath === (m ? m[1] : f.where));
    if (!file) continue;
    if (!m) {
      ids.push(f.id);
      continue;
    }
    const line = Number(m[2]);
    const near = (n: number) => Math.abs(n - line) <= 3;
    if (file.removed.some((l) => near(l.n)) || file.added.some((l) => near(l.n)) || file.status === 'deleted') ids.push(f.id);
  }
  return ids;
}

/** Keys of recorded residue findings at their place in `tree` now: lines move between rounds, and files get renamed. */
function residueKeys(ctx: Ctx, findings: RecordedFinding[], tree: string | undefined): Map<RecordedFinding, string> {
  const diffs = new Map<string, FileDiff[]>();
  const since = (from: string | undefined): FileDiff[] => {
    if (!from || !tree || from === tree) return [];
    let d = diffs.get(from);
    if (!d) {
      d = parseDiff(diffTrees(ctx.root, from, tree) ?? ''); // the old tree is gone: the recorded place stays
      diffs.set(from, d);
    }
    return d;
  };
  const treeOf = new Map(ctx.record.rounds.map((r) => [r.round, r.tree]));
  return new Map(findings.filter((f) => f.pass === 'residue').map((f) => [f, residueKey(f.rule, movedWhere(f.where, since(treeOf.get(f.round))))]));
}

/**
 * Start the next round on the staged changes (or `--base`): plan, round number, what to look at.
 * A commit starts a new cycle with its own three rounds; `round` in the record is a sequence number for ids.
 */
export function start(ctx: Ctx, opts: { base?: string; intent?: string } = {}): Out {
  const { record, root } = ctx;
  const res = buildPlan(root, { staged: !opts.base, base: opts.base, intent: opts.intent });
  if (!res.ok) return { ok: false, error: res.error };
  const plan: ReviewPlan = res.plan;
  if (plan.files.length === 0) return { ok: true, lines: formatPlan(plan) };
  const tree = opts.base ? undefined : stagedTree(root);
  if (tree && passedOrMinor(root, record, tree)) {
    return { ok: true, lines: ['These staged changes already passed review (anything added since is level 0–1). Commit them.'] };
  }

  const head = headSha(root);
  const cycle = cycleOf(ctx);
  const last = cycle.rounds.at(-1);
  const keys = plan.residue.length ? residueKeys(ctx, record.findings, tree) : new Map<RecordedFinding, string>();
  if (tree && last?.tree === tree) {
    // Same staged tree as the last round: continue it instead of spending a new round.
    const open = cycle.open.filter((f) => f.round === last.round);
    const dropped = new Set([...keys].filter(([f]) => f.verdict === 'false').map(([, k]) => k));
    return {
      ok: true,
      lines: [
        `Round ${cycle.rounds.length} of ${MAX_ROUNDS} continues — the staged changes are the ones it reviewed.`,
        '',
        ...formatPlan({ ...plan, residue: plan.residue.filter((f) => !dropped.has(residueKey(f.rule, f.where))) }),
        '',
        open.length ? 'Open findings of this round:' : 'No open findings in this round.',
        ...open.map(fmt),
      ],
      ctx,
    };
  }
  const n = cycle.rounds.length + 1;
  if (n > MAX_ROUNDS) {
    return {
      ok: true,
      lines: [
        `Round limit reached (${MAX_ROUNDS} rounds since the last commit). Stop and ask the user: commit as it is, or keep fixing.`,
        'If the user says commit: `review.ts pass --note "user: <their words>"`. Open findings:',
        ...cycle.open.map(fmt),
      ],
    };
  }

  const lines: string[] = [];
  if (!last) {
    // A new cycle: findings of earlier cycles go to the log as they are and no longer block anything.
    const stale = record.findings.filter((f) => !f.logged);
    logFindings(ctx, stale);
    for (const f of stale) f.logged = true;
  }
  // Round 2+: earlier findings the new diff touched count as fixed; review only the change since the last round.
  if (last?.tree && tree && last.tree !== tree) {
    const delta = diffTrees(root, last.tree, tree);
    if (delta !== undefined) {
      // Residue the plan still reports is not fixed, whatever changed around it.
      const present = new Set(plan.residue.map((f) => residueKey(f.rule, f.where)));
      const ids = touchedFindings(cycle.open.filter((f) => !present.has(keys.get(f) ?? '')), delta);
      for (const f of record.findings) if (ids.includes(f.id)) f.verdict = 'fixed';
      if (ids.length) lines.push(`Marked fixed (their lines changed): ${ids.join(', ')}.`);
    }
  }
  const seq = (record.rounds.at(-1)?.round ?? 0) + 1;
  record.rounds.push({
    round: seq,
    at: new Date().toISOString(),
    source: plan.source,
    tree,
    level: plan.level,
    passes: plan.passes.filter((p) => p.runs).map((p) => p.pass),
    head,
  });
  // Residue findings are recorded right away (they need no model): once per cycle until fixed, and never again once marked false.
  const seqs = new Set(cycleOf(ctx).rounds.map((r) => r.round));
  const known = new Set([...keys].filter(([f]) => f.verdict === 'false' || (seqs.has(f.round) && f.verdict !== 'fixed')).map(([, k]) => k));
  const fresh = plan.residue.filter((f) => !known.has(residueKey(f.rule, f.where)));
  addFindings(ctx, fresh);
  writeRecord(ctx.file, record);

  lines.unshift(`Round ${n} of ${MAX_ROUNDS} — branch ${ctx.branch}.`, '');
  lines.push(...formatPlan({ ...plan, residue: fresh }));
  if (n > 1 && last?.tree && tree) {
    lines.push('', `Round ${n}: review only what changed since round ${n - 1}: \`git diff ${last.tree.slice(0, 12)} ${tree.slice(0, 12)}\` — against the open findings below. Do not repeat what was already said.`);
    const still = cycleOf(ctx).open.filter((f) => f.round < seq);
    lines.push(still.length ? 'Open findings from earlier rounds:' : 'No open findings from earlier rounds.', ...still.map(fmt));
  }
  return { ok: true, lines, ctx };
}

const SEVERITIES = new Set<Severity>(['Important', 'Nit', 'Pre-existing']);

export function validFinding(x: unknown): x is Finding {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return (
    ['pass', 'rule', 'class', 'where', 'actual'].every((k) => typeof o[k] === 'string' && o[k] !== '') &&
    ['expected', 'fix'].every((k) => o[k] === undefined || typeof o[k] === 'string') &&
    SEVERITIES.has(o.severity as Severity)
  );
}

/** Add findings to the current round; returns their ids. */
export function addFindings(ctx: Ctx, list: Finding[]): RecordedFinding[] {
  const round = ctx.record.rounds.at(-1)?.round ?? 1;
  let n = ctx.record.findings.filter((f) => f.round === round).length;
  const added = list.map((f) => ({ ...f, expected: f.expected ?? '', fix: f.fix ?? '', id: `r${round}-${++n}`, verdict: 'open' as Verdict, round }));
  ctx.record.findings.push(...added);
  return added;
}

export function add(ctx: Ctx, input: unknown): Out {
  if (!ctx.record.rounds.length) return { ok: false, error: 'no round started: run `review.ts start` first' };
  const list = Array.isArray(input) ? input : [input];
  const bad = list.findIndex((x) => !validFinding(x));
  if (bad >= 0) return { ok: false, error: `finding #${bad + 1} lacks pass, rule, class, severity (Important|Nit|Pre-existing), where or actual` };
  const added = addFindings(ctx, list as Finding[]);
  writeRecord(ctx.file, ctx.record);
  return { ok: true, lines: added.length ? added.map(fmt) : ['No findings added.'] };
}

export function verdict(ctx: Ctx, id: string, v: Verdict, note?: string): Out {
  const f = ctx.record.findings.find((x) => x.id === id);
  if (!f) return { ok: false, error: `no finding ${id}` };
  f.verdict = v;
  if (note) f.note = note;
  writeRecord(ctx.file, ctx.record);
  return { ok: true, lines: [`${id}: ${v}.`] };
}

const ACTED: Record<Verdict, string> = { fixed: 'yes', false: 'false', wontfix: 'no', open: 'unknown' };

/** Finding log (G5): one line per finding, no paths and no text — pass, rule, class, severity, round, acted. */
export function logFindings(ctx: Ctx, list: RecordedFinding[], now: Date = new Date()): void {
  if (!list.length) return;
  const dir = path.join(dataDir(ctx.env), 'metrics');
  const project = projectLabel(ctx.root, ctx.env) ?? 'unregistered';
  const lines = list.map((f) =>
    JSON.stringify({ t: now.toISOString(), project, pass: f.pass, rule: f.rule, class: f.class, severity: f.severity, round: f.round, acted: ACTED[f.verdict] }),
  );
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, 'findings.jsonl'), `${lines.join('\n')}\n`);
  } catch {
    // the log is a measurement, never a reason to fail the review
  }
}

/** Mark the staged tree as passed: only the tree the last round reviewed, with no open Important findings — unless the user decided (`note`). */
export function pass(ctx: Ctx, note?: string): Out {
  const tree = stagedTree(ctx.root);
  const staged = diffText(ctx.root, { kind: 'staged' });
  if (!tree || staged === undefined) return { ok: false, error: 'could not read the staged changes' };
  if (planDiff(staged).files.length === 0) return { ok: false, error: 'nothing is staged' };
  const cycle = cycleOf(ctx);
  const last = cycle.rounds.at(-1);
  if (!last) return { ok: false, error: 'no review round since the last commit: run `review.ts start` first' };
  if (last.tree !== tree && !note) {
    return { ok: false, error: `the staged changes differ from what round ${last.round} reviewed: run \`review.ts start\` (a new round reviews the difference)` };
  }
  const blocking = cycle.open.filter((f) => f.severity === 'Important');
  if (blocking.length && !note) {
    return {
      ok: false,
      error: `${blocking.length} open Important finding(s): fix them (a new round marks them), mark them \`false\` or \`wontfix\` with a reason, or ask the user and pass with --note. ${blocking.map((f) => f.id).join(', ')}`,
    };
  }
  const round = last.round;
  const shown = cycle.rounds.length;
  ctx.record.passed.push({ tree, at: new Date().toISOString(), round, note });
  const unlogged = ctx.record.findings.filter((f) => !f.logged);
  logFindings(ctx, unlogged);
  for (const f of unlogged) f.logged = true;
  writeRecord(ctx.file, ctx.record);
  return { ok: true, lines: [`Passed: staged tree ${tree.slice(0, 12)} (round ${shown} of ${MAX_ROUNDS}${note ? `, note: ${note}` : ''}). Commit now — the gate lets exactly this tree through.`] };
}

export function show(ctx: Ctx): Out {
  const r = ctx.record;
  if (!r.rounds.length) return { ok: true, lines: [`No review rounds on ${ctx.branch} yet.`] };
  const lines = [`Branch ${ctx.branch}: ${r.rounds.length} round(s), ${r.passed.length} passed tree(s).`];
  for (const f of r.findings) lines.push(`${fmt(f)} [${f.verdict}]`);
  return { ok: true, lines };
}
