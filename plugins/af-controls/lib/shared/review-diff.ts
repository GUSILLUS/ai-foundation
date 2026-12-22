// Generated from shared/review-diff.ts by `npm run sync`. Do not edit — make changes in shared/review-diff.ts.
/**
 * Deterministic part of review (Stage 3 plan, step 2a; ADR 0003 §2, ADR 0006 §2, ADR 0007 G4):
 * parse a unified diff, give every file an ADR 0003 change level, choose the review passes,
 * and find residue the agent left. Pure functions — git is called by the callers.
 */
import type { Finding } from './finding.ts';

export type Level = 0 | 1 | 2 | 3;

export interface DiffLine {
  /** Line number in the new file for an added line, in the old file for a removed one. */
  n: number;
  text: string;
}

export interface FileDiff {
  path: string;
  oldPath?: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  binary: boolean;
  added: DiffLine[];
  removed: DiffLine[];
}

export interface FileLevel {
  path: string;
  status: FileDiff['status'];
  level: Level;
  reasons: string[];
  ui: boolean;
}

export interface PassChoice {
  pass: 'requirements' | 'code' | 'security' | 'ui';
  runs: boolean;
  why: string;
}

export interface DiffPlan {
  level: Level;
  files: FileLevel[];
  passes: PassChoice[];
  residue: Finding[];
}

// ---------- parsing ----------

const unquote = (p: string) => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1).replace(/\\(.)/g, '$1') : p);

