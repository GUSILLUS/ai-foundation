import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** Data folder: AF_DATA_DIR or ~/ai-foundation-data (same rule as shared project-registry.ts). */
function dataDir(env: NodeJS.ProcessEnv): string {
  return env.AF_DATA_DIR ?? path.join(homedir(), 'ai-foundation-data');
}

export interface ValidateLog {
  /** Always written: the latest run. */
  last: string;
  /** Written only by a failed run, so a passing rerun does not erase the failure. */
  lastFailed?: string;
}

/**
 * Keep the full output of a validate run in `metrics/validate-last.txt` and, for a failed run,
 * also in `metrics/validate-last-failed.txt`, so a one-off failure can be read after the fact.
 * Returns the written paths, or an error message; never throws — the log must not change the result.
 */
export function writeValidateLog(
  text: string,
  failed: boolean,
  env: NodeJS.ProcessEnv = process.env,
): ValidateLog | { error: string } {
  try {
    const dir = path.join(dataDir(env), 'metrics');
    mkdirSync(dir, { recursive: true });
    const last = path.join(dir, 'validate-last.txt');
    writeFileSync(last, text);
    if (!failed) return { last };
    const lastFailed = path.join(dir, 'validate-last-failed.txt');
    writeFileSync(lastFailed, text);
    return { last, lastFailed };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
