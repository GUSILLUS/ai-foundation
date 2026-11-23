#!/usr/bin/env node
/**
 * Deterministic part of the project-knowledge skill (ADR 0004). Always exits with code 0
 * and prints problems as text: the skill calls `where` while loading, and a failure there would break the skill.
 *
 *   where                              what is known about the current folder
 *   register --client <c> --project <p>  append the project to projects.json (never overwrites existing entries)
 *   index                              _topic.md, _index.md, the card's "Knowledge" section, record checks
 *   stale                              records whose code changed after verification
 *
 * Common options: --cwd <folder> (default — current).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  autoMemoryDir,
  buildIndex,
  lintRecords,
  locate,
  readRecords,
  registerProject,
  remotesOf,
  staleness,
  updateCardKnowledge,
} from '../lib/knowledge.ts';
import { CARD_LIMIT, dataDir, normalizeRemote, readRegistry, resolveProject } from '../lib/session-context.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { cwd: { type: 'string' }, client: { type: 'string' }, project: { type: 'string' } },
});
const cmd = positionals[0] ?? 'where';
const cwd = path.resolve(values.cwd ?? process.cwd());
const say = (...lines: string[]) => console.log(lines.join('\n'));

function current() {
  const reg = readRegistry(dataDir());
  if (!reg.ok) return { reg, res: undefined };
  return { reg, res: resolveProject(cwd, reg.projects) };
}

function countMd(dir: string): number {
  if (!existsSync(dir)) return 0;
  return readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith('.md')).length;
}

try {
  switch (cmd) {
    case 'where': {
      const { reg, res } = current();
      const remote = remotesOf(cwd)[0];
      say(`Folder: ${cwd}`, `Git remote: ${remote ? normalizeRemote(remote) : 'none'}`, `Data: ${dataDir()}`);
      if (!reg.ok) {
        say(reg.missing ? 'Registry: no projects.json yet — start with register.' : `Registry: ${reg.error} — fix it by hand, the skill does not overwrite it.`);
        break;
      }
      if (!res || res.kind !== 'found') {
        say(res?.kind === 'ambiguous' ? 'Project: the folder matches several registry entries — fix it by hand.' : 'Project: not registered — start with register.');
        break;
      }
      const loc = locate(res.entry);
      const card = existsSync(loc.cardFile) ? readFileSync(loc.cardFile, 'utf8').length : -1;
      const mem = autoMemoryDir(cwd);
      say(
        `Project: ${loc.client}/${loc.project} (found by ${res.by === 'remote' ? 'remote' : 'path'})`,
        `Card: ${card < 0 ? `none (${loc.cardFile})` : `${loc.cardFile} — ${card} / ${CARD_LIMIT} characters`}`,
        `Project knowledge: ${loc.knowledgeDir} — ${readRecords(loc.knowledgeDir).length} records`,
        `Client shared: ${loc.sharedDir} — ${readRecords(loc.sharedDir).length} records`,
        `Candidates: project ${countMd(path.join(loc.knowledgeDir, '_inbox'))}, client ${countMd(path.join(loc.sharedDir, '_inbox'))}`,
        `Auto memory: ${existsSync(mem) ? `${mem} — ${countMd(mem)} files` : 'none'}`,
      );
      break;
    }
    case 'register': {
      if (!values.client || !values.project) {
        say('--client and --project are required.');
        break;
      }
      const r = registerProject(cwd, values.client, values.project);
      say(r.ok ? r.message : `Not registered: ${r.message}`);
      break;
    }
    case 'index':
    case 'stale': {
      const { res } = current();
      if (!res || res.kind !== 'found') {
        say('Project not registered — run register first.');
        break;
      }
      const loc = locate(res.entry);
      const out: string[] = [];
      for (const [label, dir] of [['project', loc.knowledgeDir], ['client', loc.sharedDir]] as const) {
        const records = readRecords(dir);
        const st = staleness(records, cwd);
        const stale = st.filter((s) => s.state === 'stale');
        if (cmd === 'stale') {
          out.push(`${label}: ${stale.length} of ${records.length} stale`, ...stale.map((s) => `  ⚠ ${s.rel} — ${s.reason}`));
          out.push(...st.filter((s) => s.state === 'unknown').map((s) => `  ? ${s.rel} — ${s.reason}`));
          continue;
        }
        if (!existsSync(dir) && records.length === 0) continue;
        buildIndex(dir, new Map(st.map((s) => [s.rel, s])));
        const issues = lintRecords(records);
        out.push(`${label}: ${records.length} records, ${stale.length} stale`, ...issues.map((i) => `  ✘ ${i}`));
      }
      if (cmd === 'index') out.push(updateCardKnowledge(loc) ? 'Card: "Knowledge" section updated.' : 'No card yet — "Knowledge" section not updated.');
      say(...out);
      break;
    }
    default:
      say(`Unknown command "${cmd}". Available: where, register, index, stale.`);
  }
} catch (e) {
  say(`Error: ${(e as Error).message}`);
}
