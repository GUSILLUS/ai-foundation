/**
 * A small shell reader for the guard (stage-3-plan §7, "Shell parser"). Not a full shell:
 * it is enough to find the commands a Bash call runs and the words they get.
 *
 * 1. Heredoc bodies are dropped — they are text, not commands.
 * 2. The command is split into segments on `;`, `|`, `&`, `&&`, `||`, newlines, `(`, `)`, `$(`
 *    and backticks outside quotes. Inside single quotes nothing is special; a backslash escapes outside them.
 *    A redirection operator starts a new word (`cat<f` is `cat` `<f`).
 * 3. Each segment is a list of words with quotes removed; leading shell keywords, variable assignments
 *    and wrappers (`sudo`, `env`, `timeout`, …) are dropped, so the first word is the program.
 */

/** Drops heredoc bodies: `<<EOF … EOF`, `<<-EOF`, `<<'EOF'`, `<<"EOF"`. The `<<MARK` itself stays out too. */
export function stripHeredocs(cmd: string): string {
  const lines = cmd.split('\n');
  const out: string[] = [];
  const pending: Array<{ marker: string; dash: boolean }> = [];
  for (const line of lines) {
    if (pending.length) {
      const cur = pending[0]!;
      const test = cur.dash ? line.replace(/^\t+/, '') : line;
      if (test === cur.marker) pending.shift();
      continue;
    }
    const re = /<<(-?)\s*(?:'([^']*)'|"([^"]*)"|\\?([A-Za-z_][A-Za-z0-9_]*))/g;
    let m: RegExpExecArray | null;
    let kept = line;
    while ((m = re.exec(line))) {
      if (line[m.index - 1] === '<') continue; // here-string `<<<`
      pending.push({ dash: m[1] === '-', marker: m[2] ?? m[3] ?? m[4] ?? '' });
      kept = kept.replace(m[0], ' ');
    }
    out.push(kept);
  }
  return out.join('\n');
}

/** A word an operator may continue: empty, a descriptor (`2>`), `&>` or the operator itself (`>>`). */
const REDIRECT_PREFIX = /^(\d*|&)[<>]*&?$/;

/** A segment's words, the operator after it, or the start or end of a subshell or command substitution. */
export type ShellToken = { words: string[]; cut?: boolean } | { op: '&&' | '||' | '|' | '&' | ';' | '\n' } | { paren: 'open' | 'close'; sub?: 'quoted' | 'bare' };

/** Words of each segment, quotes removed. */
export function splitSegments(cmd: string): string[][] {
  return scanShell(cmd).flatMap((t) => ('words' in t ? [t.words] : []));
}

