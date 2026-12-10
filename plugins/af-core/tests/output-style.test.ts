import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const file = path.join(import.meta.dirname, '..', 'output-styles', 'i-have-adhd.md');
const text = readFileSync(file, 'utf8');
const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';

test('the response style is forced while af-core is on and keeps the coding instructions', () => {
  assert.match(front, /^name: i-have-adhd$/m);
  assert.match(front, /^force-for-plugin: true$/m);
  assert.match(front, /^keep-coding-instructions: true$/m);
});

test('the response style keeps the original rules and the pre-send check', () => {
  for (let i = 1; i <= 10; i++) assert.match(text, new RegExp(`^### ${i}\\. `, 'm'), `rule ${i}`);
  assert.match(text, /^## Persistence$/m);
  assert.match(text, /^## When to break the rules$/m);
  assert.match(text, /^## Pre-send check$/m);
  assert.match(text, /"stop adhd mode"/);
});
