/**
 * What the guard needs from herdr: the current terminal's parent and labels (`hc get <id>`).
 * The JSON shape is read tolerantly: `parent` at the top or under `terminal`, labels as an
 * object or as `k=v` strings. Any error → undefined, and the caller fails open.
 */
import { hc } from '../shared/hook-runtime.ts';

export interface TerminalInfo {
  parent?: string;
  labels: Record<string, string>;
}

export function parseTerminal(v: unknown): TerminalInfo | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if ('error' in o) return undefined; // `hc` reports errors as `{"error":{…}}` (and a non-zero exit)
  const t = typeof o.terminal === 'object' && o.terminal !== null ? (o.terminal as Record<string, unknown>) : o;
  const labels: Record<string, string> = {};
  const raw = t.labels;
  if (Array.isArray(raw)) {
    for (const l of raw) {
      if (typeof l !== 'string') continue;
      const eq = l.indexOf('=');
      if (eq > 0) labels[l.slice(0, eq)] = l.slice(eq + 1);
    }
  } else if (typeof raw === 'object' && raw !== null) {
    for (const [k, val] of Object.entries(raw)) if (typeof val === 'string') labels[k] = val;
  }
  const parent = typeof t.parent === 'string' && t.parent ? t.parent : undefined;
  return { ...(parent ? { parent } : {}), labels };
}

/** `hc get <id>`; if that does not print JSON, `hc get <id> --json` (the exact CLI is checked in setup-wsl-herdr step 7). */
export function terminalInfo(id: string, env: NodeJS.ProcessEnv = process.env): TerminalInfo | undefined {
  return parseTerminal(hc(['get', id], { env }) ?? hc(['get', id, '--json'], { env }));
}

/** A worker: has a parent or carries `harness.role=worker` (stage-3-plan §8). */
export const isWorker = (t: TerminalInfo) => Boolean(t.parent) || t.labels['harness.role'] === 'worker';
