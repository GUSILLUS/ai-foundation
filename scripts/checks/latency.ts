import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DEFAULT_CONFIG } from '../../shared/harness-config.ts';
import { isObject, listPluginDirs, readJson } from '../lib/repo.ts';
import { emptyResult, type Check } from '../lib/types.ts';

/** Events on the path of every tool call or prompt: the hot budget applies (stage-3-plan §6). */
export const HOT_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'UserPromptSubmit']);
export const RUNS = 5;

export interface HookEntry {
  plugin: string;
  event: string;
  matcher?: string;
  /** Script path relative to the plugin folder. */
  script: string;
}

/** Every `node` hook of every plugin, one entry per event and script. */
export function collectHooks(root: string): HookEntry[] {
  const out: HookEntry[] = [];
  const seen = new Set<string>();
  for (const plugin of listPluginDirs(root)) {
    const r = readJson(path.join(root, 'plugins', plugin, 'hooks', 'hooks.json'));
    if (!r.ok || !isObject(r.value) || !isObject(r.value.hooks)) continue;
    for (const [event, groups] of Object.entries(r.value.hooks)) {
      if (!Array.isArray(groups)) continue;
      for (const g of groups) {
        if (!isObject(g) || !Array.isArray(g.hooks)) continue;
        for (const h of g.hooks) {
          if (!isObject(h) || h.command !== 'node' || !Array.isArray(h.args) || typeof h.args[0] !== 'string') continue;
          const script = h.args[0].replace('${CLAUDE_PLUGIN_ROOT}/', '');
          const key = `${plugin} ${event} ${script}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ plugin, event, script, ...(typeof g.matcher === 'string' ? { matcher: g.matcher } : {}) });
        }
      }
    }
  }
  return out;
}

/** A synthetic hook input for the event; the tool is the first alternative of the matcher. */
export function syntheticInput(event: string, matcher: string | undefined, cwd: string): Record<string, unknown> {
  const base = { session_id: 'latency-check', transcript_path: path.join(cwd, 'no-transcript.jsonl'), cwd, hook_event_name: event };
  const tool = matcher?.split('|')[0]?.trim() || 'Read';
  const toolInput = tool === 'Bash' ? { command: 'git status' } : tool === 'Agent' ? { prompt: 'x' } : { file_path: path.join(cwd, 'README.md') };
  switch (event) {
    case 'PreToolUse':
      return { ...base, tool_name: tool, tool_input: toolInput };
    case 'PostToolUse':
      return { ...base, tool_name: tool, tool_input: toolInput, tool_response: {} };
    case 'PostToolUseFailure':
      return { ...base, tool_name: tool, tool_input: toolInput, error: 'Exit code 1' };
    case 'PermissionDenied':
      return { ...base, tool_name: tool, tool_input: toolInput };
    case 'UserPromptSubmit':
      return { ...base, prompt: 'check latency' };
    case 'SessionStart':
      return { ...base, source: 'startup' };
    case 'SessionEnd':
      return { ...base, reason: matcher ?? 'other' };
    case 'PreCompact':
      return { ...base, trigger: 'auto', custom_instructions: '' };
    case 'Stop':
    case 'SubagentStop':
      return { ...base, stop_hook_active: false };
    default:
      return base;
  }
}

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export interface Measurement extends HookEntry {
  medianMs: number;
  budgetMs: number;
  ok: boolean;
}

/**
 * Runs each hook `runs` times as Claude Code would (node + script, JSON on stdin) in a sandbox:
 * temporary HOME, data folder and plugin data, so nothing real is read or written. The plugins are
 * copied there first: an installed plugin has no repository `package.json` above it, and that changes
 * how fast Node loads its `.ts` files.
 */
export function measureHooks(root: string, runs = RUNS): Measurement[] {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'af-latency-'));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: sandbox,
    USERPROFILE: sandbox,
    AF_DATA_DIR: path.join(sandbox, 'data'),
    CLAUDE_PLUGIN_DATA: path.join(sandbox, 'plugin-data'),
  };
  const out: Measurement[] = [];
  try {
    const hooks = collectHooks(root);
    const installed = (plugin: string) => path.join(sandbox, 'plugins', plugin);
    for (const plugin of new Set(hooks.map((h) => h.plugin))) {
      cpSync(path.join(root, 'plugins', plugin), installed(plugin), { recursive: true });
    }
    for (const h of hooks) {
      const script = path.join(installed(h.plugin), h.script);
      if (!existsSync(script)) continue;
      const input = JSON.stringify(syntheticInput(h.event, h.matcher, root));
      const times: number[] = [];
      for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        spawnSync(process.execPath, [script], {
          input,
          env: { ...env, CLAUDE_PLUGIN_ROOT: installed(h.plugin) },
          cwd: root,
          timeout: 15_000,
          stdio: ['pipe', 'ignore', 'ignore'],
          windowsHide: true,
        });
        times.push(performance.now() - t0);
      }
      const budgetMs = HOT_EVENTS.has(h.event) ? DEFAULT_CONFIG.latency.hotMs : DEFAULT_CONFIG.latency.otherMs;
      const medianMs = Math.round(median(times));
      out.push({ ...h, medianMs, budgetMs, ok: medianMs <= budgetMs });
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  return out;
}

/** Node start-up alone, for comparison: an empty script. */
function nodeBaseline(runs: number): number {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
    times.push(performance.now() - t0);
  }
  return Math.round(median(times));
}

/**
 * Hook latency (stage-3-plan §6, ADR 0008 T5): a warning, never an error. Budgets — `latency` in the
 * harness config defaults (hot 50 ms for PreToolUse, PostToolUse, UserPromptSubmit; 200 ms otherwise).
 */
export const latencyCheck: Check = {
  id: 'latency',
  title: 'Hook latency budget',
  run: ({ root }) => {
    const res = emptyResult();
    const m = measureHooks(root);
    if (m.length === 0) {
      res.notes.push('no hooks');
      return res;
    }
    for (const x of m) {
      if (!x.ok) res.warnings.push(`${x.plugin} ${x.event} ${x.script}: median ${x.medianMs} ms, budget ${x.budgetMs} ms`);
    }
    res.notes.push(`${m.length} hook(s), node start-up ${nodeBaseline(RUNS)} ms; slowest ${m.reduce((a, b) => (b.medianMs > a.medianMs ? b : a)).medianMs} ms`);
    return res;
  },
};
