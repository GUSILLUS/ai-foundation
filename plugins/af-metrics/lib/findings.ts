/**
 * Finding log report (Stage 3 plan, step 2g; ADR 0006 §2, ADR 0007 G5): acceptance per pass, rule and class.
 * Reads `metrics/findings.jsonl` written by af-core review — no paths or code are in it.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { dataDir } from './shared/project-registry.ts';

export interface FindingLine {
  t: string;
  project: string;
  pass: string;
  rule: string;
  class: string;
  severity: string;
  round: number;
  acted: 'yes' | 'no' | 'false' | 'unknown';
}

export function readFindings(env: NodeJS.ProcessEnv = process.env): FindingLine[] {
  const file = path.join(dataDir(env), 'metrics', 'findings.jsonl');
  if (!existsSync(file)) return [];
  const out: FindingLine[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as FindingLine;
      if (typeof o.pass === 'string' && typeof o.rule === 'string' && typeof o.t === 'string') out.push(o);
    } catch {
      // a broken line is skipped
    }
  }
  return out;
}

export interface AcceptanceRow {
  key: string;
  total: number;
  yes: number;
  no: number;
  false: number;
  unknown: number;
  /** yes / (yes + no + false); undefined while nothing is decided. */
  acceptance?: number;
  /** false / (yes + no + false). */
  falseRate?: number;
}

export function acceptance(lines: FindingLine[], keyOf: (l: FindingLine) => string, since?: string): AcceptanceRow[] {
  const rows = new Map<string, AcceptanceRow>();
  for (const l of lines) {
    if (since && l.t < since) continue;
    const key = keyOf(l);
    const r = rows.get(key) ?? { key, total: 0, yes: 0, no: 0, false: 0, unknown: 0 };
    r.total++;
    if (l.acted === 'yes' || l.acted === 'no' || l.acted === 'false' || l.acted === 'unknown') r[l.acted]++;
    else r.unknown++;
    rows.set(key, r);
  }
  for (const r of rows.values()) {
    const decided = r.yes + r.no + r.false;
    if (decided) {
      r.acceptance = r.yes / decided;
      r.falseRate = r.false / decided;
    }
  }
  return [...rows.values()].sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}

const pct = (v: number | undefined) => (v === undefined ? '—' : `${Math.round(v * 100)}%`);

export function formatFindingReport(lines: FindingLine[], since?: string): string {
  const out = ['# Review findings', ''];
  if (!lines.length) return `${out.join('\n')}No findings logged yet.\n`;
  out.push('Acted = the flagged lines changed or the finding was fixed; false = refuted by the verifier or marked false. Over ~30% false and a report stops being read (ADR 0003).', '');
  const table = (title: string, keyOf: (l: FindingLine) => string) => {
    out.push(`## ${title}`, '', '| | findings | acted | not acted | false | undecided | acceptance | false rate |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const r of acceptance(lines, keyOf, since)) out.push(`| ${r.key} | ${r.total} | ${r.yes} | ${r.no} | ${r.false} | ${r.unknown} | ${pct(r.acceptance)} | ${pct(r.falseRate)} |`);
    out.push('');
  };
  table('By pass', (l) => l.pass);
  table('By pass and rule', (l) => `${l.pass}/${l.rule}`);
  table('By class', (l) => l.class);
  table('By project', (l) => l.project);
  return out.join('\n');
}
