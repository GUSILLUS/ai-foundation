// Generated from shared/harness-config.ts by `npm run sync`. Do not edit — make changes in shared/harness-config.ts.
/**
 * AI Foundation harness config (docs/stage-3-plan.md §2): thresholds, paths and lists live in one file,
 * `<data>/config/harness.json`, not in code. A missing file, an invalid file or a missing key falls back
 * to the shipped default — config never breaks a hook (principle 6). Nothing in it is secret.
 *
 * Canonical source — shared/harness-config.ts; copies in plugins/<plugin>/lib/shared/ (npm run sync).
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { dataDir } from './project-registry.ts';

export interface HarnessConfig {
  /** Root of herdr worker worktrees: `<worktreeDir>/<repo>/<type>-<name>` (ADR 0008, open item 7). */
  worktreeDir: string;
  handoff: { warnTokens: number; strongTokens: number; toolOutputTokens: number; restart: boolean };
  guard: {
    /**
     * Commands that print secrets, as word prefixes: `["op", "read"]`. Words that start with `-` match a flag
     * anywhere in the command (`["gpg", "--decrypt"]`); the other words match a run of its positional words.
     */
    secretCommands: string[][];
    /** Exceptions: a command whose program and first positional words match one of these is allowed (`["pass", "ls"]`). */
    secretCommandsAllow: string[][];
    /** Deny the built-in Agent tool in a herdr lead session (`agent-in-herdr`). Off until lead and workers exist (plan step 3). */
    agentInHerdr: boolean;
  };
  review: {
    /** `review-gate`: deny `git commit` of level ≥ 2 staged changes until they pass review (plan step 2e). */
    gate: boolean;
    /** Model for the verify call (`claude -p --model`); must differ from the authoring session's (ADR 0003 §3). */
    verifyModel: string;
    /** `--max-budget-usd` for one verify call. */
    verifyBudgetUsd: number;
  };
  worker: {
    /** Program line of the herdr `worker` template that `setup` writes (`claude`; `claude --plugin-dir <repo>/plugins` before a release). */
    command: string;
    /**
     * Git-ignored files `worker.ts start` copies from the main checkout into a worker's worktree when the main checkout
     * has no `.worktreeinclude` (gitignore syntax, so `.env` matches at any depth). A list from the file replaces this one;
     * `[]` copies nothing.
     */
    include: string[];
  };
  roles: {
    /** Read-only lookup helper started by the lead (`worker.ts scout`); `setup` writes `<worker.command> --model <model>` into its template. ADR 0008 T12: smallest tier. */
    scout: { model: string };
  };
  latency: { hotMs: number; otherMs: number };
  events: { maxBytes: number };
  /** Desktop notification with sound (shared notify.ts; ADR 0008 T-item 7). Opt-in per machine. */
  notify: {
    enabled: boolean;
    /** handoff: warn, strong, saved, missed; attention: Claude Code `Notification` (needs input / permission); stop: turn finished. */
    events: { handoff: boolean; attention: boolean; stop: boolean };
    /** Play a sound with the toast; inside herdr never (herdr beeps itself). */
    sound: boolean;
  };
}

