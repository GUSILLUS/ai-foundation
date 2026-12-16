#!/usr/bin/env node
/**
 * Start-of-session coherence check (ADR 0007 G9, Stage 3 plan §11a gap 4). Started in the background by
 * the digest hook when the plugin set changes; can be run by hand. Runs other enabled plugins'
 * SessionStart hooks in a sandbox, compares their text with af-core's rules and output style by topic,
 * writes `metrics/coherence-<date>-<fingerprint>.md` and the state the next session start reads.
 *
 *   --fingerprint <fp>  the plugin set the hook saw (default: computed now)
 *   --cwd <dir>         project whose .claude settings enable plugins too (the hook input's cwd)
 *   --print             print the report, write nothing
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  collectTexts,
  configDirOf,
  fingerprint,
  formatCoherence,
  isOurs,
  matchTopics,
  readPluginSet,
  reportPath,
  writeAtomic,
  writeState,
  type PluginEntry,
} from '../lib/coherence.ts';

const { values } = parseArgs({ options: { fingerprint: { type: 'string' }, cwd: { type: 'string' }, print: { type: 'boolean' } } });
const now = new Date();
const set = readPluginSet(configDirOf(process.env), values.cwd) ?? [];
const fp = values.fingerprint ?? fingerprint(set);

try {
  const collected = collectTexts(set, afCoreDir(set));
  const matches = matchTopics(collected);
  const enabled = set.filter((p) => p.enabled && !isOurs(p)).map((p) => p.name);
  const md = formatCoherence(collected, matches, now, enabled);
  if (values.print) {
    process.stdout.write(md);
  } else {
    const file = reportPath(now, process.env, fp);
    writeAtomic(file, md);
    writeState({ fingerprint: fp, status: 'done', at: new Date().toISOString(), file, topics: matches.length });
    console.log(`${matches.length} shared topic(s) → ${file}`);
  }
} catch (e) {
  if (!values.print) writeState({ fingerprint: fp, status: 'failed', at: new Date().toISOString() });
  console.error(`coherence check failed: ${(e as Error).message}`);
  process.exit(1);
}

/** af-core next to this plugin (a `--plugin-dir` checkout), otherwise its installed copy. */
function afCoreDir(set: PluginEntry[]): string | null {
  const sibling = path.join(import.meta.dirname, '..', '..', 'af-core');
  if (existsSync(path.join(sibling, 'context', 'global-rules.md'))) return sibling;
  return set.find((p) => p.name === 'af-core')?.dir ?? null;
}
