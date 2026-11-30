import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { listRepoFiles, rel } from '../lib/repo.ts';
import { emptyResult, type Check } from '../lib/types.ts';

/** The scanner skips a line with this marker — for deliberate examples in docs. */
export const ALLOW_MARKER = 'af-validate:allow-secret';
const MAX_FILE_BYTES = 2 * 1024 * 1024;

const FORBIDDEN_FILES: Array<[RegExp, string]> = [
  [/^\.env(\..+)?$/, 'environment file'],
  [/\.(pem|key|p12|pfx)$/i, 'key or certificate'],
  [/^id_(rsa|ed25519|ecdsa|dsa)$/, 'SSH key'],
];
const ALLOWED_FILES = new Set(['.env.example']);

const PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, 'private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{60,}\b/, 'GitHub token'],
  [/\bglpat-[A-Za-z0-9_-]{20,}\b/, 'GitLab token'],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/, 'Anthropic key'],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/, 'OpenAI key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'Google key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'JWT'],
  [/\b(?:api[_-]?key|secret|token|password|passwd)\b["']?\s*[:=]\s*["'][^"'\s]{16,}["']/i, 'value looks like a secret'],
];

/**
 * Secrets in the repository. Messages include only the file, line and type — never the value.
 */
export const secretsCheck: Check = {
  id: 'secrets',
  title: 'Secrets: no tokens, keys or .env',
  run: ({ root }) => {
    const res = emptyResult();
    const files = listRepoFiles(root);
    for (const file of files) {
      const name = rel(root, file);
      const base = path.basename(file);
      if (!ALLOWED_FILES.has(base)) {
        for (const [re, what] of FORBIDDEN_FILES) {
          if (re.test(base)) res.errors.push(`${name}: ${what} must not be in the repository`);
        }
      }
      let size: number;
      try {
        size = statSync(file).size;
      } catch {
        continue;
      }
      if (size > MAX_FILE_BYTES) continue;
      const buf = readFileSync(file);
      if (buf.includes(0)) continue; // binary file
      const lines = buf.toString('utf8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (line.includes(ALLOW_MARKER)) return;
        for (const [re, what] of PATTERNS) {
          if (re.test(line)) {
            res.errors.push(`${name}:${i + 1}: ${what}`);
            break;
          }
        }
      });
    }
    res.notes.push(`${files.length} file(s) checked`);
    return res;
  },
};
