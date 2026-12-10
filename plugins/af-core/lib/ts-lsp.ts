/**
 * TypeScript language server choice (ADR 0007 G2). TypeScript 7 ships its own server (`tsc --lsp --stdio`) and
 * no `tsserver.js`, so `typescript-language-server` cannot start on it; TypeScript 5–6 projects still need it.
 * The project's own TypeScript decides: found by walking up from the workspace folder.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type Server =
  | { kind: 'native'; tsDir: string; version: string }
  | { kind: 'tsls'; reason: string };

/** The `node_modules/typescript` folder nearest to `start`, with its version, or undefined. */
export function findTypeScript(start: string): { dir: string; version: string } | undefined {
  let dir = path.resolve(start);
  for (;;) {
    const pkg = path.join(dir, 'node_modules', 'typescript', 'package.json');
    if (existsSync(pkg)) {
      try {
        const v = (JSON.parse(readFileSync(pkg, 'utf8')) as { version?: unknown }).version;
        if (typeof v === 'string') return { dir: path.dirname(pkg), version: v };
      } catch {
        // unreadable package.json: keep looking higher up
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function pickServer(start: string): Server {
  const ts = findTypeScript(start);
  if (!ts) return { kind: 'tsls', reason: 'no project TypeScript' };
  const major = Number(ts.version.split('.')[0]);
  if (major >= 7) return { kind: 'native', tsDir: ts.dir, version: ts.version };
  return { kind: 'tsls', reason: `TypeScript ${ts.version}` };
}

/** Path of the native TypeScript 7 binary, by the package's own `getExePath`; undefined when it is missing or fails. */
export async function nativeExe(tsDir: string): Promise<string | undefined> {
  const helper = path.join(tsDir, 'lib', 'getExePath.js');
  if (!existsSync(helper)) return undefined;
  try {
    const mod = (await import(pathToFileURL(helper).href)) as { default?: () => string };
    const exe = mod.default?.();
    return exe && existsSync(exe) ? exe : undefined;
  } catch {
    return undefined;
  }
}
