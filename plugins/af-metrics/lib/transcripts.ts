import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

/**
 * Reading Claude Code transcripts (ADR 0001, item 11; ADR 0002).
 * The format is internal and changes between versions — only file discovery and safe line parsing here.
 */

export interface ConfigDir {
  dir: string;
  /** Where the path came from: a flag, an environment variable or the default ~/.claude. */
  source: 'flag' | 'CLAUDE_CONFIG_DIR' | 'default';
}

export function resolveConfigDir(flag?: string): ConfigDir {
  if (flag) return { dir: path.resolve(flag), source: 'flag' };
  if (process.env.CLAUDE_CONFIG_DIR) return { dir: path.resolve(process.env.CLAUDE_CONFIG_DIR), source: 'CLAUDE_CONFIG_DIR' };
  return { dir: path.join(os.homedir(), '.claude'), source: 'default' };
}

/** AI Foundation data folder on this machine — outside any git (CLAUDE.md, "Structure"). */
export function dataDir(): string {
  return path.join(os.homedir(), 'ai-foundation-data');
}

/** All *.jsonl under <config>/projects, recursively (subagent transcripts may lie deeper). */
export function findTranscriptFiles(configDir: string): string[] {
  const root = path.join(configDir, 'projects');
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(full);
    }
  };
  if (existsSync(root) && statSync(root).isDirectory()) walk(root);
  return out.sort();
}

export type Line =
  | { kind: 'record'; record: Record<string, unknown> }
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'non-object' };

/** Streaming JSONL reading: files can be large, so line by line. Never throws. */
export async function* readLines(file: string): AsyncGenerator<Line> {
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim() === '') {
      yield { kind: 'empty' };
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      yield { kind: 'invalid' };
      continue;
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      yield { kind: 'record', record: value as Record<string, unknown> };
    } else {
      yield { kind: 'non-object' };
    }
  }
}

/** Value at path `a.b.c`; arrays are not expanded. */
export function getPath(obj: unknown, dotted: string): unknown {
  let cur: unknown = obj;
  for (const key of dotted.split('.')) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}
