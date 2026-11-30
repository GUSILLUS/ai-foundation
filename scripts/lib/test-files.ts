import path from 'node:path';
import { listPluginDirs, walkFiles } from './repo.ts';

/** All repository tests: scripts/tests and plugins/<plugin>/tests, *.test.ts files. */
export function findTestFiles(root: string): string[] {
  const isTest = (f: string) => f.endsWith('.test.ts');
  return [
    ...walkFiles(path.join(root, 'scripts', 'tests'), isTest),
    ...listPluginDirs(root).flatMap((p) => walkFiles(path.join(root, 'plugins', p, 'tests'), isTest)),
  ];
}
