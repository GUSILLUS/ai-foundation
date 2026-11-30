import { readFileSync } from 'node:fs';
import path from 'node:path';
import { listPluginDirs, rel, walkFiles } from '../lib/repo.ts';
import { emptyResult, type Check, type CheckResult } from '../lib/types.ts';

/**
 * Test fixtures — synthetic only (ADR 0001, "Consequences" item 9; ADR 0002).
 *
 * JSON/JSONL use an allow-list: every string value must be
 *   - a placeholder `<fixture>` or `<fixture:something>` (or a service value like `<synthetic>`);
 *   - a path under an allowed prefix (`/fixtures/`, `C:/fixtures/`, `C:\fixtures\`)
 *     or a relative path without spaces;
 *   - a short token without spaces or slashes: an identifier, version, date, tool or model name.
 * Free text (with spaces) and any other absolute paths are errors. This way neither a fragment of a real
 * transcript nor a new content field appearing in a future format can reach git.
 *
 * For other files — a search for e-mails and real absolute paths.
 * Messages include the file and location, never the value.
 */
export const fixturesCheck: Check = {
  id: 'fixtures',
  title: 'Fixtures: synthetic data only',
  run: ({ root }) => {
    const res = emptyResult();
    const dirs = [
      path.join(root, 'scripts', 'tests', 'fixtures'),
      ...listPluginDirs(root).map((p) => path.join(root, 'plugins', p, 'tests', 'fixtures')),
    ];
    let count = 0;
    for (const dir of dirs) {
      for (const file of walkFiles(dir, () => true)) {
        count++;
        checkFile(file, rel(root, file), res);
      }
    }
    res.notes.push(count ? `${count} file(s)` : 'no fixtures');
    return res;
  },
};

const PLACEHOLDER = /^<fixture(?::[^<>]{0,60})?>$/;
/** Claude Code service values in angle brackets, e.g. `<synthetic>` for API error messages. */
const ANGLE_TOKEN = /^<[a-z][a-z_-]{0,30}>$/;
const FIXTURE_PATH = /^(?:\/fixtures\/|[A-Za-z]:[\\/]fixtures[\\/])[^\s]*$/;
const RELATIVE_PATH = /^(?![\\/~])(?![A-Za-z]:)[\w.@+-]+(?:[\\/][\w.@+-]+)*[\\/]?$/;
const TOKEN = /^[\w.:+@#=,-]{0,100}$/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
/** Absolute paths outside the /fixtures/ prefix in any text. */
const REAL_PATH = /(?:^|[\s"'=(])(?:\/(?:home|Users|root|mnt|sessions|var|opt|tmp)\/|~[\\/]|[A-Za-z]:[\\/](?!fixtures[\\/])|\\\\[\w.-]+\\)/;

export function classifyString(value: string): string | null {
  if (EMAIL.test(value)) return 'e-mail';
  if (PLACEHOLDER.test(value) || ANGLE_TOKEN.test(value) || FIXTURE_PATH.test(value)) return null;
  if (REAL_PATH.test(value) || /^[\\/]/.test(value)) return 'absolute path outside /fixtures/';
  if (TOKEN.test(value) || RELATIVE_PATH.test(value)) return null;
  return 'free text — replace with "<fixture>"';
}

function checkFile(file: string, name: string, res: CheckResult): void {
  const text = readFileSync(file, 'utf8');
  if (/\.jsonl?$/i.test(file)) {
    const lines = file.toLowerCase().endsWith('.jsonl') ? text.split(/\r?\n/) : [text];
    lines.forEach((line, i) => {
      if (line.trim() === '') return;
      const where = file.toLowerCase().endsWith('.jsonl') ? `${name}:${i + 1}` : name;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        // Deliberately broken JSON in a fixture is allowed, but checked as plain text.
        scanText(line, where, res);
        return;
      }
      walk(value, '', where, res);
    });
    return;
  }
  text.split(/\r?\n/).forEach((line, i) => scanText(line, `${name}:${i + 1}`, res));
}

function walk(value: unknown, at: string, where: string, res: CheckResult): void {
  if (typeof value === 'string') {
    const problem = classifyString(value);
    if (problem) res.errors.push(`${where} → ${at || '(value)'}: ${problem}`);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => walk(v, `${at}[${i}]`, where, res));
  } else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      const keyProblem = EMAIL.test(k) ? 'e-mail in a key' : REAL_PATH.test(k) ? 'absolute path in a key' : null;
      if (keyProblem) res.errors.push(`${where} → ${at}: ${keyProblem}`);
      walk(v, at ? `${at}.${k}` : k, where, res);
    }
  }
}

function scanText(line: string, where: string, res: CheckResult): void {
  if (EMAIL.test(line)) res.errors.push(`${where}: e-mail`);
  else if (REAL_PATH.test(line)) res.errors.push(`${where}: absolute path outside /fixtures/`);
}
