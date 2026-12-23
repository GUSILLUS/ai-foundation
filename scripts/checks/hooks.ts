import { existsSync } from 'node:fs';
import path from 'node:path';
import { isObject, listPluginDirs, PLUGIN_MANIFEST, readJson } from '../lib/repo.ts';
import { emptyResult, type Check, type CheckResult } from '../lib/types.ts';

/** Upper bound of an "explicit short timeout" for command hooks, in seconds. */
export const HOOK_MAX_TIMEOUT = 60;
const ROOT_VAR = '${CLAUDE_PLUGIN_ROOT}/';

/**
 * Plugin hooks: exec form only (`command` + `args`), an explicit short `timeout`,
 * for `node` — an existing `.ts` file inside the plugin via `${CLAUDE_PLUGIN_ROOT}`. A plugin with hooks
 * ships a `package.json` with `"type": "module"`: installed, it has no repository `package.json` above it,
 * and without its own each hook starts slower (stage-3-plan §6).
 */
export const hooksCheck: Check = {
  id: 'hooks',
  title: 'Hooks: exec form, timeout, files',
  run: ({ root }) => {
    const res = emptyResult();
    let count = 0;
    for (const plugin of listPluginDirs(root)) {
      const base = path.join(root, 'plugins', plugin);
      const manifest = readJson(path.join(base, PLUGIN_MANIFEST));
      if (manifest.ok && isObject(manifest.value) && 'hooks' in manifest.value) {
        res.errors.push(`plugins/${plugin}/${PLUGIN_MANIFEST}: hooks are registered only in hooks/hooks.json`);
      }
      const file = `plugins/${plugin}/hooks/hooks.json`;
      if (!existsSync(path.join(root, file))) continue;
      const r = readJson(path.join(root, file));
      if (!r.ok) {
        res.errors.push(`${file}: ${r.error}`);
        continue;
      }
      if (!isObject(r.value) || !isObject(r.value.hooks)) {
        res.errors.push(`${file}: expected { "hooks": { "<Event>": [...] } }`);
        continue;
      }
      const pkg = readJson(path.join(base, 'package.json'));
      if (!pkg.ok || !isObject(pkg.value) || pkg.value.type !== 'module') {
        res.errors.push(`plugins/${plugin}/package.json: "type": "module" is required in a plugin with hooks — without it an installed hook starts slower`);
      }
      for (const [event, groups] of Object.entries(r.value.hooks)) {
        if (!Array.isArray(groups)) {
          res.errors.push(`${file} → ${event}: expected an array`);
          continue;
        }
        groups.forEach((group, gi) => {
          const hooks = isObject(group) && Array.isArray(group.hooks) ? group.hooks : null;
          if (!hooks) {
            res.errors.push(`${file} → ${event}[${gi}]: expected { "hooks": [...] }`);
            return;
          }
          hooks.forEach((hook, hi) => {
            count++;
            checkHook(hook, `${file} → ${event}[${gi}].hooks[${hi}]`, base, res);
          });
        });
      }
    }
    if (count === 0) res.notes.push('no hooks yet');
    return res;
  },
};

function checkHook(hook: unknown, where: string, pluginDir: string, res: CheckResult): void {
  if (!isObject(hook)) {
    res.errors.push(`${where}: expected an object`);
    return;
  }
  if (hook.type !== 'command') return; // other types are not used yet
  if (typeof hook.command !== 'string' || hook.command.trim() === '') {
    res.errors.push(`${where}: command is missing`);
    return;
  }
  if (!Array.isArray(hook.args)) {
    res.errors.push(`${where}: exec form required — "command": "node", "args": ["${ROOT_VAR}…"]`);
    return;
  }
  if (typeof hook.timeout !== 'number' || hook.timeout <= 0 || hook.timeout > HOOK_MAX_TIMEOUT) {
    res.errors.push(`${where}: an explicit timeout in seconds is required, at most ${HOOK_MAX_TIMEOUT}`);
  }
  const strings = [hook.command, ...hook.args].filter((s): s is string => typeof s === 'string');
  if (strings.some((s) => s.includes('\\'))) res.errors.push(`${where}: backslash in command/args — forward slashes only`);
  if (hook.command === 'node') {
    const script = hook.args[0];
    if (typeof script !== 'string' || !script.startsWith(ROOT_VAR) || !script.endsWith('.ts')) {
      res.errors.push(`${where}: the first argument — "${ROOT_VAR}<path>.ts"`);
      return;
    }
    const relPath = script.slice(ROOT_VAR.length);
    const full = path.resolve(pluginDir, relPath);
    if (!full.startsWith(pluginDir + path.sep)) {
      res.errors.push(`${where}: script outside the plugin folder`);
    } else if (!existsSync(full)) {
      res.errors.push(`${where}: file ${relPath} does not exist`);
    }
  }
}
