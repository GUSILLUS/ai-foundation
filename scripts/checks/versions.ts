import { existsSync } from 'node:fs';
import path from 'node:path';
import { run } from '../lib/proc.ts';
import { isObject, listPluginDirs, readJson } from '../lib/repo.ts';
import { compareSemver, isSemver } from '../lib/semver.ts';
import { emptyResult, type Check } from '../lib/types.ts';

const MANIFEST = '.claude-plugin/plugin.json';
/** Does not affect the behavior of an installed plugin. */
const DEV_ONLY = ['tests/', 'evals/', 'README.md'];

/**
 * A changed plugin needs a new version (E3.3 of a friend's roadmap): without it Claude Code does not refresh the cache,
 * and the old code stays on the machine. Changes only in `tests/`, `evals/` and `README.md` need no version:
 * they do not affect the behavior of an installed plugin.
 * Base — `--base <ref>` (CI) or the current branch's upstream (locally).
 */
export const versionsCheck: Check = {
  id: 'versions',
  title: 'Versions: a changed plugin needs a new version',
  run: ({ root, base }) => {
    const res = emptyResult();
    if (!existsSync(path.join(root, '.git'))) return { ...res, skipped: 'not a git repository' };
    const git = (...args: string[]) => run('git', args, { cwd: root });

    let ref = base;
    if (!ref) {
      const up = git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}');
      if (up.code !== 0) return { ...res, skipped: 'no base to compare against (--base or the branch upstream)' };
      ref = up.stdout.trim();
    }
    if (git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`).code !== 0) {
      res.warnings.push(`base ${ref} not found — version check skipped`);
      return res;
    }
    const mb = git('merge-base', ref, 'HEAD');
    const from = mb.code === 0 ? mb.stdout.trim() : ref;

    const changed = new Set<string>();
    for (const out of [git('diff', '--name-only', from), git('ls-files', '--others', '--exclude-standard')]) {
      if (out.code !== 0) {
        res.warnings.push(`git: ${out.stderr.trim()}`);
        return res;
      }
      for (const f of out.stdout.split(/\r?\n/)) if (f.trim()) changed.add(f.trim());
    }

    let checked = 0;
    for (const plugin of listPluginDirs(root)) {
      const prefix = `plugins/${plugin}/`;
      const files = [...changed].filter((f) => f.startsWith(prefix) && !DEV_ONLY.some((d) => f.startsWith(prefix + d)));
      if (files.length === 0) continue;
      checked++;
      const before = git('show', `${from}:${prefix}${MANIFEST}`);
      if (before.code !== 0) continue; // a new plugin
      const oldVersion = parseVersion(before.stdout);
      const now = readJson(path.join(root, prefix, MANIFEST));
      const newVersion = now.ok && isObject(now.value) ? now.value.version : undefined;
      if (!oldVersion || !isSemver(newVersion)) continue; // the version format is checked by manifests
      if (compareSemver(newVersion, oldVersion) <= 0) {
        res.errors.push(`${prefix.slice(0, -1)}: ${files.length} file(s) changed but the version is still ${newVersion} — bump version in ${prefix}${MANIFEST} and add a CHANGELOG.md entry`);
      }
    }
    res.notes.push(`base ${ref}; changed plugins: ${checked}`);
    return res;
  },
};

function parseVersion(json: string): string | undefined {
  try {
    const v = (JSON.parse(json) as { version?: unknown }).version;
    return isSemver(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
