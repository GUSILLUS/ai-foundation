import { existsSync } from 'node:fs';
import path from 'node:path';
import { compareSemver, isSemver, minOfRange } from '../lib/semver.ts';
import {
  INDEPENDENT_PLUGINS,
  isObject,
  KEBAB,
  listPluginDirs,
  MARKETPLACE_FILE,
  PLUGIN_MANIFEST,
  PLUGIN_PREFIX,
  readJson,
} from '../lib/repo.ts';
import { emptyResult, type Check, type CheckResult } from '../lib/types.ts';

/**
 * Our manifest rules that `claude plugin validate` does not check:
 * semver, names and prefix, marketplace entries matching folders, version only in plugin.json,
 * forward slashes in paths, inter-plugin dependencies by name with a minimum version.
 */
export const manifestsCheck: Check = {
  id: 'manifests',
  title: 'Manifests: our rules',
  run: ({ root }) => {
    const res = emptyResult();
    const mp = readJson(path.join(root, MARKETPLACE_FILE));
    if (!mp.ok) {
      res.errors.push(`${MARKETPLACE_FILE}: ${mp.error}`);
      return res;
    }
    if (!isObject(mp.value)) {
      res.errors.push(`${MARKETPLACE_FILE}: expected a JSON object`);
      return res;
    }
    const marketplace = mp.value;
    if (typeof marketplace.name !== 'string' || !KEBAB.test(marketplace.name)) {
      res.errors.push(`${MARKETPLACE_FILE}: name must be kebab-case`);
    }
    const entries = Array.isArray(marketplace.plugins) ? marketplace.plugins : [];
    if (!Array.isArray(marketplace.plugins)) res.errors.push(`${MARKETPLACE_FILE}: plugins must be an array`);

    const entryNames = new Set<string>();
    entries.forEach((entry, i) => {
      const where = `${MARKETPLACE_FILE} → plugins[${i}]`;
      if (!isObject(entry) || typeof entry.name !== 'string') {
        res.errors.push(`${where}: the name field is required`);
        return;
      }
      const name = entry.name;
      entryNames.add(name);
      checkPluginName(name, where, res);
      if (entry.source !== `./plugins/${name}`) {
        res.errors.push(`${where}: source must be "./plugins/${name}", now ${JSON.stringify(entry.source)}`);
      }
      if ('version' in entry) {
        res.errors.push(`${where}: version is set only in plugin.json, not in the marketplace`);
      }
      if ('dependencies' in entry) {
        res.errors.push(`${where}: dependencies are set in plugin.json, not in the marketplace`);
      }
      if (typeof entry.description !== 'string' || entry.description.trim() === '') {
        res.warnings.push(`${where}: description is missing`);
      }
    });

    const dirs = listPluginDirs(root);
    for (const dir of dirs) {
      if (!entryNames.has(dir)) res.errors.push(`plugins/${dir}: no entry in ${MARKETPLACE_FILE}`);
    }
    for (const name of entryNames) {
      if (!dirs.includes(name)) res.errors.push(`${MARKETPLACE_FILE}: plugin ${name} has no plugins/${name} folder`);
    }

    // Versions of all plugins — for the dependency check.
    const manifests = new Map<string, Record<string, unknown>>();
    for (const dir of dirs) {
      const file = `plugins/${dir}/${PLUGIN_MANIFEST}`;
      const r = readJson(path.join(root, file));
      if (!r.ok) {
        res.errors.push(`${file}: ${r.error}`);
        continue;
      }
      if (!isObject(r.value)) {
        res.errors.push(`${file}: expected a JSON object`);
        continue;
      }
      manifests.set(dir, r.value);
    }

    for (const [dir, m] of manifests) {
      const file = `plugins/${dir}/${PLUGIN_MANIFEST}`;
      if (m.name !== dir) res.errors.push(`${file}: name ${JSON.stringify(m.name)} does not match the folder name "${dir}"`);
      checkPluginName(dir, file, res);
      if (!isSemver(m.version)) res.errors.push(`${file}: version ${JSON.stringify(m.version)} — not semver`);
      if (typeof m.description !== 'string' || m.description.trim() === '') res.warnings.push(`${file}: description is missing`);
      if (typeof m.license !== 'string') res.warnings.push(`${file}: license is missing`);
      if (!existsSync(path.join(root, 'plugins', dir, 'README.md'))) res.warnings.push(`plugins/${dir}: README.md is missing`);
      for (const p of findBackslashes(m)) res.errors.push(`${file}: backslash in ${p} — Linux rejects such a path`);
      checkDependencies(dir, m, manifests, file, res);
    }
    return res;
  },
};

function checkPluginName(name: string, where: string, res: CheckResult): void {
  if (!KEBAB.test(name)) res.errors.push(`${where}: name "${name}" must be kebab-case`);
  if (!name.startsWith(PLUGIN_PREFIX)) res.errors.push(`${where}: name "${name}" must start with "${PLUGIN_PREFIX}"`);
}

function checkDependencies(
  dir: string,
  m: Record<string, unknown>,
  all: Map<string, Record<string, unknown>>,
  file: string,
  res: CheckResult,
): void {
  if (m.dependencies === undefined) return;
  if (!Array.isArray(m.dependencies)) {
    res.errors.push(`${file}: dependencies must be an array`);
    return;
  }
  if (INDEPENDENT_PLUGINS.has(dir) && m.dependencies.length > 0) {
    res.errors.push(`${file}: ${dir} depends on nothing — dependencies must be empty`);
  }
  m.dependencies.forEach((dep, i) => {
    const where = `${file} → dependencies[${i}]`;
    if (typeof dep === 'string') {
      res.errors.push(`${where}: give a minimum version — { "name": "${dep}", "version": ">=x.y.z" }`);
      return;
    }
    if (!isObject(dep) || typeof dep.name !== 'string') {
      res.errors.push(`${where}: expected { "name", "version" }`);
      return;
    }
    if (/[\\/.]/.test(dep.name)) {
      res.errors.push(`${where}: a dependency is by plugin name, not by path`);
      return;
    }
    if (dep.name === dir) res.errors.push(`${where}: a plugin cannot depend on itself`);
    if (dep.marketplace !== undefined) return; // an external marketplace — Claude Code checks it
    const target = all.get(dep.name);
    if (!target) {
      res.errors.push(`${where}: plugin ${dep.name} is not in this marketplace`);
      return;
    }
    const min = minOfRange(dep.version);
    if (min === null) {
      res.errors.push(`${where}: version must be ">=x.y.z", "^x.y.z" or "~x.y.z"`);
    } else if (isSemver(target.version) && compareSemver(min, target.version) > 0) {
      res.errors.push(`${where}: minimum version ${min} is newer than the current ${dep.name} ${target.version}`);
    }
  });
}

function findBackslashes(value: unknown, at = ''): string[] {
  if (typeof value === 'string') return value.includes('\\') ? [at || '(value)'] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => findBackslashes(v, `${at}[${i}]`));
  if (isObject(value)) return Object.entries(value).flatMap(([k, v]) => findBackslashes(v, at ? `${at}.${k}` : k));
  return [];
}
