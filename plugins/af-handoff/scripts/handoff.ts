#!/usr/bin/env node
/**
 * Deterministic part of the handoff skill. Always exit 0; problems as text.
 *
 *   where [--session <id>]   project handoff folder, latest files, and this session's handoff path
 *                            (the Stop hook registers it, so the session after /clear continues from it)
 *   snapshot --session <id>  snapshot of the current session from the transcript (prints, does not save)
 *
 *   fork-path --session <id> --focus <text>
 *                            where to write a fork's handoff (a separate file; this session's handoff is untouched)
 *   fork-start --session <id> --file <path> [--focus <text>]
 *                            start a second session from that file (detached relay, lib/relay.ts); this one keeps running
 *
 * Common option: --cwd <folder> (default — current).
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { forkPath, handoffPath, isForkFile, ownerPid, places } from '../lib/auto.ts';
import { detectPlace, manualLine, startRelay } from '../lib/relay.ts';
import { branchOf, extractFacts, handoffPlace, readTail, renderSnapshot } from '../lib/snapshot.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { cwd: { type: 'string' }, session: { type: 'string' }, focus: { type: 'string' }, file: { type: 'string' } } });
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
    const p = places(cwd);
    const files = [place.dir, p.handoffs].flatMap((d) => (existsSync(d) ? readdirSync(d).filter((x) => x.endsWith('.md')) : [])).sort().slice(-5);
    console.log(
      [
        `Project: ${place.label}`,
        `Handoff folder: ${place.dir}`,
        `Latest: ${files.length ? files.join(', ') : 'none'}`,
        `Handoff for this session: ${values.session ? handoffPath(p, values.session, undefined) : path.join(p.handoffs, `${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-manual.md`)}`,
      ].join('\n'),
    );
  } else if (cmd === 'snapshot') {
    const file = values.session ? findTranscript(values.session) : undefined;
    if (!file) console.log('Transcript of the current session not found — cannot take a snapshot; fill the template from what you know.');
    else console.log(renderSnapshot(extractFacts(readTail(file), cwd), { trigger: 'manual', when: now, label: place.label, branch: branchOf(cwd), candidates: 0 }));
  } else if (cmd === 'fork-path') {
    const focus = values.focus?.trim();
    if (!values.session || !focus) console.log('fork-path needs --session and --focus.');
    else console.log(`Fork handoff: ${forkPath(places(cwd), values.session, focus, now)}`);
  } else if (cmd === 'fork-start') {
    const p = places(cwd);
    const place = detectPlace();
    if (!values.session || !values.file || !isForkFile(p, values.file)) console.log('fork-start needs --session and --file naming a written fork handoff from fork-path.');
    else if (place === 'other') console.log(`No herdr, tmux or kitty here: ${manualLine('fork', cwd, path.resolve(values.file))}`);
    else {
      const started = startRelay({ mode: 'fork', place, file: path.resolve(values.file), cwd, session: values.session, owner: ownerPid(), terminal: process.env.HC_TERMINAL_ID, focus: values.focus });
      console.log(started ? `Fork starting in a new ${place === 'herdr' ? 'herdr terminal' : place === 'tmux' ? 'tmux window' : 'kitty tab'}; this session keeps running.` : `The relay could not start: ${manualLine('fork', cwd, path.resolve(values.file))}`);
    }
  } else console.log(`Unknown command "${cmd}". Available: where, snapshot, fork-path, fork-start.`);
} catch (e) {
  console.log(`Error: ${(e as Error).message}`);
}