/** The segments with what stands between them. `cut`: a `$(…)` or backtick ends the segment, so its last word is incomplete. */
export function scanShell(cmd: string): ShellToken[] {
  const tokens: ShellToken[] = [];
  let backtick = false;
  /** For each `(` still open: whether it is a `$(`. */
  const substitutions: boolean[] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endSegment = (cut = false) => {
    endWord();
    if (words.length) tokens.push(cut ? { words, cut } : { words });
    words = [];
  };
  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i]!;
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      word += j < 0 ? cmd.slice(i + 1) : cmd.slice(i + 1, j);
      inWord = true;
      i = j < 0 ? cmd.length : j + 1;
      continue;
    }
    if (c === '"') {
      i++;
      inWord = true;
      while (i < cmd.length && cmd[i] !== '"') {
        if (cmd[i] === '\\' && i + 1 < cmd.length && '"\\$`'.includes(cmd[i + 1]!)) {
          word += cmd[i + 1];
          i += 2;
          continue;
        }
        if (cmd[i] === '$' && cmd[i + 1] === '(') {
          // command substitution inside double quotes: its words form their own segment
          const end = matchParen(cmd, i + 1);
          tokens.push({ paren: 'open', sub: 'quoted' }, ...scanShell(cmd.slice(i + 2, end)), { paren: 'close', sub: 'quoted' });
          word += '$(…)';
          i = end + 1;
          continue;
        }
        word += cmd[i];
        i++;
      }
      i++;
      continue;
    }
    if (c === '\\' && i + 1 < cmd.length) {
      if (cmd[i + 1] === '\n') {
        i += 2;
        continue;
      }
      word += cmd[i + 1];
      inWord = true;
      i += 2;
      continue;
    }
    if (c === '$' && cmd[i + 1] === '(') {
      endSegment(true);
      tokens.push({ paren: 'open', sub: 'bare' });
      substitutions.push(true);
      i += 2;
      continue;
    }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')' || c === '`') {
      // `2>&1`, `&>` are redirections, not separators
      if (c === '&' && (cmd[i - 1] === '>' || cmd[i + 1] === '>')) {
        if (cmd[i - 1] !== '>' && !REDIRECT_PREFIX.test(word)) endWord();
        word += c;
        inWord = true;
        i++;
        continue;
      }
      if (c === '(' || c === ')') {
        endSegment();
        if (c === '(') {
          tokens.push({ paren: 'open' });
          substitutions.push(false);
        } else tokens.push(substitutions.pop() ? { paren: 'close', sub: 'bare' } : { paren: 'close' });
      } else if (c === '`') {
        endSegment(!backtick);
        tokens.push({ paren: backtick ? 'close' : 'open', sub: 'bare' });
        backtick = !backtick;
      } else {
        endSegment();
        const two = cmd.slice(i, i + 2);
        if ((two === '&&' && cmd[i + 2] !== '>') || two === '||') {
          tokens.push({ op: two });
          i++;
        } else if (two === '|&') {
          tokens.push({ op: '|' });
          i++;
        } else tokens.push({ op: c as ';' | '|' | '&' | '\n' });
      }
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      i++;
      continue;
    }
    if (c === '#' && !inWord) {
      // comment to the end of the line
      const nl = cmd.indexOf('\n', i);
      i = nl < 0 ? cmd.length : nl;
      continue;
    }
    if ((c === '<' || c === '>') && !REDIRECT_PREFIX.test(word)) endWord();
    word += c;
    inWord = true;
    i++;
  }
  endSegment();
  return tokens;
}

function matchParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return s.length;
}

export const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'in', '!', '{', '}', 'case', 'esac', 'function']);
/** Programs that run their arguments as the actual command. Options of their own are skipped. */
const WRAPPERS = new Set(['sudo', 'env', 'timeout', 'time', 'nice', 'nohup', 'stdbuf', 'command', 'builtin', 'exec', 'xargs', 'noglob', 'doas']);
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Wrapper options that take a separate value: `sudo -u <user>`, `timeout -s <signal>`. */
const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
  sudo: new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '--user', '--group', '--chdir', '--prompt']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']),
  nice: new Set(['-n', '--adjustment']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  stdbuf: new Set(['-i', '-o', '-e']),
  xargs: new Set(['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a']),
};

/** The command words of a segment: keywords, assignments and wrappers dropped. */
export function commandWords(segment: string[]): string[] {
  let i = 0;
  while (i < segment.length) {
    const w = segment[i]!;
    if (KEYWORDS.has(w) || ASSIGNMENT.test(w)) {
      i++;
      continue;
    }
    if (WRAPPERS.has(w)) {
      const valueFlags = WRAPPER_VALUE_FLAGS[w];
      i++;
      // wrapper options (with their values) and a timeout duration
      while (i < segment.length && (segment[i]!.startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(segment[i]!) || ASSIGNMENT.test(segment[i]!))) {
        i += valueFlags?.has(segment[i]!) ? 2 : 1;
      }
      continue;
    }
    break;
  }
  return segment.slice(i);
}

/** Program name without a directory: `/usr/bin/git` → `git`. */
export const programName = (w: string | undefined) => (w ?? '').replace(/\\/g, '/').split('/').pop() ?? '';

