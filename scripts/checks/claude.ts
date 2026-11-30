import { compareSemver, isSemver } from '../lib/semver.ts';
import { isObject, listPluginDirs, readPackageJson } from '../lib/repo.ts';
import { run } from '../lib/proc.ts';
import { emptyResult, type Check, type CheckResult } from '../lib/types.ts';

/** The CLI path can be overridden with AF_CLAUDE_BIN (e.g. in tests). */
export function claudeBin(): string {
  return process.env.AF_CLAUDE_BIN || 'claude';
}

/**
 * Claude Code's built-in validation: `claude plugin validate --strict --json` for the marketplace
 * and each plugin separately (the marketplace run does not open plugins' skills and hooks — ADR 0001, item 3).
 */
export const claudeCheck: Check = {
  id: 'claude',
  title: 'claude plugin validate --strict',
  run: ({ root }) => {
    const res = emptyResult();
    const bin = claudeBin();
    const pinned = pinnedVersion(root);

    const v = run(bin, ['--version'], { cwd: root, timeoutMs: 30_000 });
    const version = /(\d+\.\d+\.\d+)/.exec(v.stdout)?.[1];
    if (v.error || v.code !== 0 || !version) {
      res.errors.push(
        `Claude Code CLI not found or not responding (${bin}). Install: npm i -g @anthropic-ai/claude-code@${pinned ?? '<version from package.json>'}`,
      );
      return res;
    }
    if (pinned) {
      const cmp = compareSemver(version, pinned);
      if (cmp < 0) res.errors.push(`Claude Code ${version} is older than the minimum ${pinned} (package.json → config.claudeCodeVersion)`);
      else if (cmp > 0) res.notes.push(`Claude Code ${version}, CI pins ${pinned}; if the result differs from CI — time to bump the version deliberately`);
      else res.notes.push(`Claude Code ${version}`);
    } else {
      res.errors.push('package.json: config.claudeCodeVersion is missing');
    }

    const targets = ['.', ...listPluginDirs(root).map((d) => `plugins/${d}`)];
    for (const target of targets) validateTarget(bin, root, target, res);
    return res;
  },
};

function pinnedVersion(root: string): string | null {
  const pkg = readPackageJson(root);
  const v = isObject(pkg.config) ? pkg.config.claudeCodeVersion : undefined;
  return isSemver(v) ? v : null;
}

interface Issue {
  path?: string;
  message?: string;
}

function validateTarget(bin: string, root: string, target: string, res: CheckResult): void {
  const r = run(bin, ['plugin', 'validate', target, '--strict', '--json'], { cwd: root });
  const report = parseJson(r.stdout);
  if (r.error || r.code === 2 || !report) {
    const reason = r.error?.message ?? (r.stderr.trim().split('\n')[0] || `exit code ${r.code}`);
    res.errors.push(`${target}: the validator did not run — ${reason}`);
    return;
  }
  if (report.success === true && r.code === 0) return;

  const issues: string[] = [];
  const add = (file: string, list: unknown, kind: string) => {
    if (!Array.isArray(list)) return;
    for (const item of list as Issue[]) issues.push(`${file}: ${kind} ${item.path ? `${item.path}: ` : ''}${item.message ?? ''}`.trim());
  };
  if (isObject(report.manifest)) {
    const file = typeof report.manifest.file === 'string' ? shorten(root, report.manifest.file) : target;
    add(file, report.manifest.errors, '✘');
    add(file, report.manifest.warnings, '⚠');
  }
  if (Array.isArray(report.contents)) {
    for (const c of report.contents) {
      if (!isObject(c)) continue;
      const file = typeof c.file === 'string' ? shorten(root, c.file) : target;
      add(file, c.errors, '✘');
      add(file, c.warnings, '⚠');
    }
  }
  if (issues.length === 0) issues.push(`${target}: Validation failed (code ${r.code})`);
  res.errors.push(...issues);
}

function parseJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end < start) return null;
  try {
    const v: unknown = JSON.parse(text.slice(start, end + 1));
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

function shorten(root: string, file: string): string {
  const norm = (p: string) => p.split('\\').join('/');
  const r = norm(root).replace(/\/$/, '') + '/';
  const f = norm(file);
  return f.startsWith(r) ? f.slice(r.length) : f;
}
