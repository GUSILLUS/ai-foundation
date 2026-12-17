#!/usr/bin/env node
/**
 * Claude Code session history analyzer (af-metrics, ADR 0002). Reads transcripts and, with --events, the hook event log.
 *
 *   (no flags)           metrics baseline → baseline-<date>.json and .md
 *   --events             denials, degradations and tool failures from the hook event log, per week and project
 *   --findings           review findings: acceptance per pass, rule, class and project → findings-<date>.md
 *   --inventory          data description in aggregates (the report can be shared for schema analysis)
 *   --since <YYYY-MM-DD> only sessions that started on or after this date
 *   --anonymize          project names → project-1, project-2, …
 *   --style             response style: replies before vs after a cutoff → style-<date>.json and .md
 *   --style-since <YYYY-MM-DD>  with --style: the cutoff (default 2026-12-10, when the output style shipped)
 *   --compare-mcp <srv>  A/B: sessions with MCP server <srv> available vs without → compare-<srv>-<date>.json and .md
 *   --project <label>    with --compare-mcp: only sessions of this project (the last part of cwd)
 *   --config-dir <dir>   Claude Code folder (default CLAUDE_CONFIG_DIR or ~/.claude)
 *   --out <dir>          where to write the report (default ~/ai-foundation-data/metrics)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildComparison, collectAvailability, formatComparison, isValidServer } from '../lib/compare.ts';
import { formatFindingReport, readFindings } from '../lib/findings.ts';
import { formatEventSummary, readEvents, summarizeEvents } from '../lib/friction.ts';
import { buildInventory, formatInventory } from '../lib/inventory.ts';
import { collectSessions } from '../lib/metrics.ts';
import { buildReport, formatReport } from '../lib/report.ts';
import { buildStyleReport, collectReplies, formatStyleReport } from '../lib/style.ts';
import { dataDir, findTranscriptFiles, resolveConfigDir } from '../lib/transcripts.ts';

const { values } = parseArgs({
  options: {
    events: { type: 'boolean' },
    findings: { type: 'boolean' },
    inventory: { type: 'boolean' },
    style: { type: 'boolean' },
    'style-since': { type: 'string' },
    since: { type: 'string' },
    anonymize: { type: 'boolean' },
    'compare-mcp': { type: 'string' },
    project: { type: 'string' },
    'config-dir': { type: 'string' },
    out: { type: 'string' },
  },
});

function parseDate(flag: string, value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    console.error(`${flag} expects a date in YYYY-MM-DD format`);
    process.exit(2);
  }
  return new Date(value).toISOString();
}

const since = values.since === undefined ? undefined : parseDate('--since', values.since);
if (values['style-since'] !== undefined && !values.style) {
  console.error('--style-since works only with --style');
  process.exit(2);
}
const styleCutoff = parseDate('--style-since', values['style-since'] ?? '2026-12-10');

const compareServer = values['compare-mcp'];
if (compareServer !== undefined && !isValidServer(compareServer)) {
  console.error('--compare-mcp expects an MCP server name (letters, digits, ".", "_", "-")');
  process.exit(2);
}
if (values.project !== undefined && compareServer === undefined) {
  console.error('--project works only with --compare-mcp');
  process.exit(2);
}

const today = new Date().toISOString().slice(0, 10);

if (values.findings) {
  const outDir = path.resolve(values.out ?? path.join(dataDir(), 'metrics'));
  mkdirSync(outDir, { recursive: true });
  const report = formatFindingReport(readFindings(), since);
  const outFile = path.join(outDir, `findings-${today}.md`);
  writeFileSync(outFile, report);
  console.log(report);
  console.log(`Report: ${outFile}`);
  process.exit(0);
}

if (values.events) {
  const outDir = path.resolve(values.out ?? path.join(dataDir(), 'metrics'));
  mkdirSync(outDir, { recursive: true });
  const rows = summarizeEvents(readEvents(), since);
  const outFile = path.join(outDir, `events-${today}.md`);
  writeFileSync(outFile, formatEventSummary(rows));
  console.log(formatEventSummary(rows));
  console.log(`Report: ${outFile}`);
  process.exit(0);
}

const config = resolveConfigDir(values['config-dir']);
const projectsDir = path.join(config.dir, 'projects');
if (!existsSync(projectsDir)) {
  console.error(`No transcripts found: no projects folder in ${config.source === 'default' ? '~/.claude' : 'the given Claude Code folder'}.`);
  process.exit(1);
}

const files = findTranscriptFiles(config.dir);
const outDir = path.resolve(values.out ?? path.join(dataDir(), 'metrics'));
mkdirSync(outDir, { recursive: true });

if (values.inventory) {
  const inv = await buildInventory(files, projectsDir, config.source);
  const outFile = path.join(outDir, `inventory-${today}.json`);
  writeFileSync(outFile, JSON.stringify(inv, null, 2) + '\n');
  console.log(formatInventory(inv));
  console.log(`\nReport: ${outFile}`);
  console.log('The report contains no texts, paths or project names — it can be shared for schema analysis.');
} else if (values.style) {
  const replies = await collectReplies(files, projectsDir);
  const report = buildStyleReport(replies, { cutoff: styleCutoff, since, anonymize: values.anonymize, analyzer: analyzerName() });
  const base = path.join(outDir, `style-${today}${values.anonymize ? '-anon' : ''}`);
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + '\n');
  writeFileSync(`${base}.md`, formatStyleReport(report));
  console.log(formatStyleReport(report));
  console.log(`Report: ${base}.md and .json`);
  if (!values.anonymize) console.log('The report contains project names. To share it, run with --anonymize.');
} else if (compareServer !== undefined) {
  const sessions = await collectSessions(files, projectsDir, { since });
  const arms = await collectAvailability(files, compareServer, new Set(sessions.map((s) => s.sessionId)));
  const cmp = buildComparison(sessions, arms, { server: compareServer, project: values.project ?? null, since: since ?? null });
  const base = path.join(outDir, `compare-${compareServer}-${today}`);
  writeFileSync(`${base}.json`, JSON.stringify({ generatedAt: new Date().toISOString(), analyzer: analyzerName(), ...cmp }, null, 2) + '\n');
  writeFileSync(`${base}.md`, formatComparison(cmp));
  console.log(formatComparison(cmp));
  console.log(`Report: ${base}.md and .json`);
} else {
  const sessions = await collectSessions(files, projectsDir, { since });
  const report = buildReport(sessions, { anonymize: values.anonymize, analyzer: analyzerName() });
  const base = path.join(outDir, `baseline-${today}${values.anonymize ? '-anon' : ''}`);
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + '\n');
  writeFileSync(`${base}.md`, formatReport(report));
  const t = report.totals;
  console.log(`Sessions: ${t.sessions}, human prompts: ${t.humanPrompts}, active hours: ${t.activeHours}`);
  console.log(`  prompts by origin.kind: ${t.promptBasis.origin ?? 0}, by promptSource: ${t.promptBasis.promptSource ?? 0}, unlabeled: ${t.promptBasis.fallback ?? 0}; other: ${JSON.stringify(t.otherPrompts)}; dropped service records: ${JSON.stringify(t.excludedUserRecords)}`);
  if (t.promptBasis.fallback) console.log(`  unlabeled (version · content shape): ${JSON.stringify(t.fallbackPrompts)}`);
  console.log(`Cost (Claude Code estimate): $${t.costUSD.toFixed(2)}; denials: ${t.rejections}; tool errors: ${t.toolErrors}`);
  console.log(`Edit turns: ${t.editTurns}, edit rounds: ${t.editRounds} (${t.editRoundRate === null ? '—' : (t.editRoundRate * 100).toFixed(1) + '%'})`);
  console.log(`\nReport: ${base}.md and .json`);
  if (!values.anonymize) console.log('The report contains project names. To share it, run with --anonymize.');
}

function analyzerName(): string {
  try {
    const m = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '.claude-plugin', 'plugin.json'), 'utf8')) as { version?: string };
    return `af-metrics ${m.version ?? '?'}`;
  } catch {
    return 'af-metrics';
  }
}
