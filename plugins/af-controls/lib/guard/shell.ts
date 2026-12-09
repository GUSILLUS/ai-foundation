/**
 * A small shell reader for the guard (stage-3-plan §7, "Shell parser"). Not a full shell:
 * it is enough to find the commands a Bash call runs and the words they get.
 *
 * 1. Heredoc bodies are dropped — they are text, not commands.
 * 2. The command is split into segments on `;`, `|`, `&`, `&&`, `||`, newlines, `(`, `)`, `$(`
 *    and backticks outside quotes. Inside single quotes nothing is special; a backslash escapes outside them.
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

/** Words of each segment, quotes removed. */
export function splitSegments(cmd: string): string[][] {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length) segments.push(words);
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
          segments.push(...splitSegments(cmd.slice(i + 2, end)));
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
      endSegment();
      i += 2;
      continue;
    }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')' || c === '`') {
      // `2>&1`, `&>` are redirections, not separators
      if (c === '&' && (cmd[i - 1] === '>' || cmd[i + 1] === '>')) {
        word += c;
        inWord = true;
        i++;
        continue;
      }
      endSegment();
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
    word += c;
    inWord = true;
    i++;
  }
  endSegment();
  return segments;
}

function matchParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return s.length;
}

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'in', '!', '{', '}', 'case', 'esac', 'function']);
/** Programs that run their arguments as the actual command. Options of their own are skipped. */
const WRAPPERS = new Set(['sudo', 'env', 'timeout', 'time', 'nice', 'nohup', 'stdbuf', 'command', 'builtin', 'exec', 'xargs', 'noglob', 'doas']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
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
 * Words of a command that may name files: flags dropped, `key=value` split into its value,
 * `jq`'s filter dropped (its `-f <file>` kept), values of pattern flags dropped, redirection marks removed.
 */
export function pathCandidates(words: string[]): string[] {
  const out: string[] = [];
  const prog = programName(words[0]);
  let jqFilterSeen = false;
  for (let i = 1; i < words.length; i++) {
    let w = words[i]!;
    const flagEq = /^(--?[A-Za-z][\w-]*)=(.*)$/.exec(w);
    if (flagEq) {
      if (PATTERN_FLAGS.has(flagEq[1]!)) continue;
      w = flagEq[2]!;
    } else if (PATTERN_FLAGS.has(w)) {
      i++;
      continue;
    } else if (w.startsWith('-') && !/^\d*[<>]/.test(w)) {
      if (prog === 'jq' && (w === '-f' || w === '--from-file')) {
        jqFilterSeen = true; // the next word is a file: keep it
      }
      continue;
    }
    if (prog === 'jq' && !jqFilterSeen) {
      jqFilterSeen = true; // the first positional word is the filter
      continue;
    }
    w = w.replace(/^\d*[<>]+&?/, '');
    const eq = ASSIGNMENT.exec(w);
    if (eq) w = w.slice(eq[0].length);
    if (w) out.push(w);
  }
  return out;
}

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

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
