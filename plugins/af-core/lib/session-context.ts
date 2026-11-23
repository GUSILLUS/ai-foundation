/**
 * Context at session start (ADR 0004): global rules + project card.
 *
 * The project is identified only by the registry ~/ai-foundation-data/projects.json — by git remote,
 * falling back to the path. Guessing by folder name is not allowed (principle 8, client isolation).
 * Only files are read: git is not run, no network.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { HookInput, HookOutcome } from './shared/hook-runtime.ts';
import { dataDir, readRegistry, resolveProject } from './shared/project-registry.ts';

export * from './shared/project-registry.ts';

export const SESSION_START_LIMIT = 10_000;
export const CARD_LIMIT = 6_000;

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
  env?: NodeJS.ProcessEnv;
}

export function buildSessionContext(input: HookInput, opts: BuildOptions): HookOutcome {
  const rules = opts.rules.trim();
  const dir = dataDir(opts.env);
  const parts = [rules];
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
      return finish();
    }
    return finish(`${reg.error} — project context not added`);
  }

  const res = resolveProject(cwd, reg.projects);
  if (res.kind === 'ambiguous') return finish('the folder matches several projects in projects.json — project context not added');
  if (res.kind === 'unknown') {
    parts.push('Project context: this folder is not registered in projects.json — there is no project card, the basics will have to be discovered.');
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
  const card = truncateCard(readFileSync(cardFile, 'utf8').replace(/^﻿/, '').trim());
  const note = card.truncated ? `\n\n_(Card cut to ${CARD_LIMIT} characters; full card — ${cardFile}.)_` : '';
  parts.push(`# Project ${client}/${project}\n\n${card.text}${note}\n\n${knowledge}.`);
  return finish(card.truncated ? `card ${client}/${project} is longer than ${CARD_LIMIT} characters — cut` : undefined);
}
