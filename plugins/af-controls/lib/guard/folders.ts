/**
 * The folders each command of a Bash call may run in, following `cd`. Read from the text only: what cannot be known
 * (`cd "$X"`, `cd -`, `pushd`, a folder that does not exist) keeps the session's folder among the candidates, so
 * the commit gate is never weaker than a check of that folder alone.
 */
import { statSync } from 'node:fs';
import { changeDir } from './review-gate.ts';
import { ASSIGNMENT, commandWords, KEYWORDS, nestedScript, scanShell, splitRedirects, stripHeredocs, type ShellToken } from './shell.ts';

export interface FolderCommand {
  words: string[];
  dirs: string[];
}

/** Stands for "a folder the text does not name"; a relative `cd` from it stays unknown. */
const UNKNOWN = '?';

type Dirs = Set<string>;
/** Where the shell may be after a command: if it succeeded, and if it failed. */
interface Ends {
  ok: Dirs;
  fail: Dirs;
}
/** `ok` / `fail`: of the `&&` / `||` list so far. */
interface State extends Ends {
  /** Where the current list started: a `&` runs it in a subshell. */
  start: Dirs;
  /** The operator before the command, or before the pipeline it is part of. */
  op: '&&' | '||' | ';';
  piped: boolean;
}

/** An open `( … )` or block. `ok` / `fail` collect the ends of the branches that are over. */
interface Frame extends Ends {
  /** `(`, `if`, `case`, `{`, a loop keyword, or `def` for a function body. */
  kind: string;
  outer: State;
  /** Where it started. */
  inside: Dirs;
  negated: boolean;
  /** `if`: where the last condition ended. */
  condition?: Ends;
  hasElse?: boolean;
  /** `case`: a pattern comes next; the branch before falls through into the next one. */
  pattern?: boolean;
  fall?: boolean;
}

const union = (...sets: Dirs[]): Dirs => new Set(sets.flatMap((s) => [...s]));
const fresh = (dirs: Dirs): State => ({ ok: dirs, fail: new Set(), start: dirs, op: ';', piped: false });

