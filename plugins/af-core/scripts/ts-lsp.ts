#!/usr/bin/env node
/**
 * TypeScript language server launcher (af-core `.lsp.json`). Runs the project's TypeScript 7 server
 * (`tsc --lsp --stdio`) when the project uses TypeScript 7+, otherwise `typescript-language-server --stdio`.
 * stdio is passed straight through; the exit code is the server's.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { nativeExe, pickServer } from '../lib/ts-lsp.ts';

const server = pickServer(process.cwd());
let command: string;
let args: string[];
if (server.kind === 'native') {
  const exe = await nativeExe(server.tsDir);
  if (exe) {
    command = exe;
    args = ['--lsp', '--stdio'];
  } else {
    command = process.execPath; // the package's own node launcher finds the binary itself
    args = [path.join(server.tsDir, 'bin', 'tsc'), '--lsp', '--stdio'];
  }
} else {
  command = 'typescript-language-server';
  args = ['--stdio'];
}

const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' && server.kind === 'tsls', windowsHide: true });
child.on('error', (e) => {
  process.stderr.write(`af-core ts-lsp: cannot start ${command} (${server.kind === 'tsls' ? server.reason : `TypeScript ${server.version}`}): ${e.message}\n`);
  process.exit(1);
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
