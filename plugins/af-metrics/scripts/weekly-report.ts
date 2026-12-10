#!/usr/bin/env node
/**
 * Weekly report → ~/ai-foundation-data/metrics/weekly-<monday>.md (lib/weekly.ts).
 * Started in the background by the daily digest; can also be run by hand.
 *
 *   --week <YYYY-MM-DD>  Monday of the week (default — the last finished week)
 *   --config-dir <dir>   Claude Code folder (default CLAUDE_CONFIG_DIR or ~/.claude)
 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readFindings } from '../lib/findings.ts';
import { readEvents } from '../lib/friction.ts';
import { collectSessions } from '../lib/metrics.ts';
import { findTranscriptFiles, resolveConfigDir } from '../lib/transcripts.ts';
import { formatWeekly, lastFinishedWeek, weeklyReportPath, weekRange } from '../lib/weekly.ts';

const { values } = parseArgs({ options: { week: { type: 'string' }, 'config-dir': { type: 'string' } } });

const week = values.week ?? lastFinishedWeek(new Date());
if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || Number.isNaN(Date.parse(week)) || new Date(`${week}T00:00:00Z`).getUTCDay() !== 1) {
  console.error('--week expects a Monday in YYYY-MM-DD format');
  process.exit(2);
}

const config = resolveConfigDir(values['config-dir']);
const projectsDir = path.join(config.dir, 'projects');
const sessions = existsSync(projectsDir)
  ? await collectSessions(findTranscriptFiles(config.dir), projectsDir, { since: weekRange(week).from })
  : [];

const report = formatWeekly({ week, sessions, events: readEvents(), findings: readFindings() });
const file = weeklyReportPath(week);
mkdirSync(path.dirname(file), { recursive: true });
// Write then rename: the digest takes an existing file as done, so it must never see half of one.
const tmp = `${file}.${process.pid}.tmp`;
writeFileSync(tmp, report);
renameSync(tmp, file);
console.log(`Report: ${file}`);
