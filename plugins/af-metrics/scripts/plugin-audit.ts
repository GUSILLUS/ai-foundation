#!/usr/bin/env node
/**
 * Audit of installed plugins, personal skills and MCP servers (af-metrics, plugin-audit skill).
 * Read-only; removes nothing. The report — aggregates and names, no transcript or config contents.
 *
 *   (no flags)            window — the last 30 days
 *   --days <n>            window — the last n days
 *   --since <YYYY-MM-DD>  window — since a date
 *   --all                 all available transcripts
 *   --config-dir <dir>    Claude Code folder (default CLAUDE_CONFIG_DIR or ~/.claude)
 *   --claude-json <file>  ~/.claude.json with MCP servers (default — in the home folder)
 *   --out <dir>           where to write the report (default ~/ai-foundation-data/metrics)
 *   --print               only print markdown, write no files
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildAudit, formatAudit } from '../lib/audit.ts';
import { collectInstalled } from '../lib/audit-inventory.ts';
import { collectUsage } from '../lib/audit-usage.ts';
import { dataDir, findTranscriptFiles, resolveConfigDir } from '../lib/transcripts.ts';

const DEFAULT_DAYS = 30;

const { values } = parseArgs({
  options: {
    days: { type: 'string' },
    since: { type: 'string' },
    all: { type: 'boolean' },
    'config-dir': { type: 'string' },
    'claude-json': { type: 'string' },
    out: { type: 'string' },
    print: { type: 'boolean' },
  },
});

const now = new Date();
let since: string | null;
if ([values.all, values.since !== undefined, values.days !== undefined].filter(Boolean).length > 1) {
  fail('--all, --since and --days are mutually exclusive');
}
if (values.all) since = null;
else if (values.since !== undefined) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.since) || Number.isNaN(Date.parse(values.since))) fail('--since expects a date in YYYY-MM-DD format');
  since = new Date(values.since).toISOString();
} else {
  const days = values.days === undefined ? DEFAULT_DAYS : Number(values.days);
  if (!Number.isInteger(days) || days <= 0) fail('--days expects an integer greater than 0');
  since = new Date(now.getTime() - days * 86_400_000).toISOString();
}

const config = resolveConfigDir(values['config-dir']);
const claudeJson = path.resolve(values['claude-json'] ?? (config.source === 'default' ? path.join(os.homedir(), '.claude.json') : path.join(config.dir, '.claude.json')));

const installed = collectInstalled({ configDir: config.dir, claudeJson });
const files = findTranscriptFiles(config.dir);
const usage = await collectUsage(files, path.join(config.dir, 'projects'), since ?? undefined);
const report = buildAudit(installed, usage, { since, now, analyzer: analyzerName() });
const md = formatAudit(report);

if (values.print) {
  process.stdout.write(md);
} else {
  const outDir = path.resolve(values.out ?? path.join(dataDir(), 'metrics'));
  mkdirSync(outDir, { recursive: true });
  const base = path.join(outDir, `plugin-audit-${now.toISOString().slice(0, 10)}`);
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + '\n');
  writeFileSync(`${base}.md`, md);
  const s = report.summary;
  console.log(`Window: ${report.window.days} days, sessions: ${report.window.sessions}. Items: ${report.units.length} — remove ${s.remove}, review ${s.review}, keep ${s.keep}.`);
  console.log(`Report: ${base}.md and .json`);
}

function fail(msg: string): never {
  console.error(msg);
  process.exit(2);
}

function analyzerName(): string {
  try {
    const m = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '.claude-plugin', 'plugin.json'), 'utf8')) as { version?: string };
    return `af-metrics ${m.version ?? '?'}`;
  } catch {
    return 'af-metrics';
  }
}