/** Arguments that are patterns, not paths: their value is skipped when looking for files. */
const PATTERN_FLAGS = new Set(['--exclude', '--exclude-dir', '--ignore', '--ignore-dir', '--include', '--glob', '-g', '-name', '-iname', '-path', '-ipath', '-regex']);

/**
 * What an option's value is in a grep-family program: `pattern` (not a path, and no positional pattern follows),
 * `file` (a file the program reads; `patterns` — also replaces the positional pattern), `include` (a file glob the
 * search reads, checked like a path unless it is a negation `!x`), `skip` (any other value).
 */
type GrepValue = 'pattern' | 'patterns' | 'file' | 'include' | 'skip';
interface GrepSpec {
  short: Record<string, GrepValue>;
  long: Record<string, GrepValue>;
  /** Flags after which every positional word is a path (`rg --files`). */
  noPattern?: Set<string>;
}

const GREP_SPEC: GrepSpec = {
  short: { e: 'pattern', f: 'patterns', m: 'skip', A: 'skip', B: 'skip', C: 'skip', d: 'skip', D: 'skip' },
  long: {
    regexp: 'pattern', file: 'patterns', 'max-count': 'skip', 'after-context': 'skip', 'before-context': 'skip', context: 'skip',
    directories: 'skip', devices: 'skip', label: 'skip', 'binary-files': 'skip', include: 'include', exclude: 'skip', 'exclude-dir': 'skip', 'exclude-from': 'file',
  },
};
const GREP_PROGRAMS: Record<string, GrepSpec> = {
  grep: GREP_SPEC,
  egrep: GREP_SPEC,
  fgrep: GREP_SPEC,
  rg: {
    short: { e: 'pattern', f: 'patterns', g: 'include', t: 'skip', T: 'skip', m: 'skip', A: 'skip', B: 'skip', C: 'skip', j: 'skip', M: 'skip', r: 'skip', E: 'skip', d: 'skip' },
    long: {
      regexp: 'pattern', file: 'patterns', glob: 'include', iglob: 'include', type: 'skip', 'type-not': 'skip', 'type-add': 'skip', 'type-clear': 'skip',
      'max-count': 'skip', 'after-context': 'skip', 'before-context': 'skip', context: 'skip', threads: 'skip', 'max-columns': 'skip', replace: 'skip',
      encoding: 'skip', 'max-depth': 'skip', pre: 'skip', 'pre-glob': 'skip', sort: 'skip', sortr: 'skip', 'max-filesize': 'skip', 'path-separator': 'skip',
      colors: 'skip', color: 'skip', engine: 'skip', 'ignore-file': 'file', 'context-separator': 'skip', 'field-match-separator': 'skip', 'field-context-separator': 'skip',
    },
    noPattern: new Set(['--files', '--type-list']),
  },
  ag: {
    short: { G: 'include', g: 'pattern', p: 'file', A: 'skip', B: 'skip', C: 'skip', m: 'skip', W: 'skip' },
    long: {
      'file-search-regex': 'include', ignore: 'skip', 'ignore-dir': 'skip', 'path-to-ignore': 'file', after: 'skip', before: 'skip', context: 'skip',
      'max-count': 'skip', depth: 'skip', pager: 'skip', workers: 'skip', width: 'skip',
    },
  },
  'git grep': {
    short: { e: 'pattern', f: 'patterns', A: 'skip', B: 'skip', C: 'skip', m: 'skip', O: 'skip' },
    long: {
      file: 'patterns', 'max-depth': 'skip', threads: 'skip', 'open-files-in-pager': 'skip', 'after-context': 'skip', 'before-context': 'skip', context: 'skip', 'max-count': 'skip',
    },
  },
};
const GIT_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** The git subcommand and where its arguments start, global options skipped. */
function gitCommand(words: string[]): { sub: string | undefined; from: number } {
  let i = 1;
  while (i < words.length && words[i]!.startsWith('-')) i += GIT_VALUE_FLAGS.has(words[i]!) ? 2 : 1;
  return { sub: words[i], from: i + 1 };
}

