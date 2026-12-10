// Generated from shared/finding.ts by `npm run sync`. Do not edit — make changes in shared/finding.ts.
/**
 * One finding shape for every sensor and review pass (ADR 0007 G3, Stage 3 plan §10):
 * what failed, where, expected vs actual, one fix, the class. The same fields feed the finding log (G5).
 */

export type Severity = 'Important' | 'Nit' | 'Pre-existing';

/** Requirements-pass classes (ADR 0008 T10). */
export const REQUIREMENT_CLASSES = ['OK', 'Missed scope', 'Silent expansion', 'Schema drift', 'Uncovered', 'Intentional'] as const;

export interface Finding {
  /** The pass or sensor: `residue`, `code`, `requirements`, `security`, `ui`, or a hook name. */
  pass: string;
  /** Stable rule id inside the pass, e.g. `debug-print`. */
  rule: string;
  /** Finding class: a T10 class for requirements, otherwise e.g. `Residue`, `Correctness`, `Security`, `Contract`, `Data`. */
  class: string;
  severity: Severity;
  /** `path:line`, `path` or a selector. */
  where: string;
  expected: string;
  actual: string;
  fix: string;
}

const one = (s: string) => s.replace(/\s+/g, ' ').trim();

/** One line for a reader (person or model): `[pass/rule] Severity · where — actual; expected …; fix: …`. */
export function formatFinding(f: Finding): string {
  const parts = [`[${f.pass}/${f.rule}] ${f.severity} · ${f.where} — ${one(f.actual)}`];
  if (f.expected) parts.push(`expected: ${one(f.expected)}`);
  if (f.fix) parts.push(`fix: ${one(f.fix)}`);
  return parts.join('; ');
}

const ORDER: Record<Severity, number> = { Important: 0, 'Pre-existing': 1, Nit: 2 };

/** Important first, then pre-existing, then nits; stable inside a group. */
export function sortFindings(list: Finding[]): Finding[] {
  return list
    .map((f, i) => ({ f, i }))
    .sort((a, b) => ORDER[a.f.severity] - ORDER[b.f.severity] || a.i - b.i)
    .map((x) => x.f);
}

/** Lines for a report: all non-nits, at most `maxNits` nits (ADR 0003 §5) and a count of the rest. */
export function formatFindings(list: Finding[], maxNits = 5): string[] {
  const sorted = sortFindings(list);
  const nits = sorted.filter((f) => f.severity === 'Nit');
  const lines = sorted.filter((f) => f.severity !== 'Nit').map(formatFinding);
  lines.push(...nits.slice(0, maxNits).map(formatFinding));
  if (nits.length > maxNits) lines.push(`(+${nits.length - maxNits} more nits)`);
  return lines;
}
