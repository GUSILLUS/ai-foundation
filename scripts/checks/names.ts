import { existsSync, readFileSync, statSync } from 'node:fs';
import { namesFilePath, parseNamesList, plainMatcher, type Matcher } from '../lib/private-names.ts';
import { run } from '../lib/proc.ts';
import { listRepoFiles, rel } from '../lib/repo.ts';
import { emptyResult, type Check, type CheckResult } from '../lib/types.ts';

const MAX_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Client and project names in the repository, checked against a local list outside the repo
 * (`~/ai-foundation-data/private-names.txt`). Without the list the check is skipped — CI has none.
 * With `--commits <range>` commit messages are checked too. The matched name is never printed.
 */
export const namesCheck: Check = {
  id: 'names',
  title: 'Client and project names: outside the repo only',
  run: ({ root, commits }) => {
    const res = emptyResult();
    const listFile = namesFilePath(process.env);
    if (!existsSync(listFile)) return { ...res, skipped: 'no local names list (~/ai-foundation-data/private-names.txt)' };
    const list = parseNamesList(readFileSync(listFile, 'utf8'));
    for (const e of list.errors) res.errors.push(`names list, ${e}`);
    res.notes.push(`list: ${list.names.length} name(s)`);
    const matcher = plainMatcher(list);
    scanFiles(root, matcher, res);
    if (commits && commits.length > 0) scanCommits(root, commits, matcher, res);
    return res;
  },
};

function scanFiles(root: string, matcher: Matcher, res: CheckResult): void {
  const files = listRepoFiles(root);
  for (const file of files) {
    let size: number;
    try {
      size = statSync(file).size;
    } catch {
      continue;
    }
    if (size > MAX_FILE_BYTES) continue;
    const buf = readFileSync(file);
    if (buf.includes(0)) continue;
    const name = rel(root, file);
    if (matcher.matches(name)) res.errors.push(`${name}: name in file path`);
    buf
      .toString('utf8')
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (matcher.matches(line)) res.errors.push(`${name}:${i + 1}: client or project name`);
      });
  }
  res.notes.push(`${files.length} file(s)`);
}

function scanCommits(root: string, range: string[], matcher: Matcher, res: CheckResult): void {
  const r = run('git', ['log', '--format=%h%x00%B%x1e', ...range], { cwd: root });
  if (r.code !== 0) {
    res.warnings.push(`commit messages not checked: git log ${range.join(' ')} — ${r.stderr.trim()}`);
    return;
  }
  const entries = r.stdout.split('\x1e').map((s) => s.trim()).filter(Boolean);
  for (const entry of entries) {
    const [sha, body = ''] = entry.split('\0');
    body.split(/\r?\n/).forEach((line, i) => {
      if (matcher.matches(line)) res.errors.push(`commit ${sha}, line ${i + 1}: client or project name`);
    });
  }
  res.notes.push(`${entries.length} commit(s)`);
}
