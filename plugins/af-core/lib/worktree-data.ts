/**
 * Moving what a finished worker left under its worktree's name into the main checkout's folder (docs/stage-3-plan.md
 * §9): Claude transcripts and, from before worktrees shared it, the `unregistered/` data folder. Nothing is ever
 * overwritten and nothing is read: files are renamed, so their modification times stay.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, renameSync } from 'node:fs';
import path from 'node:path';

export interface Move {
  from: string;
  to: string;
  files: number;
  /** Items left in place because the target already exists, relative to `from`. */
  kept: string[];
  error?: string;
}

const stat = (p: string) => lstatSync(p, { throwIfNoEntry: false });

/** Files and their total size under `p` (a file or a folder); symbolic links are not followed. */
export function measure(p: string): { files: number; bytes: number } {
  const s = stat(p);
  if (!s) return { files: 0, bytes: 0 };
  if (!s.isDirectory()) return { files: 1, bytes: s.size };
  return readdirSync(p).reduce(
    (sum, n) => {
      const m = measure(path.join(p, n));
      return { files: sum.files + m.files, bytes: sum.bytes + m.bytes };
    },
    { files: 0, bytes: 0 },
  );
}

/**
 * Moves everything in `from` into `to`, merging folders, and removes the folders it emptied. A data folder's handoff
 * nobody claimed arrives as `.done`: its piece is finished, so no session of the main checkout may continue from it.
 * Undefined when there is nothing to move.
 */
export function moveInto(from: string, to: string): Move | undefined {
  if (path.resolve(from) === path.resolve(to) || !stat(from)?.isDirectory()) return undefined;
  const out: Move = { from, to, files: 0, kept: [] };
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(from, rel))) {
      const r = rel ? `${rel}/${name}` : name;
      const source = path.join(from, r);
      const isDir = stat(source)?.isDirectory() === true;
      const handoffs = 'handoff/handoffs';
      const target = path.join(to, rel, rel === handoffs && name.endsWith('.md') ? `${name}.done` : name);
      // Into a folder that exists, or one holding handoffs to mark: item by item; anything else moves whole.
      if (isDir && (stat(target)?.isDirectory() || (!existsSync(target) && `${handoffs}/`.startsWith(`${r}/`)))) {
        mkdirSync(target, { recursive: true });
        walk(r);
      } else if (stat(target)) out.kept.push(r);
      else {
        const { files } = measure(source);
        renameSync(source, target);
        out.files += files;
      }
    }
    if (!readdirSync(path.join(from, rel)).length) rmdirSync(path.join(from, rel));
  };
  try {
    mkdirSync(to, { recursive: true });
    walk('');
  } catch (e) {
    out.error = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
  }
  return out;
}

export function formatMove(m: Move): string[] {
  return [
    ...(m.files ? [`- moved ${m.files} file(s): ${m.from} -> ${m.to}`] : []),
    ...(m.kept.length ? [`- not moved, the target already exists: ${m.kept.join(', ')} (in ${m.from})`] : []),
    ...(m.error ? [`- not moved (${m.error}): ${m.from} -> ${m.to}`] : []),
  ];
}
