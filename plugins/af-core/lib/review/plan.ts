/** Review plan for a repository folder: picks the diff, runs the shared classifier, formats the result. */
import { formatFindings } from '../shared/finding.ts';
import { isConsoleProgram, newSourceFiles, parseDiff, planDiff, printingFiles, type DiffPlan } from '../shared/review-diff.ts';
import { defaultBranch, diffText, fileContent, hasStaged, mergeBase, repoRoot, unreferencedFiles, type DiffSource } from '../shared/review-git.ts';

export interface ReviewPlan extends DiffPlan {
  /** What was reviewed: `staged` or `since <ref> (<merge-base sha>)`. */
  source: string;
  intent?: string;
}

export function buildPlan(
  cwd: string,
  opts: { staged?: boolean; base?: string; intent?: string } = {},
): { ok: true; plan: ReviewPlan } | { ok: false; error: string } {
  const root = repoRoot(cwd);
  if (!root) return { ok: false, error: 'not a git repository' };
  let src: DiffSource;
  let source: string;
  if (opts.staged || (!opts.base && hasStaged(root))) {
    src = { kind: 'staged' };
    source = 'staged';
  } else {
    const ref = opts.base ?? defaultBranch(root);
    if (!ref) return { ok: false, error: 'no --base given and no default branch found' };
    const mb = mergeBase(root, ref);
    if (!mb) return { ok: false, error: `no merge-base with ${ref}` };
    src = { kind: 'base', ref: mb };
    source = `since ${ref} (${mb.slice(0, 7)})`;
  }
  const text = diffText(root, src);
  if (text === undefined) return { ok: false, error: 'git diff failed' };
  const files = parseDiff(text);
  const unreferenced = unreferencedFiles(root, newSourceFiles(files));
  // Unreadable content: not a console program, so its prints are reported.
  const consolePrograms = printingFiles(files).filter((p) => isConsoleProgram(p, fileContent(root, src, p) ?? ''));
  const plan = planDiff(text, { intent: opts.intent, unreferenced, consolePrograms });
  return { ok: true, plan: { ...plan, source, intent: opts.intent } };
}

/** Lines for a person: level, passes, files above level 0, residue. */
export function formatPlan(plan: ReviewPlan): string[] {
  if (plan.files.length === 0) return [`Nothing to review (${plan.source}).`];
  const lines = [`Review plan — ${plan.source}: ${plan.files.length} file(s), level ${plan.level}.`, '', 'Passes:'];
  for (const p of plan.passes) lines.push(`- ${p.pass}: ${p.runs ? 'runs' : 'skipped'} — ${p.why}`);
  const shown = plan.files.filter((f) => f.level > 0).sort((a, b) => b.level - a.level || a.path.localeCompare(b.path));
  const quiet = plan.files.length - shown.length;
  lines.push('', 'Files:');
  for (const f of shown) lines.push(`- L${f.level} ${f.path} (${f.reasons.join(', ')})`);
  if (quiet) lines.push(`- ${quiet} file(s) at level 0 (docs, assets, comments, whitespace, renames)`);
  lines.push('', plan.residue.length ? 'Residue:' : 'Residue: none.');
  for (const l of formatFindings(plan.residue)) lines.push(`- ${l}`);
  return lines;
}
