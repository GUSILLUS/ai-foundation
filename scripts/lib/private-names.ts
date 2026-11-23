import { homedir } from 'node:os';
import path from 'node:path';

/**
 * Client and project names must never reach the public repository.
 *
 * The list lives only on the maintainer's machine, outside the repo: nothing about it
 * (names, hashes, keys) is committed. Messages never include the matched name.
 */

export const MIN_NAME_LENGTH = 3;
export const MAX_WORDS = 4;

/** Local list: AF_PRIVATE_NAMES_FILE or ~/ai-foundation-data/private-names.txt. */
export function namesFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.AF_PRIVATE_NAMES_FILE ?? path.join(homedir(), 'ai-foundation-data', 'private-names.txt');
}

/** Words of a line: split on camelCase and any non-letter/digit, lower-cased. */
export function words(text: string): string[] {
  return text
    .normalize('NFKC')
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Normalized name: words without separators (`acme_cms`, `ACME-CMS`, `acmeCms` → one value). */
export function normalizeName(name: string): string {
  return words(name).join('');
}

export interface NamesList {
  names: string[]; // normalized
  maxWords: number;
  errors: string[];
}

/** One name per line, `#` starts a comment. */
export function parseNamesList(text: string): NamesList {
  const names = new Set<string>();
  const errors: string[] = [];
  let maxWords = 1;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) return;
    const n = normalizeName(line);
    if (n.length < MIN_NAME_LENGTH) {
      errors.push(`line ${i + 1}: name shorter than ${MIN_NAME_LENGTH} characters — too many false matches`);
      return;
    }
    const w = words(line).length;
    if (w > MAX_WORDS) {
      errors.push(`line ${i + 1}: more than ${MAX_WORDS} words`);
      return;
    }
    maxWords = Math.max(maxWords, w);
    names.add(n);
  });
  return { names: [...names].sort(), maxWords, errors };
}

/** Whether any window of 1..maxWords adjacent words in a line is a listed name. */
export interface Matcher {
  matches: (line: string) => boolean;
}

export function plainMatcher(list: Pick<NamesList, 'names' | 'maxWords'>): Matcher {
  const set = new Set(list.names);
  return { matches: (line) => windows(words(line), list.maxWords).some((w) => set.has(w)) };
}

function windows(ws: string[], maxWords: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < ws.length; i++) {
    let acc = '';
    for (let n = 0; n < maxWords && i + n < ws.length; n++) {
      acc += ws[i + n];
      out.push(acc);
    }
  }
  return out;
}