/** Parse `git diff` output (any context size, `-M` renames). Unknown lines are skipped. */
export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | undefined;
  let oldN = 0;
  let newN = 0;
  let inHunk = false;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git (?:"?a\/)(.+?)"? (?:"?b\/)(.+?)"?$/.exec(line);
      cur = { path: m?.[2] ?? line.slice(11), status: 'modified', binary: false, added: [], removed: [] };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (!inHunk) {
      if (line.startsWith('new file mode')) cur.status = 'added';
      else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
      else if (line.startsWith('rename from ')) {
        cur.oldPath = unquote(line.slice(12));
        cur.status = 'renamed';
      } else if (line.startsWith('rename to ')) cur.path = unquote(line.slice(10));
      else if (line.startsWith('Binary files ') || line === 'GIT binary patch') cur.binary = true;
      else if (line.startsWith('+++ ')) {
        const p = line.slice(4);
        if (p !== '/dev/null') cur.path = unquote(p).replace(/^b\//, '');
      }
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) {
      oldN = Number(h[1]);
      newN = Number(h[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('+')) cur.added.push({ n: newN++, text: line.slice(1) });
    else if (line.startsWith('-')) cur.removed.push({ n: oldN++, text: line.slice(1) });
    else if (line.startsWith(' ')) {
      oldN++;
      newN++;
    } else if (line.startsWith('\\')) continue;
    else inHunk = false;
  }
  return files;
}

// ---------- file kinds ----------

const lower = (p: string) => p.replace(/\\/g, '/').toLowerCase();
const base = (p: string) => lower(p).split('/').pop() ?? '';
const segs = (p: string) => lower(p).split('/');

const DOC = /\.(md|mdx|markdown|txt|rst|adoc)$/;
const ASSET = /\.(png|jpe?g|gif|webp|ico|bmp|svg|woff2?|ttf|otf|eot|mp4|mp3|wav|pdf)$/;
const DOC_NAMES = new Set(['license', 'licence', 'notice', 'authors', 'contributors', 'codeowners']);

export function isDoc(p: string): boolean {
  const b = base(p);
  return DOC.test(b) || DOC_NAMES.has(b) || segs(p)[0] === 'docs';
}

export function isTest(p: string): boolean {
  const l = lower(p);
  return (
    /(^|\/)(__tests__|tests?|spec|specs|e2e|cypress|playwright)\//.test(l) ||
    /\.(test|spec|e2e|cy)\.[a-z0-9]+$/.test(l) ||
    /(^|\/)test_[^/]+\.py$/.test(l) ||
    /_test\.(py|go|rb|exs?)$/.test(l) ||
    /(^|\/)[^/]+tests?\.(cs|java|kt|php)$/.test(l)
  );
}

const UI_EXT = /\.(tsx|jsx|vue|svelte|astro|css|scss|sass|less|styl|html?|hbs|handlebars|ejs|njk|twig|pug|erb|cshtml|razor)$/;
export function isUi(p: string): boolean {
  const l = lower(p);
  if (isTest(p) || isDoc(p)) return false;
  return UI_EXT.test(l) || /\.blade\.php$/.test(l) || /(^|\/)(components?|views?|pages|layouts|templates|styles)\//.test(l);
}

const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock',
  'poetry.lock', 'pipfile.lock', 'uv.lock', 'cargo.lock', 'go.sum', 'gemfile.lock', 'composer.lock',
  'packages.lock.json', 'pubspec.lock', 'mix.lock', 'podfile.lock',
]);
const MANIFESTS = new Set([
  'pyproject.toml', 'pipfile', 'setup.py', 'setup.cfg', 'cargo.toml', 'go.mod', 'gemfile', 'composer.json',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'pubspec.yaml', 'mix.exs', 'podfile', 'directory.packages.props',
]);

interface Signal {
  reason: string;
  test: (p: string) => boolean;
}

/** Level 3 by path (ADR 0003 §2): auth and access, money, migrations and schemas, public contracts, dependencies, CI and infra, secrets. */
const PATH_SIGNALS: Signal[] = [
  { reason: 'dependencies', test: (p) => LOCKFILES.has(base(p)) || MANIFESTS.has(base(p)) || /^requirements[^/]*\.(txt|in)$/.test(base(p)) || /\.(csproj|fsproj|vbproj)$/.test(base(p)) },
  {
    reason: 'CI and infrastructure',
    test: (p) => {
      const l = lower(p);
      const b = base(p);
      return (
        /^\.github\/(workflows|actions)\//.test(l) || /(^|\/)\.gitlab-ci\.ya?ml$/.test(l) || l.startsWith('.circleci/') ||
        l.startsWith('.buildkite/') || b === 'jenkinsfile' || /^azure-pipelines/.test(b) || b === 'bitbucket-pipelines.yml' ||
        /^dockerfile/.test(b) || /\.dockerfile$/.test(b) || /^(docker-)?compose[^/]*\.ya?ml$/.test(b) || /\.(tf|tfvars|hcl)$/.test(b) ||
        b === 'procfile' || /(^|\/)(helm|charts|k8s|kubernetes|terraform|infra|deploy|deployment|ansible)\//.test(l) ||
        b === 'vercel.json' || b === 'netlify.toml' || b === 'fly.toml' || b === 'app.yaml' || b === 'serverless.yml'
      );
    },
  },
  {
    reason: 'migrations and schemas',
    test: (p) => {
      const l = lower(p);
      return /(^|\/)(migrations?|migrate|alembic|db\/schema)\//.test(l) || /\.sql$/.test(l) || /(^|\/)schema\.(prisma|rb|graphql|gql)$/.test(l) || /\.prisma$/.test(l);
    },
  },
  {
    reason: 'public API and contracts',
    test: (p) => {
      const b = base(p);
      return /^(openapi|swagger)[^/]*\.(ya?ml|json)$/.test(b) || /\.(proto|graphql|gql|avsc|thrift)$/.test(b) || /\.d\.ts$/.test(b);
    },
  },
  {
    reason: 'secrets and environment',
    test: (p) => {
      const b = base(p);
      return /^\.env(\.|$)/.test(b) || /(^|[._-])(secrets?|credentials?)([._-]|$)/.test(b) || /\.(pem|key|p12|pfx)$/.test(b);
    },
  },
  {
    reason: 'auth and access',
    test: (p) =>
      segs(p).some((s) => /^(auth|authn|authz|authentication|authorization|login|logout|signin|signup|permissions?|rbac|acl|oauth2?|sso|saml|jwt|passwords?|crypto|security|guards?|policies)([._-]|$)/.test(s)),
  },
  {
    reason: 'money',
    test: (p) => segs(p).some((s) => /^(payments?|billing|invoices?|checkout|pricing|prices?|stripe|paypal|subscriptions?|wallet|refunds?)([._-]|$)/.test(s)),
  },
];

/** Level 3 by added content. */
const CONTENT_SIGNALS: { reason: string; re: RegExp }[] = [
  { reason: 'data deletion', re: /\b(drop\s+(table|database|schema|column|index)|truncate\s+table|delete\s+from)\b|\.(deleteMany|destroyAll|dropCollection|truncate)\(/i },
  { reason: 'code execution', re: /\b(eval|new Function)\s*\(|child_process|\bexecSync\(|\bspawn(Sync)?\(|\bsubprocess\.|os\.system\(|dangerouslySetInnerHTML|\.innerHTML\s*=/ },
  { reason: 'auth and access', re: /\b(jwt|bcrypt|argon2|scrypt|hmac|createHash|createCipher|verifyToken|setCookie|cookie\s*\(|csrf|cors\s*\(|helmet\s*\()/i },
];

/** `session` in a name is as often bookkeeping as sign-in: such a file is auth only if a changed line says so. */
const SESSION_NAME = /^sessions?([._-]|$)/;
const AUTH_WORD = /^(cookies?|tokens?|expir[a-z]*|ttl|maxage|users?|login|logout|signin|signup|signout|permissions?|rbac|acl|credentials?|passwords?|secrets?|sign|signed|signing|signature|verify|verified|verification|csrf|httponly|samesite|o?auth|authn|authz|authenticat[a-z]*|unauthenticated|authori[sz][a-z]*|unauthori[sz]ed|regenerat[a-z]*|destroy(s|ed)?)$/;

/** Whole words, so `design` or `author` is no marker; camelCase and snake_case are split, neighbours joined for `maxAge`, `logIn`. */
function hasAuthWord(line: string): boolean {
  const words = line.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
  return words.some((w, i) => AUTH_WORD.test(w) || AUTH_WORD.test(w + (words[i + 1] ?? '')));
}

const COMMENT = /^\s*(\/\/|#(?!!)|\/\*|\*|\*\/|<!--|-->|--\s|;;|%|rem\s)/i;
const LOGGING = /^\s*(console\.(log|debug|info|warn|error|trace)|logger\.\w+|log\.(debug|info|warn|warning|error)|logging\.\w+|print\(|println!?\(|fmt\.Print|System\.out\.print)/;
const TEST_REMOVAL = /\b(it|test|describe|expect|assert\w*|should)\b\s*[.(]|@Test\b|def test_|func Test/;
const TEST_SKIP = /\b(it|test|describe)\.(skip|only|todo)\(|\b(xit|xdescribe|xtest|fit|fdescribe)\(|@pytest\.mark\.skip|@unittest\.skip|\bt\.Skip\(|@Disabled\b|@Ignore\b/;

/** The ADR 0003 level of one file, with reasons. */
export function levelOf(f: FileDiff): FileLevel {
  const reasons: string[] = [];
  const ui = isUi(f.path);
  const out = (level: Level): FileLevel => ({ path: f.path, status: f.status, level, reasons, ui });

  const test = isTest(f.path);
  if (!test) for (const s of PATH_SIGNALS) if (s.test(f.path) || (f.oldPath && s.test(f.oldPath))) reasons.push(s.reason);
  const session = !test && [f.path, f.oldPath ?? ''].some((p) => segs(p).some((s) => SESSION_NAME.test(s)));
  if (session && [...f.added, ...f.removed].some((l) => hasAuthWord(l.text))) reasons.push('auth and access');
  if (base(f.path) === 'package.json' && [...f.added, ...f.removed].some((l) => /"(dev|peer|optional)?dependencies"|^\s*"(@[\w.-]+\/)?[\w.-]+"\s*:\s*"(\^|~|>|<|=|\*|\d|workspace:|npm:|git|file:|https?:)/i.test(l.text) || /"(scripts|engines|overrides|resolutions)"/.test(l.text))) {
    reasons.push('dependencies');
  }
  if (test) {
    const removedChecks = f.removed.filter((l) => TEST_REMOVAL.test(l.text)).length;
    const addedChecks = f.added.filter((l) => TEST_REMOVAL.test(l.text)).length;
    if (f.status === 'deleted' || removedChecks > addedChecks) reasons.push('tests removed or weakened');
    if (f.added.some((l) => TEST_SKIP.test(l.text))) reasons.push('tests skipped or focused');
  }
  if (!isDoc(f.path) && !isTest(f.path)) {
    for (const s of CONTENT_SIGNALS) if (f.added.some((l) => s.re.test(l.text))) reasons.push(s.reason);
  }
  const uniq = [...new Set(reasons)];
  reasons.length = 0;
  reasons.push(...uniq);
  if (reasons.length) return out(3);

  if (isDoc(f.path) || ASSET.test(lower(f.path))) {
    reasons.push('docs or assets');
    return out(0);
  }
  if (f.status === 'renamed' && f.added.length === 0 && f.removed.length === 0) {
    reasons.push('rename only');
    return out(0);
  }
  const changed = [...f.added, ...f.removed].filter((l) => l.text.trim() !== '');
  if (!f.binary && changed.length === 0) {
    reasons.push('whitespace only');
    return out(0);
  }
  if (!f.binary && changed.every((l) => COMMENT.test(l.text))) {
    reasons.push('comments only');
    return out(0);
  }
  if (isTest(f.path)) {
    reasons.push('tests added or changed');
    return out(1);
  }
  if (!f.binary && changed.every((l) => COMMENT.test(l.text) || LOGGING.test(l.text))) {
    reasons.push('logging only');
    return out(1);
  }
  reasons.push(f.status === 'deleted' ? 'file deleted' : 'behavior change');
  return out(2);
}

// ---------- residue (G4) ----------

const TICKET = /([A-Z][A-Z0-9]+-\d+|#\d+|https?:\/\/|\(@?[\w.-]+\))/;
const LINE_COMMENT = /^\s*(\/\/(?!\/)|#(?![!#]))\s?/;
const CODE_LIKE = /[;{}]\s*$|^\s*(const|let|var|return|if|for|while|function|def|class|import|from|await|async)\b|\w\s*=\s*\S|\w\(.*\)/;

function isScript(p: string): boolean {
  const l = lower(p);
  return /(^|\/)(scripts?|bin|tools|cli)\//.test(l) || /(^|\/)cli\.[a-z]+$/.test(l);
}

/** Console output on an added line outside tests and scripts; `code` has its string literals blanked. */
const isPrint = (code: string, py: boolean) => /\bconsole\.(log|debug|trace)\(/.test(code) || (py && /^\s*print\(/.test(code));

const PY = /\.py$/i;
const PY_CLI = /^if\s+__name__\s*==\s*['"]__main__['"]|^\s*(from\s+(argparse|click|typer)\b|import\s+([\w.]+(\s+as\s+\w+)?\s*,\s*)*(argparse|click|typer)\b)/m;
const NODE_MAIN = /^(?!\s*(\/\/|\*|\/\*)).*\brequire\.main\s*===?\s*module\b/m;

/** A file whose job is console output, judged by its whole content: a shebang, a main guard, or a Python argument-parser import. */
export function isConsoleProgram(p: string, content: string): boolean {
  if (/^\uFEFF?#!/.test(content)) return true;
  return PY.test(p) ? PY_CLI.test(content) : NODE_MAIN.test(content);
}

/** Longer lines are minified or generated: read as they are. */
const MAX_CODE_LINE = 5000;

/**
 * The line with the text inside its string literals removed (quotes stay), so a rule sees only code. One line at a time:
 * a quote that does not close on the line is left as it is, so real code is never hidden by a guess.
 * Code in `${…}` stays; comments and JS regex literals are copied, so a quote inside them opens nothing.
 */
function blankStrings(line: string, py: boolean): string {
  if (line.length > MAX_CODE_LINE) return line;
  /** Index after the closing `q` of a literal whose content starts at `i`, or -1; `keep` collects `${…}` code. */
  const closing = (i: number, q: string, keep: string[]): number => {
    while (i < line.length) {
      if (line[i] === '\\') i += 2;
      else if (line[i] === q) return i + 1;
      else if (q === '`' && line.startsWith('${', i)) {
        const [code, end] = scan(i + 2, true);
        if (end < 0) return -1;
        keep.push(`\${${code}}`);
        i = end;
      } else i++;
    }
    return -1;
  };
  /** Copy code from `i`; with `nested`, up to the `}` that ends a `${`. Returns the code and the index after it (-1: not closed). */
  const scan = (i: number, nested: boolean): [string, number] => {
    let out = '';
    let depth = 0;
    while (i < line.length) {
      const c = line[i] ?? '';
      if (nested && c === '}' && depth-- === 0) return [out, i + 1];
      if (nested && c === '{') depth++;
      if (py ? c === '#' : line.startsWith('//', i)) {
        out += line.slice(i);
        break;
      }
      let end = -1;
      let text = '';
      if (!py && line.startsWith('/*', i)) {
        const close = line.indexOf('*/', i + 2);
        end = close < 0 ? line.length : close + 2;
        text = line.slice(i, end);
      } else if (!py && c === '/' && /(^|[(,=:[!&|?{};]|\breturn)\s*$/.test(line.slice(0, i))) {
        const m = /^\/(\\.|\[(\\.|[^\]\\])*\]|[^/\\[])+\//.exec(line.slice(i));
        if (m) {
          end = i + m[0].length;
          text = m[0];
        }
      } else if (c === '"' || (c === '`' && !py) || (c === "'" && (py || !/\w/.test(line[i - 1] ?? '')))) {
        // an apostrophe after a letter is JSX or plain text (`don't`), not a string
        const keep: string[] = [];
        end = closing(i + 1, c, keep);
        if (end < 0 && nested) return [out, -1]; // the outer literal is not closed either; no second try per level
        text = c + keep.join('') + c;
      }
      out += end < 0 ? c : text;
      i = end < 0 ? i + 1 : end;
    }
    return [out, nested ? -1 : i];
  };
  return scan(0, false)[0];
}

const residue = (rule: string, where: string, actual: string, expected: string, fix: string): Finding => ({
  pass: 'residue',
  rule,
  class: 'Residue',
  severity: 'Nit',
  where,
  expected,
  actual,
  fix,
});

/** Files with added console output that would be reported: the caller reads their content and names the console programs. */
export function printingFiles(files: FileDiff[]): string[] {
  return files
    .filter((f) => !f.binary && f.status !== 'deleted' && !isDoc(f.path) && !isTest(f.path) && !isScript(f.path))
    .filter((f) => f.added.some((l) => isPrint(blankStrings(l.text, PY.test(f.path)), PY.test(f.path))))
    .map((f) => f.path);
}

/**
 * Residue in added lines (ADR 0007 G4). Reports, never blocks. The caller finds the facts a diff does not hold:
 * `unreferenced` — new files nothing refers to; `consolePrograms` — files whose job is console output.
 */
export function findResidue(files: FileDiff[], unreferenced: string[] = [], consolePrograms: string[] = []): Finding[] {
  const out: Finding[] = [];
  const printing = new Set(printingFiles(files).filter((p) => !consolePrograms.includes(p)));
  for (const f of files) {
    if (f.binary || f.status === 'deleted') continue;
    const doc = isDoc(f.path);
    const test = isTest(f.path);
    const py = PY.test(f.path);
    let print: Finding | undefined;
    let prints = 0;
    let run: DiffLine[] = [];
    const flushRun = () => {
      if (run.length >= 3 && run.filter((l) => CODE_LIKE.test(l.text.replace(LINE_COMMENT, ''))).length >= 2) {
        out.push(residue('commented-out-code', `${f.path}:${run[0]?.n ?? 0}`, `${run.length} commented-out code lines added`, 'no dead code in comments', 'delete the block; git history keeps it'));
      }
      run = [];
    };
    let prev = -1;
    for (const l of f.added) {
      const where = `${f.path}:${l.n}`;
      const t = l.text;
      if (/^(<{7}|={7}|>{7})( |$)/.test(t)) out.push(residue('conflict-marker', where, 'merge conflict marker', 'resolved file', 'resolve the conflict and remove the marker'));
      if (doc) continue;
      const code = blankStrings(t, py);
      if (printing.has(f.path) && isPrint(code, py)) {
        // one finding per file: the first line and the count
        prints++;
        if (!print) {
          print = residue('debug-print', where, py ? 'print() added' : 'console output added', 'no debug output', py ? 'remove it or use logging' : 'remove it or use the project logger');
          out.push(print);
        } else print.actual = `${py ? 'print()' : 'console output'} added on ${prints} lines, the first one here`;
      }
      if (/^\s*debugger;?\s*$|\bpdb\.set_trace\(|^\s*breakpoint\(\)|binding\.pry\b|\bvar_dump\(|\bdd\(/.test(code)) out.push(residue('debugger', where, 'debugger statement added', 'no debugger statements', 'remove it'));
      if (test && /\b(it|test|describe)\.only\(|\b(fit|fdescribe)\(/.test(code)) out.push(residue('focused-test', where, 'focused test (.only)', 'the whole suite runs', 'remove .only'));
      if (/\b(TODO|FIXME|XXX|HACK)\b/.test(t) && COMMENT.test(t) && !TICKET.test(t)) out.push(residue('todo-without-ticket', where, 'TODO without a ticket', 'a ticket or no TODO', 'add the ticket id or do it now'));
      if (LINE_COMMENT.test(t) && l.n === prev + 1) run.push(l);
      else {
        flushRun();
        if (LINE_COMMENT.test(t)) run.push(l);
      }
      prev = l.n;
    }
    flushRun();
  }
  for (const p of unreferenced) out.push(residue('unreferenced-file', p, 'new file is not referenced anywhere', 'imported, linked or registered', 'wire it in or delete it'));
  return out;
}

/**
 * What makes a residue finding the same one in a later round: the rule and the place. `debug-print` is one finding
 * per file, so its line does not count.
 */
export function residueKey(rule: string, where: string): string {
  return `${rule}@${rule === 'debug-print' ? where.replace(/:\d+$/, '') : where}`;
}

/** Where `path:line` (or `path`) of the old side is after the diff `files`; a removed line keeps its old place. */
export function movedWhere(where: string, files: FileDiff[]): string {
  const m = /^(.+?):(\d+)$/.exec(where);
  const p = m?.[1] ?? where;
  const f = files.find((d) => (d.oldPath ?? d.path) === p);
  if (!f) return where;
  if (!m) return f.path;
  const old = Number(m[2]);
  if (f.removed.some((l) => l.n === old)) return `${f.path}:${old}`;
  // the lines that stayed keep their order: count them, then step over the added ones
  let n = old - f.removed.filter((l) => l.n < old).length;
  for (const l of f.added) if (l.n <= n) n++;
  return `${f.path}:${n}`;
}

/** Folders whose files a framework loads by itself: Django and most migration tools, Rails, Alembic. */
const LOADED_BY_FOLDER = /(^|\/)(migrations|migrate|alembic\/versions)\//;

/** New source files the residue check should look up (callers search the repo for each stem). */
export function newSourceFiles(files: FileDiff[]): string[] {
  return files
    .filter((f) => f.status === 'added' && !f.binary && !isDoc(f.path) && !isTest(f.path) && !ASSET.test(lower(f.path)))
    .map((f) => f.path)
    .filter((p) => /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rb|go|rs|php|cs|java|kt|swift|scss|css|less)$/i.test(p))
    .filter((p) => !/^(index|main|app|server|mod|__init__|setup|manage|program|startup)\.[a-z]+$/i.test(base(p)))
    .filter((p) => !/\.(config|conf)\.[a-z]+$/i.test(base(p)))
    .filter((p) => !LOADED_BY_FOLDER.test(lower(p)));
}

// ---------- passes ----------

export interface PlanOptions {
  /** A brief, plan, spec, ticket or handoff the change implements. */
  intent?: string;
}

/** Passes per ADR 0006 §2. The model may add a pass, never skip one. */
export function choosePasses(files: FileLevel[], opts: PlanOptions = {}): PassChoice[] {
  const level = files.reduce<Level>((m, f) => (f.level > m ? f.level : m), 0);
  const l3 = [...new Set(files.filter((f) => f.level === 3).flatMap((f) => f.reasons))];
  const uiFiles = files.filter((f) => f.ui && f.status !== 'deleted');
  return [
    opts.intent
      ? { pass: 'requirements', runs: true, why: `intent: ${opts.intent}` }
      : { pass: 'requirements', runs: false, why: 'no brief, plan, spec or ticket named' },
    level >= 2
      ? { pass: 'code', runs: true, why: `level ${level}` }
      : { pass: 'code', runs: false, why: `level ${level}: linter, types and tests only` },
    level === 3
      ? { pass: 'security', runs: true, why: `level 3: ${l3.join(', ')}` }
      : { pass: 'security', runs: false, why: 'no level 3 signals' },
    uiFiles.length
      ? { pass: 'ui', runs: false, why: `${uiFiles.length} UI file(s) changed — UI pass not available yet (ui-fidelity track); check the screens by hand` }
      : { pass: 'ui', runs: false, why: 'no UI files' },
  ];
}

export function planDiff(diffText: string, opts: PlanOptions & { unreferenced?: string[]; consolePrograms?: string[] } = {}): DiffPlan {
  const parsed = parseDiff(diffText);
  const files = parsed.map(levelOf);
  const level = files.reduce<Level>((m, f) => (f.level > m ? f.level : m), 0);
  return { level, files, passes: choosePasses(files, opts), residue: findResidue(parsed, opts.unreferenced, opts.consolePrograms) };
}
