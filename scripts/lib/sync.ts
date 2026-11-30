/**
 * Shared code sync logic: shared/<file> → plugins/<plugin>/lib/shared/<file>
 * per the map shared/sync.json. CLI — scripts/sync-shared.ts.
 *
 * Copy = a "do not edit" header + the source content; compared ignoring CRLF/LF.
 * In --check a missing copy and an extra file in lib/shared without a map entry are errors too.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const SHARED_DIR = 'shared';
export const MAP_FILE = 'shared/sync.json';
export const TARGET_SUBDIR = 'lib/shared';

export function header(source: string): string {
  return `// Generated from shared/${source} by \`npm run sync\`. Do not edit — make changes in shared/${source}.\n`;
}

interface Mapping {
  source: string;
  plugins: string[];
}

export interface SyncReport {
  errors: string[];
  changed: string[];
}

export function loadMap(root: string): Mapping[] {
  const raw = JSON.parse(readFileSync(path.join(root, MAP_FILE), 'utf8')) as { files?: unknown };
  if (!Array.isArray(raw.files)) throw new Error(`${MAP_FILE}: expected a files field — an array`);
  return raw.files.map((f, i) => {
    const m = f as Partial<Mapping>;
    if (typeof m.source !== 'string' || !Array.isArray(m.plugins) || m.plugins.some((p) => typeof p !== 'string')) {
      throw new Error(`${MAP_FILE} → files[${i}]: expected { "source": "<file>", "plugins": ["<plugin>"] }`);
    }
    if (m.source.includes('/') || m.source.includes('\\')) {
      throw new Error(`${MAP_FILE} → files[${i}]: source — a file name in shared/, no subfolders`);
    }
    return { source: m.source, plugins: m.plugins as string[] };
  });
}

const normalize = (s: string) => s.replace(/\r\n/g, '\n');

export function syncShared(root: string, mode: 'write' | 'check'): SyncReport {
  const report: SyncReport = { errors: [], changed: [] };
  let map: Mapping[];
  try {
    map = loadMap(root);
  } catch (e) {
    report.errors.push((e as Error).message);
    return report;
  }

  const expected = new Map<string, string>(); // relative copy path → expected content
  for (const { source, plugins } of map) {
    const srcFile = path.join(root, SHARED_DIR, source);
    if (!existsSync(srcFile)) {
      report.errors.push(`${MAP_FILE}: source shared/${source} does not exist`);
      continue;
    }
    const content = header(source) + normalize(readFileSync(srcFile, 'utf8'));
    for (const plugin of plugins) {
      if (!existsSync(path.join(root, 'plugins', plugin))) {
        report.errors.push(`${MAP_FILE}: plugin plugins/${plugin} does not exist`);
        continue;
      }
      expected.set(`plugins/${plugin}/${TARGET_SUBDIR}/${source}`, content);
    }
  }

  for (const [rel, content] of expected) {
    const file = path.join(root, rel);
    const current = existsSync(file) ? normalize(readFileSync(file, 'utf8')) : null;
    if (current === content) continue;
    if (mode === 'check') {
      report.errors.push(`${rel}: ${current === null ? 'no copy' : 'the copy differs from shared/'} — run npm run sync`);
    } else {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
      report.changed.push(rel);
    }
  }

  // Extra files in lib/shared — stale copies without a map entry.
  const pluginsDir = path.join(root, 'plugins');
  const plugins = existsSync(pluginsDir) ? readdirSync(pluginsDir) : [];
  for (const plugin of plugins) {
    const dir = path.join(pluginsDir, plugin, ...TARGET_SUBDIR.split('/'));
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const rel = `plugins/${plugin}/${TARGET_SUBDIR}/${name}`;
      if (!expected.has(rel)) report.errors.push(`${rel}: no entry in ${MAP_FILE} — delete the file or add it to the map`);
    }
  }
  return report;
}
