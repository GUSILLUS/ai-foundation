import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { HarnessConfig } from './shared/harness-config.ts';

/**
 * herdr role templates (docs/stage-3-plan.md §8 "Role templates"): our texts in `af-core/templates/roles/<role>.md`
 * are rendered into herdr's template folder, so `hc run worker "<task>"` starts a worker with our standing prompt.
 * Only the files of our roles are read and written; other templates in the folder are left alone.
 */

/** Roles setup installs. The others (researcher, reviewer, verifier, debugger) come later with T12. */
export const ROLES = ['worker', 'scout'] as const;

/** A model name safe to put on a program line; anything else is replaced by the default. */
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/;

/** Tools a scout may not use: it runs in the main checkout, which nothing may edit. Bash side effects stay prompt-only. */
export const SCOUT_DISALLOWED = ['Edit', 'Write', 'NotebookEdit', 'Agent'] as const;

/**
 * Program line per role (ADR 0008 T12: tiers are config, not code): `worker` runs `worker.command`; `scout` runs the
 * same program with `--model <roles.scout.model>` (default `haiku`) and `--disallowedTools` for the edit and agent tools.
 * With the account launcher installed (ADR 0009), a leading bare `claude` becomes the launcher's path: `hc run` looks a
 * program up on the herdr server's PATH, which lacks the shell profile's launcher folder.
 */
export function roleCommands(cfg: Pick<HarnessConfig, 'worker' | 'roles'>, launcher?: string): Record<string, string> {
  let base = cfg.worker.command.trim() || 'claude';
  if (launcher && !/\s/.test(launcher) && /^claude(\s|$)/.test(base)) base = launcher + base.slice('claude'.length);
  const model = MODEL.test(cfg.roles.scout.model) ? cfg.roles.scout.model : 'haiku';
  return { worker: base, scout: `${base} --model ${model} --disallowedTools ${SCOUT_DISALLOWED.join(' ')}` };
}

/** A role's program: from the map (default `claude`), or the one string for every role. */
const commandOf = (commands: string | Record<string, string>, role: string) => (typeof commands === 'string' ? commands : (commands[role] ?? 'claude'));

export const ROLES_SRC = path.join(import.meta.dirname, '..', 'templates', 'roles');

/** herdr's template folder: `$XDG_CONFIG_HOME/herdr-core/templates`, else `~/.config/herdr-core/templates`. */
export function templatesDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const base = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(home, '.config');
  return path.join(base, 'herdr-core', 'templates');
}

/** The template text with its program line filled in. A command with a line break is refused for `claude`. */
export function renderRole(source: string, command: string): string {
  const cmd = command.trim() && !/[\r\n]/.test(command) ? command.trim() : 'claude';
  return source.replaceAll('{{command}}', cmd);
}

export type RoleStatus = 'ok' | 'missing' | 'differs';

export interface RoleCheck {
  role: string;
  file: string;
  status: RoleStatus;
  wanted: string;
  /** The program line written into the template. */
  command: string;
}

export function checkRoles(dest: string, commands: string | Record<string, string>, src: string = ROLES_SRC, roles: readonly string[] = ROLES): RoleCheck[] {
  return roles.map((role) => {
    const file = path.join(dest, `${role}.md`);
    const command = renderRole('{{command}}', commandOf(commands, role));
    const wanted = renderRole(readFileSync(path.join(src, `${role}.md`), 'utf8'), command);
    let status: RoleStatus = 'missing';
    if (existsSync(file)) status = readFileSync(file, 'utf8') === wanted ? 'ok' : 'differs';
    return { role, file, status, wanted, command };
  });
}

/** Writes the roles not `ok`; a template that differs is backed up to `<role>.md.bak` first. Returns the written roles. */
export function applyRoles(dest: string, commands: string | Record<string, string>, src: string = ROLES_SRC, roles: readonly string[] = ROLES): string[] {
  const todo = checkRoles(dest, commands, src, roles).filter((c) => c.status !== 'ok');
  if (!todo.length) return [];
  mkdirSync(dest, { recursive: true });
  for (const c of todo) {
    if (c.status === 'differs') copyFileSync(c.file, `${c.file}.bak`);
    writeFileSync(c.file, c.wanted);
  }
  return todo.map((c) => c.role);
}

export function formatRoles(checks: RoleCheck[]): string {
  const L = ['| herdr template | Status | Program |', '| --- | --- | --- |'];
  for (const c of checks) L.push(`| \`${c.role}\` | ${c.status} | \`${c.command}\` |`);
  const todo = checks.filter((c) => c.status !== 'ok').length;
  L.push(
    '',
    todo
      ? `${todo} herdr template(s) to write in ${path.dirname(checks[0]!.file)}; a changed one is backed up to <role>.md.bak. Program from \`worker.command\` (and \`roles.scout.model\` for the scout) in harness.json.`
      : 'herdr templates are in place.',
  );
  return L.join('\n') + '\n';
}
