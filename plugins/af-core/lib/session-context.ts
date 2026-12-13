/**
 * Context at session start (ADR 0004): global rules + project card.
 *
 * The project is identified only by the registry ~/ai-foundation-data/projects.json — by git remote,
 * falling back to the path. Guessing by folder name is not allowed (principle 8, client isolation).
 * Only files are read: git is not run, no network.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { HookInput, HookOutcome } from './shared/hook-runtime.ts';
import { dataDir, findRepoRoot, readRegistry, resolveProject, unregisteredDir } from './shared/project-registry.ts';

export * from './shared/project-registry.ts';

export const SESSION_START_LIMIT = 10_000;
export const CARD_LIMIT = 6_000;

export const REGISTER_OFFER =
  'At the end of your first reply, offer the user in one line to register this repository (`/af-core:project-knowledge` — a project card and knowledge base that load at every start). Offer once: if they decline or ignore it, do not bring it up again.';

/**
 * True once per unregistered repository, in its main checkout only (principle 10, plan §11a): the offer marker lives in its
 * `unregistered/<repo>/` data folder. Not a repository, or the marker cannot be written → false (no offer).
 */
export function firstOfferFor(cwd: string, env?: NodeJS.ProcessEnv): boolean {
  const root = findRepoRoot(cwd);
  if (!root) return false;
  const marker = path.join(unregisteredDir(root, env), 'registration-offered');
  try {
    if (!statSync(path.join(root, '.git')).isDirectory()) return false; // a linked worktree (a worker): the main checkout offers
    if (existsSync(marker)) return false;
    mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
    writeFileSync(marker, `${new Date().toISOString()}\n`, { flag: 'wx', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

// ---------- building the context ----------

/** Cut the card at a `## ` section boundary within the limit. */
export function truncateCard(text: string, limit = CARD_LIMIT): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const head = text.slice(0, limit);
  const cut = head.lastIndexOf('\n## ');
  return { text: (cut > 0 ? head.slice(0, cut) : head).trimEnd(), truncated: true };
}

export interface BuildOptions {
  rules: string;
  /** Lead rules and start housekeeping (lib/lead.ts) — right after the rules, before the card, which is cut to fit. */
  lead?: string;
  env?: NodeJS.ProcessEnv;
}

export function buildSessionContext(input: HookInput, opts: BuildOptions): HookOutcome {
  const rules = opts.rules.trim();
  const dir = dataDir(opts.env);
  const parts = [rules, opts.lead?.trim() ?? ''];
  const finish = (notice?: string): HookOutcome => {
    let text = parts.filter(Boolean).join('\n\n');
    if (text.length > SESSION_START_LIMIT) text = text.slice(0, SESSION_START_LIMIT - 1) + '…';
    return notice ? { kind: 'context', text, notice } : { kind: 'context', text };
  };

  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
  if (!cwd) return finish('no cwd in input — project context not added');

  const reg = readRegistry(dir);
  if (!reg.ok) {
    if (reg.missing) {
      parts.push('Project context: there is no project registry yet (projects.json in ai-foundation-data).');
      if (firstOfferFor(cwd, opts.env)) parts.push(REGISTER_OFFER);
      return finish();
    }
    return finish(`${reg.error} — project context not added`);
  }

  const res = resolveProject(cwd, reg.projects);
  if (res.kind === 'ambiguous') return finish('the folder matches several projects in projects.json — project context not added');
  if (res.kind === 'unknown') {
    parts.push('Project context: this folder is not registered in projects.json — there is no project card, the basics will have to be discovered.');
    if (firstOfferFor(cwd, opts.env)) parts.push(REGISTER_OFFER);
    return finish();
  }

  const { client, project } = res.entry;
  const projectDir = path.join(dir, 'projects', client, project);
  const cardFile = path.join(projectDir, 'context.md');
  const knowledge = [
    `Knowledge base: ${path.join(projectDir, 'knowledge')}`,
    `client shared: ${path.join(dir, 'projects', client, '_shared', 'knowledge')}`,
  ].join('; ');
  if (!existsSync(cardFile)) {
    parts.push(`# Project ${client}/${project}\n\nNo project card yet (${cardFile}). ${knowledge}.`);
    return finish(`no project card for ${client}/${project} yet`);
  }
  // The card gives way to the rules and the lead section: the whole context stays within the SessionStart limit.
  const used = parts.filter(Boolean).join('\n\n').length;
  const header = `# Project ${client}/${project}\n\n`.length + knowledge.length + 200;
  const limit = Math.max(1_000, Math.min(CARD_LIMIT, SESSION_START_LIMIT - used - header));
  const card = truncateCard(readFileSync(cardFile, 'utf8').replace(/^\uFEFF/, '').trim(), limit);
  const note = card.truncated ? `\n\n_(Card cut to ${limit} characters; full card — ${cardFile}.)_` : '';
  parts.push(`# Project ${client}/${project}\n\n${card.text}${note}\n\n${knowledge}.`);
  return finish(card.truncated ? `card ${client}/${project} is longer than ${limit} characters — cut` : undefined);
}
