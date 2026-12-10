/**
 * Verify (ADR 0003 §3.3, Stage 3 plan step 2d): a separate short `claude -p` call on another model sees only
 * the diff and the current round's findings, and may only drop findings it refutes. Any failure drops nothing.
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
    'Drop a finding only when the diff shows it is wrong: the code does not do what it claims, the case cannot happen, or the line is not part of this change.',
    'Keep it when unsure. You cannot add findings. Answer with JSON only: {"drop":[{"id":"<id>","why":"<one sentence>"}]}.',
    '',
    'Findings:',
    ...findings.map((f) => `${f.id} ${formatFinding(f)}`),
    '',
    'Diff:',
    diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n[diff cut at ${MAX_DIFF} characters]` : diff,
  ].join('\n');
}

/** The `{"drop":[…]}` object from the model's answer (bare or inside `--output-format json`). */
export function parseDrops(stdout: string): { id: string; why: string }[] | undefined {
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
  const m = /\{[\s\S]*"drop"[\s\S]*\}/.exec(text);
  if (!m) return undefined;
  try {
    const v = JSON.parse(m[0]) as { drop?: unknown };
    if (!Array.isArray(v.drop)) return undefined;
    return v.drop
      .filter((d): d is { id: string; why?: unknown } => typeof d === 'object' && d !== null && typeof (d as { id?: unknown }).id === 'string')
      .map((d) => ({ id: d.id, why: typeof d.why === 'string' ? d.why : '' }));
  } catch {
    return undefined;
  }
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
  const drops = parseDrops(r.stdout);
  if (!drops) return { ok: true, lines: ['Verify skipped (no usable answer). All findings stay.'] };
  const ids = new Set(targets.map((f) => f.id));
  const dropped: string[] = [];
  for (const d of drops) {
    if (!ids.has(d.id)) continue;
    const f = ctx.record.findings.find((x) => x.id === d.id);
    if (!f) continue;
    f.verdict = 'false';
    f.note = `verifier (${cfg.verifyModel}): ${d.why}`;
    dropped.push(`${d.id} — ${d.why}`);
  }
  writeRecord(ctx.file, ctx.record);
  return {
    ok: true,
    lines: dropped.length ? [`Verifier (${cfg.verifyModel}) dropped ${dropped.length} of ${targets.length}:`, ...dropped] : [`Verifier (${cfg.verifyModel}) kept all ${targets.length} finding(s).`],
  };
}