/** The grep-family program of a command and its arguments: `grep`, `egrep`, `fgrep`, `rg`, `ag`, `git [opts] grep`. */
function grepArgs(words: string[]): { prog: string; args: string[] } | undefined {
  const prog = programName(words[0]);
  if (prog !== 'git') return GREP_PROGRAMS[prog] ? { prog, args: words.slice(1) } : undefined;
  const { sub, from } = gitCommand(words);
  return sub === 'grep' ? { prog: 'git grep', args: words.slice(from) } : undefined;
}

const REDIRECT = /^\d*[<>]+&?/;

/**
 * Path candidates of a grep-family command. The search pattern — the first positional word, or the value of
 * `-e` / `--regexp` — is not a path (`grep "\.env" CHANGELOG.md`); with `-e` or `-f` every positional word is a file.
 * Files the program reads (`-f`, `--exclude-from`, `--ignore-file`) and include globs (`--include=.env`, `rg -g .env`)
 * are candidates; exclude globs are not. Redirection targets are always candidates.
 */
function grepPathCandidates(prog: string, args: string[]): string[] {
  const spec = GREP_PROGRAMS[prog]!;
  const out: string[] = [];
  const positional: string[] = [];
  let explicitPattern = false;
  const take = (kind: GrepValue, value: string | undefined) => {
    if (value === undefined) return;
    if (kind === 'pattern' || kind === 'patterns') explicitPattern = true;
    if (kind === 'file' || kind === 'patterns') out.push(value);
    if (kind === 'include' && !value.startsWith('!')) out.push(value);
  };
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    const redirect = REDIRECT.exec(w);
    if (redirect) {
      const target = w.slice(redirect[0].length) || args[++i];
      if (target && !target.startsWith('&')) out.push(target);
      continue;
    }
    if (endOfOptions || !w.startsWith('-') || w === '-') {
      positional.push(w);
      continue;
    }
    if (w === '--') {
      endOfOptions = true;
      continue;
    }
    if (spec.noPattern?.has(w)) {
      explicitPattern = true;
      continue;
    }
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      const name = w.slice(2, eq < 0 ? undefined : eq);
      const kind = spec.long[name];
      if (kind) take(kind, eq < 0 ? args[++i] : w.slice(eq + 1));
      continue;
    }
    // a cluster of short flags: `-rn`, `-rne PATTERN`, `-e.env`, `-A3`
    for (let k = 1; k < w.length; k++) {
      const kind = spec.short[w[k]!];
      if (!kind) continue;
      take(kind, k + 1 < w.length ? w.slice(k + 1) : args[++i]);
      break;
    }
  }
  const files = explicitPattern ? positional : positional.slice(1);
  for (const f of files) {
    const eq = ASSIGNMENT.exec(f);
    const v = eq ? f.slice(eq[0].length) : f;
    if (v) out.push(v);
  }
  return out;
}

/** A git pathspec that takes files out of the command: `:!x`, `:^x`, `:(exclude)x`. */
const GIT_EXCLUDE = /^:(!|\^|\((?:[^)]*,)?exclude[,)])/;
/** git subcommands whose `-S`, `-G` and `--grep` take a search pattern. */
const GIT_HISTORY = new Set(['log', 'diff', 'show', 'rev-list', 'whatchanged']);
const GIT_HISTORY_PATTERNS = new Set(['-S', '-G', '--grep']);
/** Options whose value names files to leave out. */
const EXCLUDE_FLAGS: Record<string, string> = { fd: '-E', tree: '-I' };

