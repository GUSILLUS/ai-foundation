import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findTypeScript, pickServer } from '../lib/ts-lsp.ts';

const LAUNCHER = path.join(import.meta.dirname, '..', 'scripts', 'ts-lsp.ts');
const REPO = path.join(import.meta.dirname, '..', '..', '..');

function project(version?: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'af-tslsp-'));
  if (version) {
    mkdirSync(path.join(dir, 'node_modules', 'typescript'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules', 'typescript', 'package.json'), JSON.stringify({ name: 'typescript', version }));
  }
  mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
  return dir;
}

describe('pickServer', () => {
  test('TypeScript 7+ → native server, found from a subfolder', () => {
    const dir = project('7.0.2');
    const s = pickServer(path.join(dir, 'src', 'deep'));
    assert.equal(s.kind, 'native');
    assert.equal((s as { tsDir: string }).tsDir, path.join(dir, 'node_modules', 'typescript'));
  });
  test('TypeScript 5 → typescript-language-server', () => assert.deepEqual(pickServer(project('5.9.3')), { kind: 'tsls', reason: 'TypeScript 5.9.3' }));
  test('no TypeScript → typescript-language-server', () => {
    const dir = project();
    if (findTypeScript(dir)) return; // a TypeScript above the temp folder: nothing to assert
    assert.deepEqual(pickServer(dir), { kind: 'tsls', reason: 'no project TypeScript' });
  });
});

describe('launcher on this repository', () => {
  const version = (JSON.parse(readFileSync(path.join(REPO, 'node_modules', 'typescript', 'package.json'), 'utf8')) as { version: string }).version;
  test(`answers initialize (TypeScript ${version})`, { skip: Number(version.split('.')[0]) < 7 && 'repository TypeScript is below 7' }, async () => {
    const child = spawn(process.execPath, [LAUNCHER], { cwd: REPO, stdio: ['pipe', 'pipe', 'pipe'] });
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { processId: process.pid, rootUri: `file://${REPO}`, capabilities: {} },
    });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    let out = '';
    const reply = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply; got: ${out.slice(0, 200)}`)), 15_000);
      let buf = Buffer.alloc(0);
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString('utf8');
        buf = Buffer.concat([buf, d]);
        // Messages before the reply (window/logMessage …) are skipped.
        for (;;) {
          const head = buf.indexOf('\r\n\r\n');
          if (head < 0) return;
          const len = Number(/Content-Length: (\d+)/.exec(buf.subarray(0, head).toString('utf8'))?.[1]);
          if (!(len >= 0) || buf.length < head + 4 + len) return;
          const text = buf.subarray(head + 4, head + 4 + len).toString('utf8');
          buf = buf.subarray(head + 4 + len);
          if ((JSON.parse(text) as { id?: number }).id === 1) {
            clearTimeout(timer);
            resolve(text);
            return;
          }
        }
      });
    });
    child.kill();
    const msg = JSON.parse(reply) as { id: number; result?: { capabilities?: object } };
    assert.equal(msg.id, 1);
    assert.ok(msg.result?.capabilities, reply.slice(0, 300));
  });
});
