#!/usr/bin/env node
/**
 * Deterministic part of the handoff skill. Always exit 0; problems as text.
 *
 *   where                    project handoff folder, latest snapshots, name for a new manual handoff
 *   snapshot --session <id>  snapshot of the current session from the transcript (prints, does not save)
 *
 * Common option: --cwd <folder> (default — current).
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { branchOf, extractFacts, handoffPlace, readTail, renderSnapshot } from '../lib/snapshot.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { cwd: { type: 'string' }, session: { type: 'string' } } });
const cmd = positionals[0] ?? 'where';
const cwd = path.resolve(values.cwd ?? process.cwd());
const now = new Date();

/** Session transcript: `<config>/projects/<cwd, non-alphanumerics → ->/<id>.jsonl`, otherwise search all projects. */
export function findTranscript(sessionId: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const projects = path.join(env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), '.claude'), 'projects');
  const direct = path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);
  if (existsSync(direct)) return direct;
  if (!existsSync(projects)) return undefined;
  for (const d of readdirSync(projects)) {
    const f = path.join(projects, d, `${sessionId}.jsonl`);
    if (existsSync(f)) return f;
  }
  return undefined;
}

try {
  const place = handoffPlace(cwd);
  if (cmd === 'where') {
    const files = existsSync(place.dir) ? readdirSync(place.dir).filter((x) => x.endsWith('.md')).sort().slice(-5) : [];
    console.log(
      [
        `Project: ${place.label}`,
        `Handoff folder: ${place.dir}`,
        `Latest: ${files.length ? files.join(', ') : 'none'}`,
        `New manual handoff: ${path.join(place.dir, `${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-manual.md`)}`,
      ].join('\n'),
    );
  } else if (cmd === 'snapshot') {
    const file = values.session ? findTranscript(values.session) : undefined;
    if (!file) console.log('Transcript of the current session not found — cannot take a snapshot; fill the template from what you know.');
    else console.log(renderSnapshot(extractFacts(readTail(file), cwd), { trigger: 'manual', when: now, label: place.label, branch: branchOf(cwd), candidates: 0 }));
  } else console.log(`Unknown command "${cmd}". Available: where, snapshot.`);
} catch (e) {
  console.log(`Error: ${(e as Error).message}`);
}