/** Arguments of a command without the ones that are patterns or exclusions rather than files. */
function withoutNonFiles(words: string[]): string[] {
  const prog = programName(words[0]);
  if (prog === 'git') {
    const history = GIT_HISTORY.has(gitCommand(words).sub ?? '');
    const out: string[] = [];
    let options = history;
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      if (w === '--') options = false;
      if (options && GIT_HISTORY_PATTERNS.has(w)) i++;
      else if (!(options && w.startsWith('--grep=')) && !GIT_EXCLUDE.test(w)) out.push(w);
    }
    return out;
  }
  if (prog === 'gh') {
    // `-q` is `--jq` only where gh prints JSON
    const jq = words[1] === 'api' || words.some((w) => w === '--json' || w.startsWith('--json='));
    return words.filter((w, i) => !w.startsWith('--jq=') && words[i - 1] !== '--jq' && !(jq && words[i - 1] === '-q'));
  }
  if (prog === 'zip') {
    // the list after `-x` runs to the next option or `@`
    let excluding = false;
    return words.filter((w) => {
      if (w === '-x' || w === '--exclude') excluding = true;
      else if (w === '@' || w.startsWith('-')) excluding = false;
      else return !excluding;
      return true;
    });
  }
  const flag = EXCLUDE_FLAGS[prog];
  if (!flag) return words;
  // after `fd -x` / `-X` the options belong to the command it runs
  const exec = prog === 'fd' ? words.findIndex((w) => /^(-[A-Za-z]*[xX]|--exec)/.test(w)) : -1;
  return words.filter((w, i) => words[i - 1] !== flag || (exec >= 0 && i > exec));
}