export const DEFAULT_CONFIG: HarnessConfig = {
  worktreeDir: '~/.herdr/worktrees',
  handoff: { warnTokens: 150_000, strongTokens: 230_000, toolOutputTokens: 350_000, restart: false },
  guard: {
    secretCommands: [
      ['pass'],
      ['gopass'],
      ['op', 'read'],
      ['op', 'item', 'get'],
      ['op', 'document', 'get'],
      ['op', 'run'],
      ['op', 'inject'],
      ['op', 'signin'],
      ['bw', 'get'],
      ['bw', 'list'],
      ['bw', 'unlock'],
      ['bw', 'login'],
      ['bw', 'export'],
      ['secret-tool', 'lookup'],
      ['secret-tool', 'search'],
      ['security', 'find-generic-password'],
      ['security', 'find-internet-password'],
      ['gpg', '-d'],
      ['gpg', '--decrypt'],
      ['age', '-d'],
      ['age', '--decrypt'],
      ['sops', '-d'],
      ['sops', '--decrypt'],
      ['sops', 'exec-env'],
      ['sops', 'exec-file'],
      ['ansible-vault', 'view'],
      ['ansible-vault', 'decrypt'],
      ['vault', 'kv', 'get'],
      ['vault', 'read'],
      ['vault', 'print', 'token'],
      ['aws', 'secretsmanager', 'get-secret-value'],
      ['aws', 'ssm', 'get-parameter', '--with-decryption'],
      ['aws', 'ssm', 'get-parameters', '--with-decryption'],
      ['aws', 'ssm', 'get-parameters-by-path', '--with-decryption'],
      ['aws', 'configure', 'get'],
      ['aws', 'configure', 'export-credentials'],
      ['aws', 'sts', 'get-session-token'],
      ['aws', 'ecr', 'get-login-password'],
      ['gcloud', 'secrets', 'versions', 'access'],
      ['gcloud', 'auth', 'print-access-token'],
      ['gcloud', 'auth', 'print-identity-token'],
      ['gcloud', 'auth', 'application-default', 'print-access-token'],
      ['az', 'keyvault', 'secret', 'show'],
      ['az', 'account', 'get-access-token'],
      ['kubectl', 'get', 'secret'],
      ['kubectl', 'get', 'secrets'],
      ['doppler', 'secrets'],
      ['infisical', 'secrets'],
      ['infisical', 'export'],
      ['heroku', 'config'],
      ['heroku', 'auth:token'],
      ['railway', 'variables'],
      ['gh', 'auth', 'token'],
      ['gh', 'auth', 'status', '--show-token'],
      ['gh', 'auth', 'status', '-t'],
      ['git', 'credential', 'fill'],
    ],
    secretCommandsAllow: [
      ...['ls', 'list', 'find', 'search', 'init', 'git', 'rm', 'mv', 'cp', 'version', 'help', 'sync', 'config'].flatMap((sub) => [
        ['pass', sub],
        ['gopass', sub],
      ]),
    ],
    agentInHerdr: false,
  },
  review: { gate: true, verifyModel: 'haiku', verifyBudgetUsd: 0.5 },
  worker: { command: 'claude', include: ['.env', '.env.*'] },
  roles: { scout: { model: 'haiku' } },
  latency: { hotMs: 50, otherMs: 200 },
  events: { maxBytes: 1_048_576 },
  notify: { enabled: false, events: { handoff: true, attention: true, stop: false }, sound: true },
};

export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(dataDir(env), 'config', 'harness.json');
}

/** `~` or `~/…` → the home folder; other paths unchanged. */
export function expandHome(p: string, home: string = homedir()): string {
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(home, p.slice(2));
  return p;
}

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Takes a value from the file only when it has the default's type; anything else keeps the default. */
function merge<T>(def: T, raw: unknown): T {
  if (isPlain(def)) {
    if (!isPlain(raw)) return def;
    const out: Plain = {};
    for (const [k, v] of Object.entries(def as Plain)) out[k] = merge(v, raw[k]);
    return out as T;
  }
  if (Array.isArray(def)) {
    if (!Array.isArray(raw)) return def;
    // A list of patterns (`worker.include`) is replaced as a whole: the file says exactly which patterns apply.
    if (def.every((x) => typeof x === 'string')) return (raw.every((x) => typeof x === 'string' && x.trim() !== '') ? raw : def) as T;
    const ok = raw.every((x) => Array.isArray(x) && x.length > 0 && x.every((w) => typeof w === 'string' && w !== ''));
    if (!ok) return def;
    // Lists from the file extend the shipped ones: a config cannot drop a default by accident (exceptions go in `…Allow`).
    const seen = new Set(def.map((x) => JSON.stringify(x)));
    return [...def, ...raw.filter((x) => !seen.has(JSON.stringify(x)))] as T;
  }
  if (typeof def === 'number') return (typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : def) as T;
  return (typeof raw === typeof def ? raw : def) as T;
}

/** The effective config: shipped defaults overlaid with valid values from the file. */
export function loadHarnessConfig(env: NodeJS.ProcessEnv = process.env): HarnessConfig {
  const file = configPath(env);
  if (!existsSync(file)) return DEFAULT_CONFIG;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return DEFAULT_CONFIG;
  }
  return merge(DEFAULT_CONFIG, raw);
}
