#!/usr/bin/env node
/**
 * AI Foundation machine setup (af-core, setup skill): Claude Code user settings we rely on.
 *
 *   (no flags)           check — print the table, write nothing
 *   --apply              write the recommended values (backup: settings.json.bak)
 *   --config-dir <dir>   Claude Code folder (default CLAUDE_CONFIG_DIR or ~/.claude)
 *
 * Exit: 0 — done (or nothing to do); 1 — settings.json is invalid; 2 — bad flags.
 */
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { applySettings, checkSettings, formatState } from '../lib/setup.ts';

let values: { apply?: boolean; 'config-dir'?: string };
try {
  ({ values } = parseArgs({ options: { apply: { type: 'boolean' }, 'config-dir': { type: 'string' } } }));
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(2);
}

const configDir = path.resolve(values['config-dir'] ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), '.claude'));
const file = path.join(configDir, 'settings.json');

if (values.apply) {
  try {
    const changed = applySettings(file);
    process.stdout.write(changed.length ? `Applied: ${changed.join(', ')}. Backup: settings.json.bak. Takes effect in the next session.\n` : 'Nothing to apply.\n');
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(1);
  }
} else {
  const state = checkSettings(file);
  process.stdout.write(formatState(state));
  if (state.invalid) process.exit(1);
}