/** Programs that use their arguments as text or look only at a file's name and metadata, never its content. */
const NAME_ONLY = new Set(['echo', 'printf', 'test', '[', '[[', 'ls', 'stat']);
/** Ways a name or an output reaches another command: a pipe, `$(…)`, backticks, process substitution, `$_`. */
const FEEDS = /(?<![|>])\|(?!\|)|\$\(|`|[<>]\(|\$\{?_\b/;

/** Whether the arguments of `words`, one command of the Bash call `script`, are only names to it and to the rest of the call. */
export function onlyNames(words: string[], script: string): boolean {
  if (FEEDS.test(script)) return false;
  const prog = programName(words[0]);
  if (prog === 'git') return gitCommand(words).sub === 'check-ignore';
  return NAME_ONLY.has(prog) && !(prog === 'printf' && words.some((w) => w.startsWith('-v')));
}

/** The operator a redirection word starts with. */
export const REDIRECT_OPERATOR = /^(\d*|&)[<>]+[&|]?/;

/** The words of a command without its redirections, and the files those redirections name. */
export function splitRedirects(words: string[]): { plain: string[]; targets: string[] } {
  const plain: string[] = [];
  const targets: string[] = [];
  for (let i = 0; i < words.length; i++) {
    // a later `<` or `>` can only come from quotes (`'<br>'`): that word is text, not a redirection
    const w = words[i]!;
    const op = REDIRECT_OPERATOR.exec(w)?.[0];
    if (!op || /[<>]/.test(w.slice(op.length))) {
      plain.push(words[i]!);
      continue;
    }
    const target = words[i]!.slice(op.length) || words[++i];
    if (target && !(op.endsWith('&') && /^(\d+|-)$/.test(target))) targets.push(target); // `2>&1` names no file
  }
  return { plain, targets };
}

/**
 * Words of a command that may name files: flags dropped, `key=value` split into its value,
 * `jq`'s filter dropped (its `-f <file>` kept), values of pattern flags dropped, redirection marks removed.
 * History search patterns, `gh --jq` expressions and exclusions are not files.
 */
export function pathCandidates(words: string[]): string[] {
  const out: string[] = [];
  const prog = programName(words[0]);
  const grep = grepArgs(words);
  if (grep) {
    const files = grepPathCandidates(grep.prog, grep.args);
    return grep.prog === 'git grep' ? files.filter((f) => !GIT_EXCLUDE.test(f)) : files;
  }
  // redirections are set aside first, so no option or exclusion list can swallow their files
  const { plain, targets } = splitRedirects(words);
  words = withoutNonFiles(plain);
  let jqFilterSeen = false;
  const end = words.indexOf('--');
  for (let i = 1; i < words.length; i++) {
    let w = words[i]!;
    const flagEq = /^(--?[A-Za-z][\w-]*)=(.*)$/.exec(w);
    if (flagEq) {
      if (PATTERN_FLAGS.has(flagEq[1]!)) continue;
      w = flagEq[2]!;
    } else if (PATTERN_FLAGS.has(w)) {
      i++;
      continue;
    } else if (prog === 'jq' && (end < 0 || i < end) && (w === '--arg' || w === '--argjson' || w === '--indent')) {
      i += w === '--indent' ? 1 : 2; // a variable name and its value, or a number
      continue;
    } else if (prog === 'jq' && (end < 0 || i < end) && (w === '--rawfile' || w === '--slurpfile')) {
      const file = words[i + 2];
      if (file) out.push(file);
      i += 2;
      continue;
    } else if (w.startsWith('-')) {
      if (prog === 'jq' && (w === '-f' || w === '--from-file')) {
        jqFilterSeen = true; // the next word is a file: keep it
      }
      continue;
    }
    if (prog === 'jq' && !jqFilterSeen) {
      jqFilterSeen = true; // the first positional word is the filter
      continue;
    }
    const eq = ASSIGNMENT.exec(w);
    if (eq) w = w.slice(eq[0].length);
    if (w) out.push(w);
  }
  out.push(...targets);
  return out;
}

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

/** Programs whose arguments are files: any candidate of theirs is a path, with spaces or not. */
const FILE_READERS = new Set([
  'cat', 'tac', 'nl', 'head', 'tail', 'less', 'more', 'bat', 'batcat', 'source', '.', 'cp', 'mv', 'ln', 'install', 'scp', 'rsync', 'tar', 'zip', 'gzip',
  'base32', 'base64', 'xxd', 'od', 'hexdump', 'strings', 'wc', 'sort', 'uniq', 'cut', 'paste', 'diff', 'cmp', 'sed', 'awk', 'gawk', 'vi', 'vim', 'nano', 'code',
  'grep', 'egrep', 'fgrep', 'rg', 'ag',
]);
const GIT_FILE_COMMANDS = new Set(['add', 'blame', 'cat-file', 'checkout', 'diff', 'grep', 'hash-object', 'mv', 'restore', 'rm', 'show']);
/** Options whose value is prose: a message, a title, a prompt. */
const TEXT_FLAGS = new Set(['-m', '--message', '--body', '--title', '--subject', '--description', '--notes', '--comment', '--task', '--prompt', '--format', '--pretty']);
/** A word that begins like a path: `/x`, `~/x`, `./x`, `$HOME/x`, `C:/x`, curl's `@/x`. */
const ANCHORED = /^@?([\\/]|~[\\/]|\.\.?[\\/]|\$\{?HOME\}?[\\/]|[A-Za-z]:[\\/])/;

/**
 * Whether a candidate with spaces is a path and not text that mentions one. A redirection target or an argument of
 * a file-reading program is a path; any other program's argument only if it begins like one. The value of a text
 * option, a `sed` / `awk` script, inline code (`-e`, `-c`) and a nested shell script never are.
 */
export function isSpacedPath(word: string, words: string[]): boolean {
  if (/[\r\n]/.test(word)) return false;
  // `<<< text` is input, not a file
  const here = words.map((w, i) => (/^\d*<<<$/.test(words[i - 1] ?? '') ? i : /^\d*<<<./.test(w) ? i : -1)).filter((i) => i >= 0);
  if (here.some((i) => words[i]!.replace(/^\d*<<</, '') === word) && !words.some((w, i) => !here.includes(i) && (w === word || w.endsWith(`=${word}`)))) return false;
  if (splitRedirects(words).targets.includes(word)) return true;
  if (nestedScript(words) === word || programName(words[0]) === 'eval') return false; // its commands are checked on their own
  const rtk = programName(words[0]) === 'rtk';
  const cmd = rtk ? words.slice(1) : words;
  const prog = programName(cmd[0]);
  const at = cmd.findIndex((w, i) => i > 0 && (w === word || w.endsWith(`=${word}`)));
  if (at > 0) {
    const flag = cmd[at] === word ? cmd[at - 1]! : cmd[at]!.slice(0, -word.length - 1);
    if (TEXT_FLAGS.has(flag) || (prog === 'git' && /^-[A-Za-z]*m$/.test(flag))) return false;
    if (/^(sed|g?awk)$/.test(prog)) {
      const given = cmd.some((w) => /^-[A-Za-z]*[ef]$/.test(w) || w === '--expression' || w === '--file');
      if (flag === '-e' || flag === '--expression' || (!given && at === cmd.findIndex((w, i) => i > 0 && !w.startsWith('-')))) return false;
    }
    if (/^(node|deno|bun|python3?|ruby|perl|php)$/.test(prog) && /^(-[ecpr]|--eval|--print)$/.test(flag)) return false;
  }
  if (prog === 'git') return GIT_FILE_COMMANDS.has(gitCommand(cmd).sub ?? '') || ANCHORED.test(word);
  return FILE_READERS.has(prog) || (rtk && prog === 'read') || ANCHORED.test(word);
}

/**
 * The script a command runs as a string, if any: `bash -c '<script>'` (also `-lc`, `-ec`), `eval <words>`.
 * Its commands are checked like top-level ones, so `bash -c "cat .env"` is not a way around a rule.
 */
export function nestedScript(words: string[]): string | undefined {
  const prog = programName(words[0]);
  if (prog === 'eval') return words.slice(1).join(' ') || undefined;
  if (!SHELLS.has(prog)) return undefined;
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!;
    if (!w.startsWith('-')) return undefined; // `bash script.sh`: a file, not a string
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(w)) return words[i + 1];
  }
  return undefined;
}

/** Command words of every segment, nested `sh -c` / `eval` scripts included (up to three levels). */
export function allCommands(cmd: string, depth = 0): string[][] {
  const out: string[][] = [];
  for (const seg of splitSegments(stripHeredocs(cmd))) {
    const words = commandWords(seg);
    if (words.length) out.push(words);
    const inner = nestedScript(words);
    if (inner !== undefined && depth < 3) out.push(...allCommands(inner, depth + 1));
  }
  return out;
}

/** Raw segments (keywords and assignments dropped, wrappers kept), nested scripts included. */
export function allRawSegments(cmd: string, depth = 0): string[][] {
  const out: string[][] = [];
  for (const seg of splitSegments(stripHeredocs(cmd))) {
    let i = 0;
    while (i < seg.length && (KEYWORDS.has(seg[i]!) || ASSIGNMENT.test(seg[i]!))) i++;
    if (i < seg.length) out.push(seg.slice(i));
    const inner = nestedScript(commandWords(seg));
    if (inner !== undefined && depth < 3) out.push(...allRawSegments(inner, depth + 1));
  }
  return out;
}

/** Files a segment writes through a redirection: `> f`, `>> f`, `1>f`, `&> f`. */
export function redirectTargets(words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const m = /^(\d*|&)>>?(.*)$/.exec(words[i]!);
    if (!m || m[2]!.startsWith('&')) continue; // `2>&1` duplicates a descriptor
    const target = m[2] || words[i + 1];
    if (target) out.push(target);
  }
  return out;
}

/** The command itself and every script nested in it with `sh -c` / `eval` (up to three levels). */
export function allScripts(cmd: string, depth = 0): string[] {
  const out = [cmd];
  if (depth >= 3) return out;
  for (const seg of splitSegments(stripHeredocs(cmd))) {
    const inner = nestedScript(commandWords(seg));
    if (inner !== undefined) out.push(...allScripts(inner, depth + 1));
  }
  return out;
}
