#!/usr/bin/env node
/**
 * AI Foundation machine setup (af-core, setup skill): Claude Code user settings we rely on.
 *
 *   (no flags)           check — print the table, write nothing
 *   --apply              write the recommended values (backup: settings.json.bak)
 *   --config-dir <dir>   Claude Code folder (default CLAUDE_CONFIG_DIR or ~/.claude)
 *   --templates-dir <d>  herdr template folder (default ~/.config/herdr-core/templates); templates are checked
 *                        only when this flag is given, or `hc` is installed and --config-dir is not
 *   --replace-statusline with --apply: also replace a `statusLine` that is not ours (otherwise it is left alone)
 *   --install-launcher   write the `claude` account launcher (ADR 0009) to <data>/launcher; nothing else
 *
 * The launcher is checked when harness.json has an `accounts` key or the launcher folder exists.
 *
 * Exit: 0 — done (or nothing to do); 1 — settings.json is invalid; 2 — bad flags.
 */
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { checkLauncher, formatLauncher, installedLauncher, installLauncher, launcherDir } from '../lib/launcher.ts';
import { applyRoles, checkRoles, formatRoles, roleCommands, templatesDir } from '../lib/roles.ts';
import { applySettings, checkSettings, formatState } from '../lib/setup.ts';
import { checkStatusline, formatStatusline } from '../lib/statusline-setup.ts';
import { loadHarnessConfig } from '../lib/shared/harness-config.ts';
import { runTool } from '../lib/shared/hook-runtime.ts';

let values: { apply?: boolean; 'replace-statusline'?: boolean; 'config-dir'?: string; 'templates-dir'?: string; 'install-launcher'?: boolean };
try {
  ({ values } = parseArgs({
    options: { apply: { type: 'boolean' }, 'replace-statusline': { type: 'boolean' }, 'config-dir': { type: 'string' }, 'templates-dir': { type: 'string' }, 'install-launcher': { type: 'boolean' } },
  }));
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(2);
}

const configDir = path.resolve(values['config-dir'] ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), '.claude'));
const file = path.join(configDir, 'settings.json');
// The real herdr folder only on a plain run: a run for another Claude folder (tests included) never touches it.
const rolesDest = values['templates-dir']
  ? path.resolve(values['templates-dir'])
  : !values['config-dir'] && runTool('hc', ['--version']).ok
    ? templatesDir()
    : undefined;
// The status line copies go to the data folder: only on a plain run, or when the data folder is set explicitly.
const withStatusline = !values['config-dir'] || Boolean(process.env.AF_DATA_DIR);
const home = homedir();
const tilde = (p: string) => (p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p);
const commands = roleCommands(loadHarnessConfig(), installedLauncher());

if (values['install-launcher']) {
  try {
    const written = installLauncher();
    process.stdout.write(written.length ? `Launcher written: ${written.join(', ')} (${launcherDir()}).\n` : `Launcher already in place (${launcherDir()}).\n`);
    process.stdout.write('\n' + formatLauncher(checkLauncher()));
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(1);
  }
  process.exit(0);
}

/** The launcher table only where it is set up or wanted: an `accounts` key or an installed launcher. */
function launcherSection(): string {
  const c = checkLauncher();
  if (c.map.status === 'missing' && c.files === 'missing') return '\nClaude account by folder (ADR 0009): not set up (optional; see the skill\'s "Account by folder" section).\n';
  return '\n' + formatLauncher(c);
}

if (values.apply) {
  try {
    const changed = applySettings(file, undefined, undefined, withStatusline ? { env: process.env, replace: Boolean(values['replace-statusline']) } : undefined);
    process.stdout.write(changed.length ? `Applied: ${changed.join(', ')}. Backup: settings.json.bak. Takes effect in the next session.\n` : 'Nothing to apply in settings.json.\n');
    if (withStatusline) {
      const left = checkStatusline(file);
      if (left.setting === 'differs') process.stdout.write('statusLine left as it is: it is not ours. Add --replace-statusline to replace it.\n');
    }
    if (rolesDest) {
      const roles = applyRoles(rolesDest, commands);
      process.stdout.write(roles.length ? `herdr templates written: ${roles.join(', ')} (${rolesDest}).\n` : 'herdr templates already in place.\n');
    }
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(1);
  }
} else {
  const state = checkSettings(file);
  process.stdout.write(formatState(state));
  if (withStatusline) process.stdout.write('\n' + formatStatusline(checkStatusline(file), tilde));
  if (rolesDest) process.stdout.write('\n' + formatRoles(checkRoles(rolesDest, commands)));
  if (!values['config-dir'] || process.env.AF_DATA_DIR) process.stdout.write(launcherSection());
  if (state.invalid) process.exit(1);
}
