/**
 * Verify (ADR 0003 §3.3, Stage 3 plan step 2d): a separate short `claude -p` call on another model sees only
 * the diff and the current round's findings, and decides drop or keep for each; only an explicit drop is dropped.
 * Any failure drops nothing.
 */
import { spawnSync } from 'node:child_process';
import { formatFinding } from '../shared/finding.ts';
import { loadHarnessConfig } from '../shared/harness-config.ts';
import { diffText } from '../shared/review-git.ts';
import { writeRecord, type RecordedFinding } from '../shared/review-record.ts';
import type { Ctx, Out } from './session.ts';

export type Runner = (prompt: string, args: string[]) => { ok: true; stdout: string } | { ok: false; why: string };

const MAX_DIFF = 120_000;

export const claudeRunner: Runner = (prompt, args) => {
  const r = spawnSync('claude', args, { input: prompt, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  if (r.error) return { ok: false, why: r.error.message };
  if (r.status !== 0) return { ok: false, why: `claude exited with ${r.status}` };
  return { ok: true, stdout: r.stdout };
};

export function verifyPrompt(diff: string, findings: RecordedFinding[]): string {
  return [
    'You verify code review findings. Try to refute each one using only the diff below.',
    'Decide "drop" only when the diff shows a finding is wrong: the code does not do what it claims, the case cannot happen, or the line is not part of this change.',
    'Decide "keep" when the finding holds or when unsure. You cannot add findings.',
    'Answer with JSON only, one entry per finding: {"verdicts":[{"id":"<id>","decision":"drop"|"keep","why":"<one sentence>"}]}.',
    '',
    'Findings:',
    ...findings.map((f) => `${f.id} ${formatFinding(f)}`),
    '',
    'Diff:',
    diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n[diff cut at ${MAX_DIFF} characters]` : diff,
  ].join('\n');
}

export type Verdict = { id: string; decision: 'drop' | 'keep'; why: string };

/**
 * The verifier's decisions from its answer (bare or inside `--output-format json`): `{"verdicts":[{id, decision, why}]}`.
 * Only `decision: "drop"` drops; a missing or unknown decision is `keep`. `undefined` — no usable answer, which includes
 * the older `{"drop":[…]}` list: that shape let the model list kept findings as drops, so it drops nothing now.
 */
export function parseVerdicts(stdout: string): Verdict[] | undefined {
  let text = stdout;
  try {
    const outer = JSON.parse(stdout) as { result?: unknown; is_error?: unknown };
    if (outer && typeof outer === 'object' && 'result' in outer) {
      if (outer.is_error) return undefined;
      text = String(outer.result ?? '');
    }
  } catch {
    // not the CLI envelope: the answer itself
  }
  const m = /\{[\s\S]*"verdicts"[\s\S]*\}/.exec(text);
  if (!m) return undefined;
  let v: { verdicts?: unknown };
  try {
    v = JSON.parse(m[0]) as { verdicts?: unknown };
  } catch {
    return undefined;
  }
  if (!Array.isArray(v.verdicts)) return undefined;
  return v.verdicts
    .filter((d): d is { id: string; decision?: unknown; why?: unknown } => typeof d === 'object' && d !== null && typeof (d as { id?: unknown }).id === 'string')
    .map((d) => ({ id: d.id, decision: d.decision === 'drop' ? 'drop' : 'keep', why: typeof d.why === 'string' ? d.why : '' }));
}

/** Verify the current round's open model findings (residue is deterministic and is not sent). */
export function verify(ctx: Ctx, runner: Runner = claudeRunner): Out {
  const round = ctx.record.rounds.at(-1);
  if (!round) return { ok: false, error: 'no round started' };
  const targets = ctx.record.findings.filter((f) => f.round === round.round && f.verdict === 'open' && f.pass !== 'residue');
  if (!targets.length) return { ok: true, lines: ['Nothing to verify: no open model findings in this round.'] };
  const diff = round.source === 'staged' ? diffText(ctx.root, { kind: 'staged' }) : undefined;
  if (diff === undefined) return { ok: true, lines: ['Verify skipped: it runs on staged changes only. All findings stay.'] };
  const cfg = loadHarnessConfig(ctx.env).review;
  const args = ['-p', '--model', cfg.verifyModel, '--max-budget-usd', String(cfg.verifyBudgetUsd), '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence'];
  const r = runner(verifyPrompt(diff, targets), args);
  if (!r.ok) return { ok: true, lines: [`Verify skipped (${r.why}). All findings stay.`] };
  const verdicts = parseVerdicts(r.stdout);
  if (!verdicts) return { ok: true, lines: ['Verify skipped (no usable answer). All findings stay.'] };
  // An id is dropped only when every entry the verifier gave for it says drop.
  const drop = new Map<string, string>();
  const keep = new Set<string>();
  for (const v of verdicts) {
    if (v.decision === 'keep') keep.add(v.id);
    else if (!drop.has(v.id)) drop.set(v.id, v.why);
  }
  const dropped: string[] = [];
  const kept: string[] = [];
  for (const f of targets) {
    const why = drop.get(f.id);
    if (why === undefined || keep.has(f.id)) {
      kept.push(f.id);
      continue;
    }
    f.verdict = 'false';
    f.note = `verifier (${cfg.verifyModel}): ${why}`;
    dropped.push(`${f.id} — ${why || '(no reason given)'}`);
  }
  writeRecord(ctx.file, ctx.record);
  const lines = [`Verifier (${cfg.verifyModel}): dropped ${dropped.length}, kept ${kept.length} of ${targets.length}.`];
  if (dropped.length) lines.push('Dropped:', ...dropped);
  if (kept.length) lines.push(`Kept: ${kept.join(', ')}`);
  return { ok: true, lines };
}