const OPENERS = new Set(['if', 'while', 'until', 'for', 'case', 'select', '{']);
const CLOSERS = new Set(['fi', 'done', 'esac', '}']);

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function commitFolders(
  cmd: string,
  cwd: string,
  home: string,
  env: NodeJS.ProcessEnv,
  isDir: (p: string) => boolean = isDirectory,
): FolderCommand[] {
  const out: FolderCommand[] = [];

  /** Where `cd <args>` leads from each folder; UNKNOWN (with where it was) when the text does not say. */
  const cdTo = (args: string[], from: Dirs, cut: boolean): Dirs => {
    let i = 0;
    while (/^-[LPe@]+$/.test(args[i] ?? '')) i++;
    if (args[i] === '--') i++;
    const rest = args.slice(i);
    let to = rest[0] ?? home;
    if (to === '~' || to.startsWith('~/')) to = home + to.slice(1);
    const relative = !/^([A-Za-z]:)?[\\/]/.test(to);
    const unreadable = cut || rest.length > 1 || /^[-+~]|[$`*?[]/.test(to) || (relative && !!env.CDPATH && !/^\.\.?(\/|$)/.test(to));
    const next: Dirs = new Set();
    for (const d of from) {
      const target = unreadable || (relative && d === UNKNOWN) ? undefined : changeDir(d === UNKNOWN ? cwd : d, to);
      if (target !== undefined && isDir(target)) next.add(target);
      else next.add(UNKNOWN).add(d);
    }
    return next;
  };

  const walk = (tokens: ShellToken[], entry: Dirs, depth: number): Dirs => {
    let state = fresh(entry);
    const frames: Frame[] = [];
    /** The `)` just passed: of a subshell, or of a bare `$( … )` whose command goes on. */
    let closed: 'paren' | 'bare' | undefined;

    // never empty: after an `exit` the text still holds commands, and those are checked from where this shell started
    const some = (dirs: Dirs): Dirs => (dirs.size ? dirs : entry);
    const here = (): Dirs => some(state.op === '&&' ? state.ok : state.op === '||' ? state.fail : union(state.ok, state.fail));

    /** The operator after token `t`, redirections of a compound command skipped. */
    const opAfter = (t: number): string | undefined => {
      let n = tokens[t + 1];
      while (n && 'words' in n && !splitRedirects(n.words).plain.length) n = tokens[++t + 1];
      return n && 'op' in n ? n.op : undefined;
    };

    /** A command, simple or compound, is over: join its ends to the list through the operator before it. */
    const finish = (end: Ends, t: number) => {
      const after = opAfter(t);
      if (after === '|' || after === '&') return; // a part of a pipeline or a background job runs in its own shell
      let { ok, fail } = end;
      if (state.piped) ok = fail = here(); // so does the last part; the pipeline itself can fail
      if (state.op === '&&') state = { ...state, ok, fail: union(state.fail, fail) };
      else if (state.op === '||') state = { ...state, ok: union(state.ok, ok), fail };
      else state = { ...state, ok, fail };
    };

    const open = (kind: string, negated = false) => {
      const inside = here();
      frames.push({ kind, outer: state, inside, negated, ok: new Set(), fail: new Set(), ...(kind === 'case' ? { pattern: true } : {}) });
      state = fresh(inside);
    };

    const branchOver = (f: Frame) => {
      f.ok = union(f.ok, state.ok);
      f.fail = union(f.fail, state.fail);
    };

    const close = (t: number) => {
      const f = frames.pop()!;
      let end: Ends;
      if (f.kind === '(') end = { ok: f.inside, fail: f.inside };
      else if (f.kind === 'if') {
        branchOver(f);
        // without `else` no branch may run
        end = f.hasElse ? f : { ok: union(f.ok, f.inside, f.condition?.fail ?? new Set()), fail: f.fail };
      } else if (f.kind === 'case') {
        if (!f.pattern) branchOver(f);
        end = { ok: union(f.ok, f.inside), fail: f.fail };
      } else if (f.kind === '{') end = state;
      else {
        const all = union(f.inside, state.ok, state.fail); // a loop or a function body may not have run
        end = { ok: all, fail: all };
      }
      if (f.negated) end = { ok: union(end.ok, end.fail), fail: union(end.ok, end.fail) };
      state = f.outer;
      finish(end, t);
    };

    for (let t = 0; t < tokens.length; t++) {
      const token = tokens[t]!;
      const top = frames[frames.length - 1];
      if ('paren' in token) {
        if (top?.pattern) {
          if (token.paren === 'close') {
            // a branch starts
            state = fresh(some(top.fall ? union(top.inside, state.ok, state.fail) : top.inside));
            top.pattern = top.fall = false;
          }
          closed = undefined;
          continue;
        }
        if (token.paren === 'open') {
          open('(');
          closed = undefined;
          continue;
        }
        const at = frames.findLastIndex((f) => f.kind === '(');
        if (at < 0) continue;
        while (frames.length > at + 1) close(t);
        close(t);
        closed = token.sub === 'quoted' ? undefined : token.sub === 'bare' ? 'bare' : 'paren';
        continue;
      }
      if ('op' in token) {
        const { op } = token;
        const previous = tokens[t - 1];
        closed = undefined;
        if (previous && 'op' in previous) {
          // `;;`, `;&`, `;;&` end a branch; anything else here is a newline after an operator
          if (top?.kind === 'case' && previous.op === ';' && (op === ';' || op === '&')) {
            if (!top.pattern) branchOver(top);
            top.pattern = true;
            if (op === '&') top.fall = true;
          }
          continue;
        }
        if (op === '|') state.piped = true;
        else if (op === '&') state = fresh(state.start);
        else {
          state.piped = false;
          state.op = op === '\n' ? ';' : op;
          if (state.op === ';') state.start = here();
        }
        continue;
      }

      const seg = token.words;
      // words after a bare `$( … )` are arguments of the command before it
      const argument = closed === 'bare';
      // `f() {` starts a body
      const body = closed === 'paren' && seg[0] === '{' && !!tokens[t - 2] && 'paren' in tokens[t - 2]!;
      const leftover = argument || (closed === 'paren' && !KEYWORDS.has(seg[0]!));
      closed = undefined;
      let k = 0;
      let negated = false;
      let over = false;
      while (!argument && k < seg.length && (KEYWORDS.has(seg[k]!) || ASSIGNMENT.test(seg[k]!))) {
        const w = seg[k++]!;
        const block = frames[frames.length - 1];
        if (OPENERS.has(w)) {
          open(w === '{' && body ? 'def' : w, negated);
          negated = false;
        } else if (CLOSERS.has(w) && block && block.kind !== '(') {
          close(t);
          over = true;
        } else if (w === '!') negated = true;
        else if (block?.kind === 'if' && w === 'then') {
          block.condition = { ok: state.ok, fail: state.fail };
          state = fresh(some(state.ok));
        } else if (block?.kind === 'if' && (w === 'else' || w === 'elif')) {
          branchOver(block);
          block.hasElse = w === 'else';
          state = fresh(union(block.inside, block.condition?.fail ?? new Set()));
        }
      }
      if (seg[0] === 'function' && seg.includes('{') && k <= 1) open('def');

      const words = commandWords(seg);
      const dirs = here();
      if (words.length) out.push({ words, dirs: [...new Set([...dirs].map((d) => (d === UNKNOWN ? cwd : d)))] });

      const inner = nestedScript(words);
      let end: Ends = { ok: dirs, fail: dirs };
      if (inner !== undefined && depth < 3) {
        const after = walk(scanShell(stripHeredocs(inner)), dirs, depth + 1);
        if (words[0] === 'eval') end = { ok: after, fail: after }; // runs in this shell
      }
      // a `case` pattern, the arguments or redirections of what is over, or a lone keyword: not a command
      if (frames[frames.length - 1]?.pattern || leftover) continue;
      const plain = splitRedirects(words).plain;
      if (!plain.length && (over || !seg.some((w) => ASSIGNMENT.test(w)))) continue;
      const prefix = seg.slice(0, seg.length - words.length);
      const ownShell = prefix.every((w) => KEYWORDS.has(w) || ASSIGNMENT.test(w) || w === 'command' || w === 'builtin');
      if (plain[0] === 'cd' && ownShell) {
        const to = cdTo(plain.slice(1), dirs, !!token.cut);
        // it can still fail, but only `||` acts on that
        end = { ok: to, fail: negated || opAfter(t) === '||' || to.has(UNKNOWN) ? dirs : new Set() };
      } else if (plain[0] === 'pushd' || plain[0] === 'popd') {
        const to = union(dirs, new Set([UNKNOWN]));
        end = { ok: to, fail: to };
      } else if (plain[0] === 'exit') {
        // not `return`: outside a function it fails and the shell goes on
        end = { ok: new Set(), fail: new Set() };
      }
      if (negated) end = { ok: union(end.ok, end.fail), fail: union(end.ok, end.fail) };
      finish(end, t);
    }
    while (frames.length) close(tokens.length);
    return some(union(state.ok, state.fail));
  };

  walk(scanShell(stripHeredocs(cmd)), new Set([cwd]), 0);
  return out;
}
