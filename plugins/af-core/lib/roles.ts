import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * herdr role templates (docs/stage-3-plan.md §8 "Role templates"): our texts in `af-core/templates/roles/<role>.md`
 * are rendered into herdr's template folder, so `hc run worker "<task>"` starts a worker with our standing prompt.
 * Only the files of our roles are read and written; other templates in the folder are left alone.
 */

/** Roles setup installs. The others (scout, researcher, reviewer, verifier, debugger) come with T12. */
export const ROLES = ['worker'] as const;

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
}

export function checkRoles(dest: string, command: string, src: string = ROLES_SRC, roles: readonly string[] = ROLES): RoleCheck[] {
  return roles.map((role) => {
    const file = path.join(dest, `${role}.md`);
    const wanted = renderRole(readFileSync(path.join(src, `${role}.md`), 'utf8'), command);
    let status: RoleStatus = 'missing';
    if (existsSync(file)) status = readFileSync(file, 'utf8') === wanted ? 'ok' : 'differs';
    return { role, file, status, wanted };
  });
}

/** Writes the roles not `ok`; a template that differs is backed up to `<role>.md.bak` first. Returns the written roles. */
export function applyRoles(dest: string, command: string, src: string = ROLES_SRC, roles: readonly string[] = ROLES): string[] {
  const todo = checkRoles(dest, command, src, roles).filter((c) => c.status !== 'ok');
  if (!todo.length) return [];
  mkdirSync(dest, { recursive: true });
  for (const c of todo) {
    if (c.status === 'differs') copyFileSync(c.file, `${c.file}.bak`);
    writeFileSync(c.file, c.wanted);
  }
  return todo.map((c) => c.role);
}

export function formatRoles(checks: RoleCheck[], command: string): string {
  const L = ['| herdr template | Status | Program |', '| --- | --- | --- |'];
  for (const c of checks) L.push(`| \`${c.role}\` | ${c.status} | \`${renderRole('{{command}}', command)}\` |`);
  const todo = checks.filter((c) => c.status !== 'ok').length;
  L.push(
    '',
    todo
      ? `${todo} herdr template(s) to write in ${path.dirname(checks[0]!.file)}; a changed one is backed up to <role>.md.bak. Program from \`worker.command\` in harness.json.`
      : 'herdr templates are in place.',
  );
  return L.join('\n') + '\n';
}
