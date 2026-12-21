# Stage 3 plan — implementation on herdr

- **Status:** Plan (2026-12-09). The "plan first" step CLAUDE.md asks for before Stage 3 code. Each step starts with an explicit go.
- **Decisions behind it:** ADR 0006 (Stage 3 direction), ADR 0007 (harness gaps), ADR 0008 (takeaways from a multi-session harness, herdr, WSL2). This file holds **how**; the ADRs hold **what and why**. Where they disagree, the ADR wins and this file is fixed.
- **Where we are:** daily work runs in WSL2 since 2026-12-09 (ADR 0008, T16; results in `docs/setup-wsl-herdr.md`). herdr is the worker runtime from now on (T15); its setup is the first item below.

The contracts below come from a friend's harness (generic-harness; ADR 0008, License). The author approved using everything in it, code included: its helpers (Haskell) are ported to our TypeScript hooks and scripts where they fit. Reference copy: `~/ai-foundation-data/unregistered/generic-harness/`.

## 1. Order and deliverables

| Step | Item | Where | Release | Done when |
| --- | --- | --- | --- | --- |
| 0.1 | herdr setup and checks (T15) — setup, checks 1, 2, 4, 4a, 6 **done 2026-12-11**; 3, 5, 7 run with step 3 | `docs/setup-wsl-herdr.md`, step 7 | — | checks 1–7 recorded in its results table |
| 0.2 | Hook runtime extensions (§3) — **done 2026-12-09** | `shared/hook-runtime.ts`, `shared/harness-config.ts` → `af-controls`, `af-core`, `af-handoff` | `af-controls` 0.2.1, `af-core` 0.6.2, `af-handoff` 0.3.1 | tests for `block`, event log, `once`, herdr detection, config |
| 0.3 | Friction log and daily digest (T1, §4) — **done 2026-12-09** | `af-metrics` (first hooks of the plugin) | `af-metrics` 0.6.0 | events appear for a deny, a degrade, a failed tool, a permission denial; one digest per day |
| 0.4 | Git tree drift sensor (T2 / G11, §5) — **done 2026-12-09** | `af-controls` | `af-controls` 0.3.0 | a change made outside the session is reported once on the next prompt |
| 0.5 | Hook latency check (T5, §6) — **done 2026-12-09** | `scripts/checks/` + `validate` | repo | `npm run validate` prints medians per hook and warns above budget |
| 0.6 | Guard and case corpus (G7, T3, T4, §7) — **done 2026-12-09** | `af-controls`; built-in deny rules via `af-core` `setup` | `af-controls` 0.3.0 (released together with 0.4), `af-core` 0.7.0 | every rule has a deny case and an allow twin in `cases.jsonl`; `env-guard` cases pass unchanged |
| 0.7 | LSP measurement (G2) — **paused 2026-12-09**, not on the critical path; 2026-12-10: `typescript-lsp` could not start on TypeScript 7, replaced by the `af-core` launcher (TS 7 native server, else `typescript-language-server`) | — | — | two weeks of sessions with `typescript-lsp` (installed 2026-12-09); type errors that still reach review are counted |
| 1 | Response style (ADR 0006 §3, amended 2026-12-10) — **measured 2026-12-17** (§13) | `af-core` output style `i-have-adhd` (original text, forced while the plugin is on) | `af-core` minor | shipped 2026-12-10 on the branch; measured from transcripts after a few days of use |
| 2 | Review in one session (ADR 0006 §2, §10) — **2a–2g done 2026-12-10 on the branch**, 2h done 2026-12-11 (§11a) | `af-core` skill + `af-controls` `review-gate` + `af-metrics` finding log | minors | passes chosen from the diff; findings logged with class and acceptance |
| 3 | Lead and workers on herdr (§8, §9) — 3a (worker start) **done 2026-12-11**; 3b cleanup **done 2026-12-13**, 3c lead start and rules **done 2026-12-13**, 3d ledger, briefs and lead skill **done 2026-12-14**, 3e one real task | `af-core` (lead skill, worker script, `worker` template), `af-controls` (orchestration rules), `af-handoff` 0.4 (§11) | minors | one real task done end to end: brief → worker → review → commit → cleanup, with the ledger and a handoff in between |
| Track | `ui-fidelity` (ADR 0007, G1) | separate | — | Figma side-panel experiment first |

Every step: code + tests + `CHANGELOG.md` entry; a plugin whose files change gets a new version (the `versions` check enforces it).

## 2. One config file

Thresholds, paths and lists are config, not code: `~/ai-foundation-data/config/harness.json`, read by every hook through one helper; missing file or key → the shipped default. Nothing in it is secret.

| Key | Default | Used by |
| --- | --- | --- |
| `worktreeDir` | `~/.herdr/worktrees` | guard (§7), lead (§8), cleanup (§9), drift (§5) |
| `handoff.warnTokens` / `strongTokens` / `toolOutputTokens` | 150000 / 230000 / 350000 | §11 |
| `handoff.restart` | `false` | §11 |
| `guard.secretCommands` | the managers I use (open item 6 of ADR 0008) | §7 |
| `guard.agentInHerdr` | `false` — on once lead and workers exist (step 3) | §7 |
| `latency.hotMs` / `otherMs` | 50 / 200 | §6 |
| `events.maxBytes` | 1048576 | §4 |
| `worker.command` | `claude` — `claude --plugin-dir <repo>/plugins` before a release | `setup` writes it into the herdr `worker` template (§8) |
| `worker.include` | `[".env", ".env.*"]` (gitignore syntax, any depth); a list from the file replaces it, `[]` copies nothing | `worker.ts start` copies matching git-ignored files into the worker's worktree when the main checkout has no `.worktreeinclude` (§8) |
| `notify.enabled` / `events.handoff` / `events.attention` / `events.stop` / `sound` | `false` / `true` / `true` / `false` / `true` | shared `notify.ts`: `af-handoff` (warn, strong, saved, missed), `af-core` `notify` hook (`Notification`, `Stop`); ADR 0008 T11 item 7 |
| `roles.scout.model` | `haiku` (ADR 0008 T12: smallest tier) | `setup` writes `<worker.command> --model <model> --disallowedTools Edit Write NotebookEdit Agent` into the herdr `scout` template (§8) |

## 3. Hook runtime extensions (`shared/hook-runtime.ts`)

Today the runtime knows `pass`, `deny`, `degrade`, `context`. Stage 3 needs:

1. **`block`** — `{ kind: 'block'; reason: string }` for `Stop` (and `SubagentStop`): prints `{"decision":"block","reason":…}`; on any other event it degrades. The handoff gate (§11) depends on it.
2. **Event log** — every `deny` and `degrade` appends one event (§4) through `logEvent()`; failure to log never changes the outcome.
3. **`once(session, key)`** — a marker file in `CLAUDE_PLUGIN_DATA/state/<session>/<key>`; returns `true` the first time. Used for "warn once" notes. Markers older than 30 days are removed at session start.
4. **`herdrTerminal()`** — the terminal id from `HC_TERMINAL_ID`, or `undefined`. All herdr-specific behaviour hangs on this; without herdr every hook behaves as before (principle 6).
5. **`hc(args)`** — runs `hc` with `HC_TERMINAL_ID` and `HC_SCOPE` removed from the environment, so helper calls are not registered as children of the session; returns parsed JSON or `undefined` on any error.

## 4. Friction log and digest (T1)

**Owner:** `af-metrics` (one owner per shared store — vision, comparison table). Writers: the runtime (`deny`, `degrade`) and two new `af-metrics` hooks.

**File:** `~/ai-foundation-data/metrics/events.jsonl`; at `events.maxBytes` it is renamed to `events.1.jsonl` (one old file kept).

**Event** (one JSON line, no tool input, no output text, no paths):

```json
{"ts":"2026-12-10T09:15:02Z","session":"3f9a1c2e","project":"<client>/<project>","plugin":"af-controls","hook":"guard","kind":"deny","rule":"secrets-bash","tool":"Bash"}
```

`kind` — `deny`, `degraded`, `friction`; `rule` — the guard rule, the degrade reason class, or the friction class. `project` is the registry label (`unregistered` otherwise).

**Hooks:**

| Event | What it logs |
| --- | --- |
| `PostToolUseFailure` | `friction` with class `interrupt` (the input says so), `user` (the error text says the user rejected or denied), `hook-deny` (blocked by a hook — skipped if it was ours, already logged), `error` otherwise |
| `PermissionDenied` | `friction` with class `permission` |
| `SessionStart` | the digest: once per day per machine, only when non-zero, one line for the user: `last 24 h: 3 denials (secrets-bash 2, worktree-scope 1); 1 degraded; 5 tool failures (error 4, user 1)` |

`analyze-history.ts --events` reads the log as a second source next to transcripts (denials by rule, failures by class, per week and project → `events-<date>.md`). Classification of `PostToolUseFailure` uses the `is_interrupt` flag and the error text only in memory; the text is never stored.

## 5. Git tree drift sensor (T2 / G11)

**Hooks** (`af-controls`): `Stop` and `UserPromptSubmit`.

- `Stop`: in a git repo, store `{top, head, status}` (`git rev-parse --show-toplevel HEAD`, `git status --porcelain=v1`) in `CLAUDE_PLUGIN_DATA/drift/<session>.json`. If `cwd` is inside `worktreeDir` and the status is not empty: one line for the user, once per session — "uncommitted changes in worktree <path> (N paths)".
- `UserPromptSubmit`: if a stored snapshot exists and differs, add context once per change: "The git tree changed outside this session since your last turn. Re-read files before editing them." plus `HEAD moved: <a> → <b>` when it did and up to 20 changed paths (new ones, and gone ones as `(reverted)`).
- No repo, no snapshot, git error → pass.

## 6. Hook latency check (T5)

A `latency` check in `validate` (warning, never an error): runs every hook from every `hooks.json` five times on a fixture input from `tests/fixtures/`, takes the median, compares with `latency.hotMs` for `PreToolUse`, `PostToolUse`, `UserPromptSubmit` and `latency.otherMs` for the rest, and prints a table. CI runs it on Linux and Windows. If Node start-up alone breaks the hot budget, the plan is to merge hooks of one event into one entry point per plugin — measured first, not assumed.

First measurement (2026-12-09, Linux file system): node start-up 14 ms, every hook within budget except `af-core` `prompt-hints` and `tool-hints` at 51 ms against 50 — no merge needed. The synthetic input is built per event in the check itself instead of fixture files. On a Windows drive mounted into Linux `git status` alone costs ~0.8 s, which pushes the drift hook far over budget: repos live on the Linux file system (`docs/setup-wsl-herdr.md`, step 4).

## 7. Guard (G7, T3) and the case corpus (T4)

### One entry point

`af-controls/hooks/guard.ts` on `PreToolUse` for `Read|Bash|Edit|Write|MultiEdit|NotebookEdit|Agent` replaces `env-guard`'s registration (one Node start per tool call instead of several). Rules are modules; a denial reason starts with the rule id: `[af-controls/guard] secrets-file: …`. `af-metrics` learns the new prefix and keeps reading the old `env-guard` one for history.

### Rules

| Rule | Tools | Denies | Allows |
| --- | --- | --- | --- |
| `secrets-file` | Read, Edit, Write, MultiEdit, NotebookEdit | env files, private keys and key stores, `.netrc`/`.pgpass`/`.git-credentials`, `/proc/*/environ`, home-folder token files (AWS, Claude, gh, Docker, kube, npm, PyPI, gcloud, Azure, Terraform), `~/.gnupg/`, `~/.password-store/`, `~/.config/ai-foundation/secrets/` (full list — `af-controls/README.md`) | `.env.example`, `.sample`, `.template`, `.dist`, `.defaults`; `*.pub` |
| `secrets-bash` | Bash | a command whose tokens resolve to a secret file (rules above), including RTK-rewritten commands | the same files' allowed forms |
| `secret-command` | Bash | commands that print secrets from `guard.secretCommands` (password managers, decryption, cloud secret and token reads, `kubectl get secret`, `gh auth token`, …); flags match anywhere, other words as a positional run; a config list extends the defaults; the reason says to ask me to run it with `!` | `guard.secretCommandsAllow` (`pass ls`, …), other subcommands |
| `secret-env` | Bash | environment dumps (`env`, `printenv`, `export -p`, bare `set`) and `echo` of a token-named variable | `env VAR=1 cmd`, `printenv PATH`, using a token variable in a command |
| `managed-config` | Edit, Write, MultiEdit, Bash | changes to what any Claude Code settings file grants (hooks, `disableAllHooks`, `permissions` except adding deny/ask entries, plugins, marketplaces, MCP approval and helper-command keys, keys `setup` manages) — the edit is replayed and compared; MCP servers in `~/.claude.json` / `.mcp.json`; any edit under `~/.claude/hooks/`, `~/.claude/plugins/cache/`, of `harness.json`; Bash writes to those files | other settings keys; reading and copying out |
| `worktree-scope` | Edit, Write, MultiEdit, NotebookEdit | in a herdr terminal whose `cwd` is inside `worktreeDir/<repo>/<name>`: paths outside that worktree | the worktree, `/tmp`, `$TMPDIR`, `~/.claude/projects`, handoff folders in `~/ai-foundation-data` |
| `sleep-poll` | Bash | a foreground `while`/`until`/`for` loop containing `sleep`, also inside `bash -c` | the same with `run_in_background`; loops inside a heredoc |
| `hc-run` | Bash | `hc run` of a Claude program or role template without `--rm`; with `--no-parent`; with `--on <machine>`; a `herdr.space` label from a shell expansion, or one that is neither `wt-…` nor this terminal's own space (read with `hc get`; herdr unreachable → degrade); `herdr.space` without `herdr.tab` | correct calls; non-Claude programs |
| `hc-send` | Bash | `hc send <t> /<word>` — it arrives as chat text, not a slash command; the reason gives the close command (§9) instead of `/exit` | plain text messages |
| `agent-in-herdr` | Agent | only with `guard.agentInHerdr` on: the built-in Agent tool in a herdr **lead** session (§8), with the command to start a visible worker or a read-only helper tab | outside herdr; in workers (they may not start anything anyway) |

### Shell parser (shared by `secrets-bash`, `secret-command`, `secret-env`, `managed-config`, `sleep-poll`, `hc-run`, `hc-send`)

0. Scripts of `sh -c '…'`, `bash -lc`, `eval` are read as commands too (three levels).
1. Drop heredoc bodies (`<<EOF … EOF`, `<<-`, quoted markers) — they are text, not commands.
2. Split into segments on `;`, `|`, `&`, `&&`, `||` outside quotes; inside single quotes nothing is special, a backslash escapes outside them.
3. Tokenize each segment; drop leading keywords, assignments and wrappers (`sudo`, `env`, `timeout`, `xargs`, … with their own options); split `key=value` tokens; drop the filter argument of `jq` (but keep `-f <file>`) and the values of `--exclude`, `--exclude-dir`, `--ignore`, `--ignore-dir`, `--include`, `--glob`, `-g`, `-name`, `-iname`, `-path` — they are patterns, not paths. Words with spaces (commit messages) are not paths. `$(…)` and backticks open their own segments.
4. Resolve tokens against `cwd` and `~` before matching paths.

### Built-in deny rules (G7, step 1)

The `setup` skill proposes — and writes after my yes — `permissions.deny` entries for force push, `git reset --hard`, `git clean -f/-d/-x`, `git branch -D`, `npm publish` and `rm -rf` / `rm -fr` by absolute path, in `~` or above the working folder (exact list — `shared/managed-settings.ts`; a `*` in the middle covers flags written later). "Outside the working tree" is not expressible as a pattern; an absolute path is the closest — a relative `rm -rf` inside the tree still runs. The guard covers only what these patterns cannot express and keeps the agent from editing them or widening its own permissions (`managed-config`).

### Case corpus (T4)

`plugins/af-controls/tests/cases.jsonl`, one case per line:

```json
{"name":"read .env denied","event":"PreToolUse","stdin":{"tool_name":"Read","cwd":"/src","tool_input":{"file_path":"/src/.env"}},"expect":"deny","rule":"secrets-file"}
{"name":"read .env.example allowed","event":"PreToolUse","stdin":{"tool_name":"Read","cwd":"/src","tool_input":{"file_path":"/src/.env.example"}},"expect":"allow"}
{"name":"garbage stdin degrades","event":"PreToolUse","stdin":"not json{","expect":"degraded"}
```

`expect`: `allow`, `deny`, `degraded`, `context`, `block`; optional `rule` (on an allow case it names the twin), `text`, `env` (e.g. `HC_TERMINAL_ID`), `hc` (canned JSON per subcommand for the stub), `files` (written into the sandbox first), placeholders `@HOME@`, `@TMP@`. One runner (`scripts/lib/hook-cases.ts`) feeds each line to the hook in a child process with a sandbox `HOME` outside `/tmp` (which the guard allows); each plugin's test calls it for its own corpus. Every deny has an allow twin; every hook has a garbage-stdin case. The existing `env-guard` fixtures become cases. `hc` calls are tested with a stub `hc` on `PATH` that records its arguments and prints canned JSON — no herdr needed in CI.

## 8. Lead and workers on herdr (T6–T9, T15)

### Who is the lead

A session is the **lead** when all hold: `herdrTerminal()` is set; `hc get <id>` shows no `parent` and no label `harness.role=worker`. Inside a git repo it leads workers as described below. Outside one it is a **research lead** (2026-12-21): it gets only `context/research-lead-rules.md` — independent questions to parallel scouts, wait, verify; a change starts from a lead in that repository — with no ledger, briefs, worktrees or housekeeping. The guard's `agent-in-herdr` denies the Agent tool to both kinds, so both must get a working scout command at start (test: `af-controls/tests/lead-agreement.test.ts`). The **main checkout** is the first `worktree` line of `git worktree list --porcelain`. A lead started inside a linked worktree may continue that worktree's own task in place; anything else is a new piece. A **worker** is a terminal with a parent or with `harness.role=worker`. Outside herdr nobody is a lead and nothing below applies.

### Names (one convention everywhere)

| What | Form | Example |
| --- | --- | --- |
| Branch | `<type>/<name>` | `fix/login-redirect` |
| Worktree | `<worktreeDir>/<repo>/<type>-<name>` | `~/.herdr/worktrees/shop/fix-login-redirect` |
| herdr space label | `herdr.space=wt-<repo>-<type>-<name>` | `wt-shop-fix-login-redirect` |
| herdr tab label | `herdr.tab=tb-<name>` | `tb-login-redirect` |
| Terminal name | `<name>` | `login-redirect` |

Types: `feat`, `fix`, `refactor`, `chore`, `docs`, `test`, `investigate`. Without both labels a terminal runs but does not show in the herdr app.

### Starting a worker

```bash
git -C <root> worktree add -b <type>/<name> <worktreeDir>/<repo>/<type>-<name>
hc run --bg --rm --outlive-parent --name <name> --cwd <worktree>[/<same subfolder as the lead>] \
  --label herdr.space=wt-<repo>-<type>-<name> --label herdr.tab=tb-<name> \
  worker "Read the brief <brief path> and do exactly that task."
```

`af-core/scripts/worker.ts start --type <type> --name <name> --brief <file>` does both lines (step 3a). It passes `--parent <lead id>` explicitly, because helper calls run without `HC_TERMINAL_ID` (§3), and adds the label `harness.role=worker`. herdr does not put the task in the program's argv: it types the template body and the task into Claude once it is ready. When the folder-trust prompt appears, the script answers it from the screen and sends that first message again. A lead in a herdr TUI pane has no hc id, so the script refuses: workers would have nowhere to report. Leads run in a herdr-app terminal, which is an hc terminal. A follow-up on a closed piece (worktree and branch kept, no live terminal in the worktree, no terminal with its name) runs `start` with the same type and name: it reuses that worktree with the same labels instead of `git worktree add`, and says `reused`. Before `hc run`, `start` copies the git-ignored files the worker needs (`.env`) from the main checkout into the worktree, following Claude Code's `.worktreeinclude` convention (ADR 0001): patterns from the main checkout's `.worktreeinclude` when it exists, else config `worker.include`. Candidates are the files `git ls-files --others --ignored --exclude-standard --directory` lists, so tracked and non-ignored files are never copied and an ignored folder (`node_modules/`) is neither walked nor copied; a file already in the worktree (a reused one) is never overwritten. The output names the copied files in one line (`copied ignored files: .env, api/.env.local`); a failure is a note, not a failed start. Files are copied, not linked, and never read.

`--rm` removes the terminal when its Claude exits; `--outlive-parent` keeps workers alive across a lead handoff (§11). Never `--no-parent` or `--on <machine>` (the guard denies them). A read-only helper that edits nothing stays in the lead's own space as a new tab (`herdr.space` taken from `hc get $HC_TERMINAL_ID`) and needs no worktree: `worker.ts scout --name <name> --task <question>` runs the `scout` template in the main checkout (outside a git repo: in the session's folder) with `--bg --rm`, `--parent <lead id>`, the labels `herdr.space=<lead's space>`, `herdr.tab=tb-<name>`, `harness.role=scout`, and no branch. Its program line denies `Edit`, `Write`, `NotebookEdit` and `Agent` (`--disallowedTools`); side effects through Bash stay prompt-only (its template forbids them, no guard rule). The lead tells me the worker name, branch, worktree and where it shows in herdr, then waits with `hc wait --children any` and keeps working meanwhile.

### Lead rules (injected by `af-core` at `SessionStart`, lead only — T8)

Short, our wording, counted against the start budget. Content:

1. Every new request becomes a piece: worktree, brief, worker — even a small one (ADR 0006, amended 2026-12-10). Read-only questions ("why does X", "find out", "check") go to a `scout`: read-only, cheaper model, no worktree. The lead never edits the main checkout; only my "do it here" makes it work in place.
2. A new request while workers run gets its own piece; it goes into a running worker only if it extends that worker's task.
3. The lead reviews with the step 2 review on the worker's diff (`git -C <worktree> diff`), the verify command, the diff against the brief (T10 classes). Findings go back with `hc send <name>` as `path:line`, problem, failure scenario. At most three rounds, then I decide.
4. When it passes: `hc send <name> "Review passed. Commit following this repo's commit conventions, then report the sha."` — the exact phrase **Review passed** is what cleanup (§9) looks for.
5. After the commit: close the worker (§9), report branch and sha to me. Never merge or push without my word; on "merge", merge into the main checkout, run the verify command on the result, then remove the piece (§9).
6. Keep the ledger after every event (below).

At lead start `af-core` also: lists herdr worktrees of this repo with uncommitted changes; removes finished harness terminals (`state: finished`, top-level address, started with a parent or a template, or `cwd` inside `worktreeDir`) with `hc rm`; and, if a ledger exists, adds the takeover note.

Implementation (step 3c, `lib/lead.ts`, `context/lead-rules.md`): the `af-core` `SessionStart` hook runs `hc get $HC_TERMINAL_ID` and `git worktree list --porcelain` (through `runTool`) only when `HC_TERMINAL_ID` is set; a lead gets the rules right after the global rules and before the card, which is cut to keep the start within 10,000 characters. The rules carry real paths: `node <plugin>/scripts/worker.ts` for start, close and remove, the ledger and the briefs folder in the project data folder (`unregistered/<main checkout>/lead/` for an unregistered repo). Housekeeping runs at every start, `/clear` and compaction included (the agent has forgotten it): dirty worktrees are those linked worktrees under `worktreeDir` with `git status --porcelain` output; finished terminals removed only when the address has no `machine/` prefix and `hc get` shows a parent, a template or a `cwd` under `worktreeDir`; anything found goes into the context as one line for the user, failures as "skipped". herdr not answering for the session's own terminal → no lead rules, a notice, and a short note with the scout command for when the guard denies the Agent tool later. Read-only questions: until 2026-12-15 the lead answered them by reading; since then rule 1 sends a bigger lookup to a `scout` (T12 scout, early) and keeps small ones (~3 reads).

### Ledger and briefs (T6, T7)

- Ledger: `~/ai-foundation-data/projects/<client>/<project>/lead/ledger.md` (unregistered repos: `~/ai-foundation-data/unregistered/<repo>/lead/`). One section per piece:

  ```markdown
  ## fix/login-redirect
  - worker: login-redirect (terminal <id>)
  - worktree: ~/.herdr/worktrees/shop/fix-login-redirect
  - brief: lead/briefs/fix-login-redirect.md
  - verify: npm test -- login
  - state: findings round 1 — src/auth/redirect.ts:42 loses the query string on redirect
  ```

  States: `working` → `findings round N` → `review passed` → `committed <sha>` → `merged`. Updated after every event; the section is dropped after removal; the file is deleted when empty. A handoff points to the ledger, never copies it.
- **Takeover:** a lead that finds a ledger first compares it with `git worktree list` and `hc ls --all --json` (a worker is the terminal whose `cwd` is inside a piece's worktree, whatever its parent says), tells each live worker `hc send <name> "The lead moved: report to <new id>."`, reads their screens with `hc read` (their automatic exit notes still go to the old lead), fixes the ledger, continues each piece from its state.
- Brief: `lead/briefs/<type>-<name>.md` — my request word for word at the top; goal; files in scope; out of scope; acceptance criteria and the verify command; what the lead already knows (findings, log lines, paths, commands tried and results, decisions, constraints); "do not commit before the lead says Review passed; report with `hc send <lead id>`".
- Report from a worker: what changed, files, how it was verified (command and real result), what was not done, open questions.

Implementation (step 3d, `skills/lead/`): the `lead` skill (`user-invocable: false`, model-invoked in the lead only) carries the brief, ledger, report and findings contracts above and the takeover steps; `assets/brief.md` (eight sections: request word for word, goal, files in scope, out of scope, acceptance criteria, verify command, what the lead already knows, rules for this piece) and `assets/ledger-section.md` are the templates. The skill names no data folder: it uses the ledger and briefs paths the lead rules give. The lead rules gain one pointer per use (brief, ledger and takeover). The lead edits the ledger by hand; a script only if a real need shows up. A test ties the templates to the contracts and the state list to the lead rules.

### Role templates (`worker` in step 3, `scout` early, the rest with T12)

Step 3 needs one template, `worker`; `scout` came early (2026-12-15, §13); the other roles (researcher, reviewer, verifier, debugger) come with T12. All are herdr templates in `~/.config/herdr-core/templates/<role>.md` (front matter `name`, `description`, `command`; the body is the standing prompt), generated by `setup` from our own texts in `af-core/templates/roles/`. Tiers and boundaries — ADR 0008, T12. Every role ends with how to report (`hc get $HC_TERMINAL_ID` → `parent`, then `hc send <parent>`) and "do not start agents or workers".

## 9. Cleanup (T9)

`af-core/scripts/worker.ts` (called by the lead skill as `node ${CLAUDE_PLUGIN_ROOT}/scripts/worker.ts …`; all `git` and `hc` calls through §3's `hc()` helper):

| Command | Does | Refuses when |
| --- | --- | --- |
| `close <branch>` | finds the branch's linked worktree and the herdr terminals whose `cwd` is inside it; closes each with `hc keep <t> --off`, `hc kill <t>`, `hc rm <t>`; worktree and branch stay | a Claude in it is working; a human typed in it after the last message containing **Review passed** (user entries in its transcript that did not come from another session); it was started again after that message; the terminal was opened by hand (no parent, no template, no `--rm`) — those are left and reported |
| `remove <branch>` | closes remaining terminals, `git worktree remove`, `git branch -d` | the branch is not an ancestor of the main checkout's `HEAD` (`git merge-base --is-ancestor`); the worktree has uncommitted changes |

Refusals print the reason and exit non-zero; the lead then tells me instead of forcing.

**Leftovers (added 2026-12-21).** Claude names a transcript folder after the working directory, so every worktree made its own. `remove` now moves the removed worktree's transcripts (and an old `unregistered/` folder) into the main checkout's, after the worktree is gone, never overwriting; `close` moves nothing. Handoffs and review records of a linked worktree live in the main checkout's data folder; sessions sharing it claim only their own handoff. `worker.ts sweep` handles earlier leftovers: dry run by default, `--apply` moves folders of removed worktrees (main checkout = the one known repository with that name and that branch), `--delete-temp` also deletes those of vanished temp folders, nested ones first, and keeps a folder when `claude purge --dry-run` lists transcripts outside the plan (purge takes nested folders too); anything uncertain is skipped with the reason.

Implementation (step 3b, `lib/worker-close.ts`): terminals are found with `hc ls --all` by `cwd` inside the worktree, then `hc get` each; "working" also covers `blocked` (a prompt a person may be answering). A Claude transcript records a message sent with `hc send` exactly like one a person typed (`origin.kind: human`, `promptSource: typed`), so the sender is read from the text, as the reference harness's `wt-done` does: an agent message starts with `<hc `, `<task-notification`, `This session is being continued`, or with `<pasted_content` holding `<hc from=` in its first 200 characters. The anchor is the last agent message whose first hc message starts with "Review passed" (stricter than the table: the worker template's first message mentions the words); a prompt that is not an agent message after it refuses, agent messages after it do not; no "Review passed" at all refuses too (an abandoned worker is closed by hand). "Started again" means a newer transcript in the same folder began after that message. `remove` checks merge and a clean worktree before it touches any terminal, and refuses while a terminal opened by hand still runs in the worktree. Only counts and timestamps leave the transcript.

## 10. Review pieces used by step 2

- Finding shape (G3): rule or pass, class, `path:line` or selector, expected vs actual, one suggested fix.
- Requirements classes (T10): `OK`, `Missed scope`, `Silent expansion`, `Schema drift`, `Uncovered`, `Intentional`, each with a recommended action; the verify commands' real output attached.
- Rounds: from round 2 only the new diff against earlier findings; after round 3 the decision is mine.
- Finding log (G5): one line per finding with pass, class and whether it was acted on; the same file family as §4.

### Step 2 contract (added 2026-12-10)

Review is our own flow: no third-party review skill or plugin is part of it (the built-in `/security-review` is the one exception, ADR 0003 §3.5).

| Piece | Where | What |
| --- | --- | --- |
| 2a. Diff plan (no model) | `af-core` `lib/review/` + `scripts/review-plan.ts` | input: staged changes, or `--base <ref>` (default: merge-base with the default branch). Per file: ADR 0003 level 0–3 from path and content signals (docs/format → 0; tests added, logging → 1; source → 2; auth, secrets, dependencies and lockfiles, CI, infra, migrations and schemas, public API files, removed or skipped tests, deleted data paths → 3). Passes chosen per ADR 0006 §2 (requirements when a brief / plan / handoff is named; code at ≥ 2; security at 3; UI when UI files change — reported as "not available yet" until the G1 track). G4 residue: added `console.log` / `debugger` / `print(`, `.only(` / `.skip(`, conflict markers, new TODO / FIXME without a ticket, large commented-out blocks, new files not referenced anywhere. Output: JSON for the skill, G3 lines for a person. |
| 2b. Finding shape | `shared/finding.ts` | G3 fields: `pass`, `rule`, `class`, `severity` (`Important` / `Nit` / `Pre-existing`), `where`, `expected`, `actual`, `fix`; one formatter, tests. |
| 2c. Review skill | `af-core` `skills/review` | runs 2a; code pass in the main session per ADR 0003 §3 (hunk, enclosing function, changed variables, intent); requirements pass with T10 classes against the named brief / plan; level 3 → `/security-review`; report per ADR 0003 §5 (level 3 on top, at most 5 `Nit`s, effort label). |
| 2d. Verify | `af-core` `scripts/review-verify.ts` | `claude -p` with `--model` different from the session's and `--max-budget-usd` from config; sees the diff and findings only, may only delete; any failure deletes nothing. |
| 2e. Trigger | `af-controls` guard rule `review-gate` | `git commit` with staged level ≥ 2 and no review record for the staged tree (`git write-tree`) → deny: "run /af-core:review first". Levels 0–1 pass. `review.gate` in config (default on). This is the "before a commit in single-session work" trigger of ADR 0006 §2 — no command to remember. |
| 2f. Review record and rounds | project data folder `reviews/` (client-scoped), `unregistered/<dir>/reviews/` otherwise | per branch: round, reviewed tree, findings with `path:line`. Round 2+ reviews only the diff since the last reviewed tree against earlier findings; after round 3 the skill stops and asks me. |
| 2g. Finding log | `metrics/findings.jsonl` (same rules as §4: no paths, no code) | one line per finding: time, session, project label, pass, rule, class, severity, round, `acted` (`yes` when the flagged lines changed in a later round or commit, `false` when I mark it false, `unknown` otherwise). `analyze-history.ts --findings` → acceptance per pass, rule and class. |
| 2h. Coherence (G9) | `af-metrics` `plugin-audit` | lists start-of-session instructions from other plugins that contradict ours (response style, review, subagents, commits, language) side by side; I decide. |

Order: 2a + 2b → 2e (the gate makes review happen) → 2c + 2f → 2d → 2g → 2h. The gate is tested with a temporary git repository in `af-controls/tests/review-gate.test.ts`, not in `cases.jsonl` (the case runner has no git repository).

## 11. Handoff with restart (T11, `af-handoff` 0.4)

**Context size** — from the transcript: the last main-chain (`isSidechain` not true) assistant entry's `usage`: `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`. Tool output size — sum of `tool_result` text lengths / 4.

**Check** (`UserPromptSubmit`, `PostToolUse`): at `warnTokens` one note (keep working; a handoff is asked for when the turn ends); at `strongTokens` "stop now and write the handoff to <path>"; at `toolOutputTokens` one note to prefer narrower reads. Each once per session.

**Stop gate** (`Stop`, needs §3 `block`): over `warnTokens` and no handoff file yet → `block` with the instructions and the exact path; if `stop_hook_active` is already true and it is still missing, let it stop and log `degraded`. Once written: register it (below) and, if `handoff.restart` is on, start the relay.

**Files** — `~/ai-foundation-data/projects/<client>/<project>/handoff/handoffs/<title-slug>-<session8>.md`; manual and fork handoffs in the same folder; removed after 30 days.

**Owner and claim** — the Claude process that wrote it is recorded in `handoff/owners/<pid>` (the nearest ancestor of the hook that is not a shell). A new session restores, in order: the file named in `AF_HANDOFF_FILE` (the relay sets it); after `/clear`, the file its own process registered, else the handoff of the session just cleared (named by its `-clear-<session8>` snapshot, skipped if a live process owns it); on a plain start, the newest unclaimed handoff of the project younger than 12 h whose owner process is gone. Claiming is a rename to `.md.done` — if the rename fails, another session got it first.

**Relay** (detached, after the hook returns):

| Where | Steps |
| --- | --- |
| herdr | read the old terminal with `hc get`; start `hc run --bg --keep --rm --json` with the same `cwd`, labels and parent, named `<name>-r<N>` (herdr refuses a second live terminal with the same name and has no rename, so the name cannot carry over while the old one is still live; user's decision 2026-12-16) and with `--outlive-parent` unless it was set to die with the parent, running `env AF_HANDOFF_FILE=<path> claude <kept flags> "<continue prompt>"`; wait until it is `live`; then close the old one (`hc keep --off`, `hc kill`, `hc rm`) and send a parent lead one line with the old and the new name, so it updates its ledger. If the old terminal's parent is gone: attach to the live lead of the same repo if there is one (it becomes that lead's worker), otherwise start as a parentless worker with `harness.role=worker` that must not start workers |
| tmux / kitty | type `/clear`, then the continue prompt, into the same pane |
| anything else | one line asking me to start a fresh session in the same folder |

**Kept flags** (allow-list): `--model`, `--settings`, `--setting-sources`, `--plugin-dir` (local plugin development), `--permission-mode` (except `bypassPermissions`), `--add-dir`, `--mcp-config`, `--agent`, `--effort`, `--append-system-prompt`, `--allowedTools`, `--disallowedTools`, `--fallback-model`, `--verbose`, `--strict-mcp-config`. Never `--dangerously-skip-permissions` or a bypass permission mode: a restart must not widen what the session may do.

**Document rules** (added to `templates/handoff.md`): goal and my constraints; decisions and why; state — files touched, done, verified; open problems and exact next steps; commands, paths and ids needed; my open requests word for word; background work still running, with ids; for a lead — the ledger path and each piece in one line; "Suggested skills"; references to specs, ADRs, commits instead of copies; no secrets.

**Fork** — `/af-handoff:handoff fork <focus>`: the document is written to a separate file and the relay starts a second session from it; this one keeps running.

## 11a. Automatic flow — gaps (principle 10, added 2026-12-10)

What runs by itself today: rules, card and response style at every start; the guard on every tool call (with the review gate); the drift warning; the friction log and daily digest; knowledge hints; the snapshot before compaction. What still needs a command or the agent's memory, and the fix:

| Gap | Today | generic-harness | Fix | Status |
| --- | --- | --- | --- | --- |
| Handoff | snapshot at `PreCompact`; a full handoff only by `/af-handoff:handoff` | context size checked on every prompt and tool call, `Stop` blocked until a handoff is written, the next session restores it | port `claude-handoff` (§11, T11, `af-handoff` 0.4) | done 2026-12-16: part 1 2026-12-10 (check, Stop gate, owner, claim, restore); part 2 (relay in herdr / tmux / kitty, fork, `af-handoff` 0.6.0) 2026-12-16 — the relay runs only with `handoff.restart: true` (default off) |
| Review | runs when the agent tries `git commit` (gate) | the lead reviews every worker report (injected rule) | `Stop` trigger: a turn that ends with unreviewed level ≥ 2 changes runs the review once, without waiting for a commit | done 2026-12-10 (`af-controls` `hooks/turn.ts`, once per tree per session) |
| Lead and workers | not built | lead rule at start, every request to a worker, `wt-done`, ledger | step 3 (§8, §9): port the lead rule, `wt-done`, templates; every request to a worker (ADR 0006, amended 2026-12-10) | done 2026-12-14 (3a worker start 2026-12-11, 3b cleanup and 3c lead start 2026-12-13, 3d ledger, briefs, lead skill 2026-12-14); 3e real-task run skipped 2026-12-16 (§13) |
| Unregistered project | no card, only a note at start | — | session start offers registration once per folder | done 2026-12-10 (`af-core` session start, once per repository) |
| Metrics reports | by hand (`npm run metrics:*`) | — | weekly report written automatically; review acceptance in the daily digest | done 2026-12-10 (`af-metrics` digest: review findings and 7-day acceptance; last week's `weekly-<monday>.md` written in the background when missing) |
| Plugin conflicts (2h, G9) | not built | — | checked automatically when the installed plugin set changes | done 2026-12-11 (`af-metrics` `scripts/coherence-check.ts`, started by the digest hook on a plugin-set change; other plugins' SessionStart run in a sandbox, sentences per topic side by side) |
| Dirty worker worktrees | listed at every lead start (uncommitted changes in worker worktrees) | listed at session start | with step 3 (lead start, §8) | done 2026-12-13 (step 3c, `af-core` `lib/lead.ts` housekeeping, `6d4cd6c`); found stale 2026-12-16 |

## 12. Known sharp edges

- `hc send` from a Claude session arrives wrapped as a chat message: `/exit` or any slash command does nothing; close workers with §9.
- `hc send` text arrives in the worker's Claude wrapped in `<hc from="…">…</hc>` (hc 0.1.23); a longer one arrives as `<pasted_content id="…">\n<hc from="…">…</hc>\n</pasted_content id="…">`, and `from` can hold "id name". Anything that reads prompts from a transcript must unwrap both forms (2026-12-14).
- A terminal without both `herdr.space` and `herdr.tab` labels runs but is invisible in the app.
- Helper processes that call `hc` or `git` with `HC_TERMINAL_ID` set become children of the session; strip it (§3).
- `herdr integration install claude` writes a state script that needs `python3`; it exits silently without it.
- The worktree directory lives in one config key; the guard, the lead rules, the drift sensor and cleanup all read it.
- Every enabled plugin, skill and MCP server is paid again in each worker; measure start tokens after adding anything (T13).
- Hooks must print only the JSON shapes in §3 and always exit 0 on their own errors.
- herdr refuses terminal names shaped like ids (`t1`, `t7`): name workers `w1`, `<type>-<name>`.
- A pane opened in the herdr TUI is not an hc terminal: it has `HERDR_PANE_ID`, `HERDR_WORKSPACE_ID`, `HERDR_TAB_ID`, but no `HC_TERMINAL_ID`, so `hc get $HC_TERMINAL_ID` asks "which terminal?". It is a plain session for the guard, not a lead. A terminal opened in the herdr desktop app (`herdr-app`) is an hc terminal (`HC_TERMINAL_ID` set), so leads run in herdr-app terminals (2026-12-11); it has no `HERDR_*` variables. The `herdr.space` label of an hc terminal is not the TUI's workspace id (`w1`).
- Claude in a new worktree stops at the "trust this folder" prompt before the task starts, and the prompt swallows the template's first message. Claude stores trust for the main checkout, so worktrees of a repo already opened in Claude skip it; the worker start (§8) answers it otherwise and resends the message (2026-12-11).
- Plain `claude` in a pane loads the installed plugins, not this branch: until the release, start panes with `claude --plugin-dir <repo>/plugins`.
- herdr (hc 0.1.23) sets a terminal's parent only at `hc run` (`--parent` / `--no-parent`); nothing changes it later (`hc label` sets labels only). Workers that keep running while their lead restarts still point at the dead lead: the app sidebar shows them outside the new lead's group, and their automatic exit notes go to the dead lead. Reports: the new lead follows §8 "Takeover". Workers restarted by the relay are re-parented to the live lead (§11, `decideParent` kind `lead`), also a worker an earlier relay left parentless (`harness.role=worker`, no parent). A feature request to herdr is drafted for the user to file (2026-12-17).

## 13. Progress log (added 2026-12-11)

Every step of this plan gets a line here in the same commit that finishes it: date, what was done, the commit, and any **deviation** from the plan with its reason. Work that is not in §1–§11a is written down here before it starts, as a deviation, with who asked for it. Newest last.

| Date | Step | What | Commit | Deviation |
| --- | --- | --- | --- | --- |
| 2026-12-09 | 0.2–0.6 | Hook runtime, friction log, drift sensor, latency check, guard and case corpus | see CHANGELOG | — |
| 2026-12-10 | 1 | Response style `i-have-adhd` as a forced output style | `b042690` | ADR 0006 §3 amended: original text instead of a condensed one |
| 2026-12-10 | 2a–2g | Review in one session with the commit gate | `73466c0` | — |
| 2026-12-10 | §11a | Automatic flow gaps: handoff part 1, review on `Stop`, registration offer, weekly report and digest, `validate` log | `98c3787`, `0eae661`, `3f217dc`, `c5cd66f`, `56ca18e` | §11a added to the plan on 2026-12-10 (principle 10) before step 3 |
| 2026-12-10 | 0.7 | `af-core` TypeScript language server launcher | `671c319` | `typescript-lsp` failed on TS 7; replaced instead of measured |
| 2026-12-11 | 2h / §11a | Plugin coherence check on plugin-set change | `78a0ca9` | — |
| 2026-12-11 | — | Skill announce rule (`af-core` rule 8) | `7d848f5` | Not in the plan: found by the coherence check (superpowers vs our style); user chose "before any skill" |
| 2026-12-11 | 0.1 | herdr checks 1, 2, 4, 4a run (results in `docs/setup-wsl-herdr.md`); doc command fixed (`t1` refused as a name, `<lead>` placeholder); guard `agent-in-herdr` covers herdr app panes | `ed2f610` | Guard fix not in the plan: check 4a showed app panes have no `HC_TERMINAL_ID` |
| 2026-12-11 | 0.1 | Check 6 (restore) passed; herdr config gained `[session] resume_agents_on_restore = true`, missing since setup | `f7da85d` | — |
| 2026-12-11 | 3a | Step 3 split into 3a–3e (see §1). 3a: `worker.ts start`, `worker` template in `af-core/templates/roles/`, `setup` writes it, config `worker.command`. Live check in a throwaway repo: worker started, trust prompt answered, task resent, file created, report reached the lead terminal | `e03da36` | Found live: herdr types the task in after start (not argv), so the trust prompt swallowed it — resend added. Open for 3d: a worker's `git commit` meets the review gate, and the lead's review runs in another session |
| 2026-12-11 | 3a+ | Open questions of 3a resolved. Lead: herdr desktop app (herdr-app 0.1.21) installed, its terminals are hc terminals, so leads run there (`docs/setup-wsl-herdr.md`, §8, §12); worker start refusal points to it. Worker commit vs review gate: the lead reviews the worker's worktree with `review --cwd`, the worker commits exactly the staged tree, the `Stop` review trigger skips workers | `4464bdc` | User's decision: herdr desktop app installed, `lead` alias dropped |
| 2026-12-11 | 3a+ | Audit of what was written while the herdr TUI was called "the herdr app": wording fixed (CHANGELOG, setup check 4a, §12, `cases.jsonl`); `agent-in-herdr` drops the TUI-pane branch (shared `herdrPane()` removed); ADR 0008 T16 "herdr UI" row changed to herdr-app for leads. Panes and sidebar confirmed in herdr-app by the user; restore (check 6) still TUI-only | `371e972` | Corrects `ed2f610` (TUI panes as leads); user's decision |
| 2026-12-13 | 3b | `worker.ts close <branch>` / `remove <branch>` (`lib/worker-close.ts`), 17 tests; live check in a throwaway repo with a real hc terminal: close refused without "Review passed", remove of a merged clean worktree deleted worktree and branch, usage exit 2 | `6ba081f` | hc-sent and typed messages look the same in a transcript, so close refuses on any user entry after "Review passed" and when none arrived; `blocked` counts as working |
| 2026-12-13 | 3c | Lead detection, lead rules at `SessionStart` (`context/lead-rules.md`, 1,834 characters, budget 2,000 in `validate`), start housekeeping (`lib/lead.ts`), 11 tests; live: this herdr-app terminal is detected as lead, start context 4,078 characters | `6d4cd6c` | Read-only questions: answered by the lead itself until the `scout` role (T12), not sent to a scout. Housekeeping at every start, not only `startup` |
| 2026-12-14 | — | `CLAUDE.md`: the changelog is the root `CHANGELOG.md`, one file for all plugins | `06733c5` | Not in the plan: a new lead session looked for `plugins/af-core/CHANGELOG.md`; done in place on the user's word |
| 2026-12-14 | 3d | Lead skill `af-core:lead` (`skills/lead/`, templates `assets/brief.md`, `assets/ledger-section.md`), lead rules point to it (1,907 characters), 7 tests; built by the first worker started from a brief | `03c03f6` | No ledger script (principle 7). Skill is `user-invocable: false`: the lead loads it, no command to remember (principle 10). The `CLAUDE.md` row above changed from "this commit" to its sha |
| 2026-12-14 | 3b fix | `worker.ts close` counts a prompt wrapped in `<hc from="…">…</hc>` by its inner text (`unwrapHc` in `lib/worker-close.ts`), 5 tests; `af-core` 0.7.1 | `151d5d9` | Not in the plan: found in step 3d's first real run; user's word. Step 3d friction from the same run: (1) a one-word reply as the request makes a weak "word for word" section in the brief; (2) nothing creates the ledger file, the lead wrote the first one by hand; (3) a new worktree has no `node_modules`, the first validate fails until `npm ci`; (4) `close` refused a "Review passed" sent with `hc send` (this fix) |
| 2026-12-14 | 3b fix 2 | `worker.ts close` reads the sender from the prompt text like generic-harness `wt-done`: `fromAgent` (`<hc `, `<task-notification`, `This session is being continued`, `<pasted_content` with `<hc from=` in 200 characters), anchor only on an agent message whose first hc message starts with "Review passed", only typed prompts after it refuse (`fromAgent`, `hcInner`, `isReviewPassed` in `lib/worker-close.ts`, replacing `unwrapHc`); 10 tests added, 5 replaced; `af-core` 0.7.2 | `8d95861` | Not in the plan: comparison with generic-harness `wt-done`; user's word |
| 2026-12-14 | 3a fix | `worker.ts start` reuses a closed piece's worktree (`af-core` 0.7.1); refusals name the failed condition; 7 tests | `5dbb304` | Not in the plan: comparison with generic-harness lead rule 5; user's word |
| 2026-12-15 | §11 fix | `af-handoff` 0.4.1: after `/clear` with no handoff registered by this process, the cleared session's handoff (named by the newest `-clear-<session8>` snapshot) is claimed unless a live process owns it; 4 tests | `3cdab1c` | Not in the plan: found in a real run (resume in a new process, then /clear); user's word |
| 2026-12-15 | T12 scout (early) | `worker.ts scout --name <name> --task <question>` (`startScout` in `lib/worker.ts`): `scout` template in the main checkout, a tab in the lead's own space, lead as parent, no branch or worktree; `templates/roles/scout.md`; `setup` writes it with `<worker.command> --model <roles.scout.model> --disallowedTools Edit Write NotebookEdit Agent` (new key, default `haiku`, §2); lead rule 1 routes lookups (small — the lead, bigger — a scout, a change — a worker; 1,979 characters); `agent-in-herdr` names the scout command; `af-core` 0.9.0, `af-controls` 0.3.1; tests for args, labels, space, no worktree or branch, refusals, the template and the rule | `95c3a67` | T12 was "later"; scout pulled forward on the user's word. Considered the built-in `Explore` subagent and rejected — not visible in herdr. `guard.agentInHerdr` to be turned on in the user's config after merge. The brief named "§4 table" for the config key; the config table is §2. The lead rules' brief sections moved to the lead skill's template only, to stay within 2,000 characters |
| 2026-12-15 | 3b fix | `worker.ts close` counts `queued_command` attachments as prompts (same agent / "Review passed" rules; `queue-operation` and attachment-level `isMeta` hand-backs ignored; a queued prompt later repeated as a user entry counts once); `af-core` 0.9.0; 8 tests | `6fbd207` | Not in the plan: close refused `feat/lead-scout` because its "Review passed" was queued while the worker was busy; user's word |
| 2026-12-15 | T12 scout (live) | `/af-core:setup --apply` wrote the `scout` herdr template (`~/.config/herdr-core/templates`; `settings.json` unchanged); live test `worker.ts scout --name s1` (Haiku, terminal t1x, read-only, main checkout) answered a lookup with `path:line` (`transcriptVerdict` defined `plugins/af-core/lib/worker-close.ts:132`, production caller `:246`, "started again" refusal `:179`); the lead checked each against `grep`, all correct; the scout exited on its own after answering (`hc kill` → not_found) | `ccf0700` | `guard.agentInHerdr` already on |
| 2026-12-15 | T11 item 7 notification (early) | shared `notify.ts` (WSL / Windows `powershell.exe` silent toast + notify wav via `Media.SoundPlayer` — the toast's own audio was muted in the live test, macOS `osascript`, Linux `notify-send` + `paplay` / `canberra-gtk-play`; herdr → no sound; 60 s dedupe; detached child); `af-handoff` 0.5.0 notifies at warn, strong (once), saved, missed; `af-core` 0.10.0 hook `notify` on `Notification` and `Stop` (`lib/notify-events.ts`); config `notify` (§2, opt-in); `af-controls` 0.3.2, `af-metrics` 0.6.1 for the config copy; tests for config, platform commands, herdr, dedupe, wiring, disabled | `3dffd5e` | ADR 0008 T11 item 7 was "last, only if friction shows missed handoffs"; pulled forward on the user's word, with attention and stop events added. Handler in `af-core/lib/notify-events.ts` (the brief named only `hooks/`). `notify.enabled` to be turned on in the user's config after merge |
| 2026-12-16 | T11 item 7 notification (merged, on) | `feat/notify` merged into `feat/hook-runtime` as `5b781ee`; `npm ci && npm run validate -- --base origin/main` green (38 test files; latency warnings only); worktree and branch removed by `worker.ts remove`; `notify.enabled: true` set in the user's `~/ai-foundation-data/config/harness.json` (other keys kept) | this commit | — |
| 2026-12-16 | main ← feat/hook-runtime | `main` fast-forwarded to `87b5e23` and pushed (55 commits) so the Windows marketplace install gets Stage 3; `validate` green before the push | `87b5e23` | During the branch switch the session's plugins (loaded with `--plugin-dir` from the main checkout) lost `guard.ts` for one Bash call: one non-blocking PreToolUse error, guard skipped. Lesson: never switch branches in the checkout that serves the session's plugins — push `feat/hook-runtime:main` instead |
| 2026-12-16 | fix verifier verdicts | `af-core` 0.10.1: the verifier answers drop / keep per finding, only an explicit drop drops; the old `{"drop":[…]}` shape is no usable answer (r20-1, r22-2). Review: 2 rounds (Nit on the legacy shape fixed) | `178f9f9`, merged `09a581f` | — |
| 2026-12-16 | fix guard grep pattern | `af-controls` 0.3.3: grep-family search patterns are not paths; `--include=.env` is now denied (was allowed). Review: 1 round, no findings | `1a6f67d`, merged `237f563` | — |
| 2026-12-16 | fix coherence project enables (r16-1) | `af-metrics` 0.6.2: project and local `enabledPlugins` read from the hook `cwd`; state keyed per plugin-set fingerprint, report `coherence-<date>-<fp8>.md`. Review: 2 rounds (Nit on the repeated notice fixed) | `6e420d3`, merged `9f9cf9a` | State keyed by fingerprint, not project root: two projects with the same plugin set share one run |
| 2026-12-16 | 0.7 typescript-lsp off | `typescript-lsp@claude-plugins-official` set to false in the user's `~/.claude/settings.json` (backup `settings.json.bak-lsp`); `af-core`'s own TS server stays. Same day: `af-controls/tests/review-stop.test.ts` failed once under three parallel `validate` runs, passed 3/3 alone — flaky, noted | — (user settings, not repo) | — |
| 2026-12-16 | 3e skipped | Step 3e (one real task end to end) not run: the user said "lets skip real task and continue developing" | — | Deviation from §1 row 3 on the user's word |
| 2026-12-16 | §11 part 2 relay and fork | `af-handoff` 0.6.0: `lib/relay.ts` (place detection, kept-flags allow-list from `/proc/<pid>/cmdline`, herdr relay with parent / lead / orphan decision, tmux and kitty pane steps, manual line), `scripts/relay.ts` (detached, exit 0, `relay-*` degraded events), Stop gate starts it when `handoff.restart` is on (default off: unchanged), `handoff.ts fork-path` / `fork-start` and the skill's fork section, template gains the §11 document rules; tests for flags, commands, parent decision, the whole herdr sequence with a fake `hc`, tmux / kitty / other, the Stop gate with restart off and on | `2bf3fc6`, merged `9f860bd` | Deviation from §11: the new herdr terminal is named `<name>-r<N>` (herdr `name_taken`, no rename; user's decision), and a parent lead gets one `hc send` line with the new name. The command is `claude "<prompt>" <kept flags>` (prompt first: variadic list flags would swallow it); parentless terminals get an explicit `--no-parent` (the guard rule is for agent Bash calls, not the relay). Fork in tmux / kitty opens a new window / tab (§11 names only herdr for forks). The relay runs only over `warnTokens` (the Stop gate's case); a handoff written earlier by the skill keeps `/clear`. Not live-tested: `handoff.restart` stays off in the user's config until the user decides |
| 2026-12-16 | §11a dirty worktrees | Found already done in step 3c: `lib/lead.ts` housekeeping lists uncommitted changes in herdr worker worktrees at every lead start (tests in `tests/lead.test.ts`); §11a row corrected; no code change | this commit | piece 2 of 'lets do both one by one' needed no code |
| 2026-12-16 | main ← feat/hook-runtime | `origin/feat/hook-runtime` and `origin/main` fast-forwarded `1bd8880..36f76e3` (relay and fork `af-handoff` 0.6.0, dirty-worktrees plan fix); before the push: clean tree, fetch, both remote refs ancestors of HEAD, `validate` green; branch pushed first, then `main` from it, no force, no checkout; refs re-fetched and equal | `36f76e3` | — |
| 2026-12-16 | dev pushed, feat/hook-runtime removed | `dev` pushed to origin at `89cfb34`; the remote branch `feat/hook-runtime` deleted (replaced by `dev`). Branch model: pieces merge into `dev`, `main` is fast-forwarded from `dev` when a major step is done | `89cfb34` | — |
| 2026-12-16 | relay add-dir trust (T15 check 3) | Live relay test: the new session stopped at Claude's per-session add-dir trust prompt, `relay-not-live` after 60 s, old terminal kept. `af-handoff` 0.6.1: while waiting, the relay reads the new terminal's screen (`hc read`) and answers "Yes, add it" with `hc keys` (cursor found by option text) only when the prompt names one of its own kept `--add-dir` directories, once per directory; any other directory or prompt → no keys (the reason names a refused one, the result detail an answered one); `--add-dir` keeps only existing directories (a prompt after `--add-dir` was carried as a directory). T15 check 5 (latency) recorded in `docs/setup-wsl-herdr.md` | this commit | Check 3 stays unticked until the lead re-runs the live test with this fix merged |
| 2026-12-16 | review gate stale index | `af-controls` 0.3.4: `worktreeTree` gives its index copy the original index mtime (floored to seconds), so git's racy-git check re-hashes a same-size rewrite made in the tick of the last index write; before, the Stop trigger could see the reviewed tree for an unreviewed change (flaky `review-stop.test.ts:71`). Regression test in `tests/review-stop.test.ts`; repro 2,000 repos: old 4 stale, new 0 | this commit | Not in §1–§11a: a fix found by investigating the flaky test, on the user's word ("looks interesting lets investigate") |
| 2026-12-16 | close after relay restart | `af-core` 0.10.3: `transcriptVerdict` no longer refuses a session started after "Review passed" when it is a relay restart — it holds the relay's fixed restart prompt (copied from `relay.ts`, kept in step by a test) and no other prompt typed by a person (a bare `/clear` for tmux/kitty allowed); a typed prompt refuses with its count, a session without the restart prompt (by hand, fork) refuses as before. Live case: worker restarted as `<name>-r2` after its commit could not be closed. New tests fail 5 of 9 on the old code | this commit | Not in §1–§11a: a fix on the lead's request after the live case |
| 2026-12-16 | merge fix/review-stale-index | `fix/review-stale-index` (`af-controls` 0.3.4) merged into `dev` | `18c97c6` | — |
| 2026-12-16 | merge fix/close-after-restart, dev pushed | `fix/close-after-restart` (`af-core` 0.10.3) merged into `dev`; `dev` pushed to origin at `b8c7778` | `b8c7778` | — |
| 2026-12-16 | poe-mcp (separate repo) | In the personal `poe-mcp` repo (not this one): branch `feat/poe-run` fast-forwarded into its `main`; `cargo build --release` and a smoke run passed; registered as the user-scope MCP server `poe` (`claude mcp get poe` shows connected); worktree removed | — (not this repo) | Outside the plan, on the user's word |
| 2026-12-16 | work-project setup check | Checked that our plugins plus the figma, playwright and ClickUp MCP servers work for a work project. Left to the user: ClickUp sign-in via `/mcp` and `npx playwright install --with-deps chromium` | — | Outside the plan, on the user's word |
| 2026-12-16 | T15 check 3 ticked | `docs/setup-wsl-herdr.md` T15 check 3 (restart path) ticked with the live evidence: relay restarts t2v→t2z, t2w→t2x, t2k→t2y, t31→t32 (new terminals `<name>-r2`, old ones closed) with `af-handoff` 0.6.1; `af-core` 0.10.3 then lets `worker.ts close` accept a worker restarted this way | this commit | — |
| 2026-12-17 | merge docs/plan-log-1216, dev pushed | `docs/plan-log-1216` merged into `dev`; `dev` pushed to origin at `e9bd2b1` | `e9bd2b1` | — |
| 2026-12-17 | herdr re-parent limitation | Sidebar bug (a lead's workers shown outside its group) diagnosed: workers that outlived a lead restart keep the dead lead as `parent`, and herdr has no way to change a live terminal's parent; §12 bullet added; herdr feature request drafted for the user to file. Re-parenting of relay-restarted workers already covered (`plugins/af-handoff/tests/relay.test.ts:153-156`); no code change | this commit | Option 1 of three on the user's word ("1."); rejected: restarting orphaned workers under the new lead, leaving it without a note. Branch `fix/relay-live-parent` renamed `docs/herdr-reparent` by the lead: no code fix |
| 2026-12-17 | worker worktree `.env` | `af-core` 0.11.0: `worker.ts start` copies git-ignored files matching `.worktreeinclude` (main checkout) or the new config key `worker.include` (default `.env`, `.env.*`) into a new or reused worktree before `hc run`; missing files only, names in one output line, failures as notes; shared `harness-config.ts` gains `worker.include` (a string list from the file replaces the default). Tests in `tests/worker.test.ts` and `scripts/tests/harness-config.test.ts` | this commit | Not in §1–§11a: on the user's word (workers had no `.env`). Files inside an ignored folder are not copied, even when they match (the folder is not walked) |
| 2026-12-17 | merge docs/herdr-reparent, feat/worktree-env | `docs/herdr-reparent` (`aae4a49`) and `feat/worktree-env` (`48dd976`) merged into `dev`; §13 conflict resolved by keeping both rows; `dev` pushed to origin at `eaf4d9f` the same day | `eaf4d9f` | — |
| 2026-12-17 | response style measured | `af-metrics` 0.7.0: `analyze-history.ts --style` (`--style-since`, default 2026-12-10). Real runs, anonymized, aggregates only. WSL transcripts (daily work since 2026-12-09): before 8 turns, after 318 turns, after median 965 chars (p90 1,898), numbered list 33.7%, list over 5 items 0.6%, first line code or backticked command/path 60.7%. Windows transcripts (`--config-dir /mnt/c/Users/<user>/.claude`, the real baseline): before 835 turns, median 1,485 chars (p90 2,861), numbered list 25.3%, list over 5 items 8.7%, first line code/backticks 34.0%; after 116 turns, median 1,210, list over 5 items 5.2%, code/backticks 33.6%. Forbidden openers and closers: 0.0% in every period, so rule 10 phrases were already absent before the style. Reading: the style took hold in WSL sessions (Windows before → WSL after: replies 35% shorter, long lists 8.7% → 0.6%, action-first lines 34% → 61%); the analyzer reads one config folder per run, so the comparison spans two runs | this commit | Second run on the Windows folder added: WSL holds only 8 turns before the cutoff |
| 2026-12-17 | merge feat/style-metrics | `feat/style-metrics` merged into `dev` at `5af405f`; `npm run validate` passed on `dev` (latency warnings only); worktree removed; not pushed | `5af405f` | — |
| 2026-12-17 | relay: orphaned worker rejoins a lead | `af-handoff` 0.6.3: a worker that an earlier relay restart left parentless (`parent: null`, `harness.role=worker`) gets `decideParent` kind `lead` when a live lead of the same repository exists (the relay now runs `findLead` for it), else `orphan`; no parent and no worker role still `none`. Tests in `plugins/af-handoff/tests/relay.test.ts` | this commit | On the user's word (a `-r10` worker shown outside every lead group) |
| 2026-12-17 | merge fix/relay-orphan-lead | `fix/relay-orphan-lead` merged into `dev` at `2830ec5` (`af-handoff` 0.6.3) | `2830ec5` | — |
| 2026-12-17 | relay: no restart loop, close step named | `af-handoff` 0.6.4. Loop cause: a relayed session starts at ~47k context and was at 88–94k two minutes later (state files and transcript usage, aggregates only), over the user's `warnTokens` 80k, so every new session asked for a handoff and the relay restarted it (12 restarts 20:16–20:39 UTC). A session restored from a handoff now asks for the next one only at `max(warnTokens, first context + 60k)`, capped at `strongTokens` (`handoffAt`). Close cause, checked on scratch terminals: on a `--rm` terminal `hc kill` works but exits 3 (`not_found`, removed at once), so all 43 relays logged a false `relay-close-old`; `closeOld` now checks `hc get` after a failed step and the event carries the failing step in `tool`. Tests in `plugins/af-handoff/tests/auto.test.ts` and `relay.test.ts` fail on `dev` | this commit | On the user's word ("yep") |
| 2026-12-17 | merge fix/relay-close-and-loop | `fix/relay-close-and-loop` merged into `dev` at `75faf3a` (`af-handoff` 0.6.4); `dev` pushed to origin | `75faf3a` | — |
| 2026-12-17 | relay: close check needs proof the terminal is gone | `af-handoff` 0.6.5: after a failed close step `closeOld` counts the old terminal as closed only when `hc ls --all --json` exits 0, parses and does not list its address; a failed or unparseable `hc ls`, or the terminal listed in any state, keeps the step failed (`relay-close-old` with `tool`). Checked on scratch terminals: a removed `--rm` terminal is absent from `hc ls --all`, a killed one without `--rm` is listed as `finished`; `hc get` of a missing terminal prints `{"error":{"kind":"not_found"}}` with exit 3. Tests in `plugins/af-handoff/tests/relay.test.ts` | this commit | Brief asked for `hc get` `not_found`; the shared `runTool` drops the output of a non-zero exit, so the lead chose `hc ls --all` over changing shared code in four plugins |
| 2026-12-18 | Claude account by folder (ADR 0009) | Work outside the plan, approved by the user 2026-12-18. `af-core` 0.12.0: `scripts/claude-account.ts` launcher, `setup.ts --install-launcher` and the launcher check, herdr templates name the launcher; `af-controls` 0.4.0: token files and `account-token` guard rule; `af-handoff` 0.7.0: relay restarts through the launcher. Routes checked with a fake map and fake token: shell and the launcher's path via `hc run` → `oauth_token` in the mapped folder, `claude.ai` outside; bare `claude` via `hc run` → `claude.ai` in the mapped folder (herdr server PATH) | this commit | `hc run` does not use the shell profile's PATH, so templates and relay name the launcher's path (ADR 0009, answered items) |
| 2026-12-18 | fix account: worktree main checkout first | `af-core` 0.12.1: `launchEnv` matches the main checkout of a linked worktree first, the start folder's own rule only when it matches none (a broad `~` rule no longer overrides a narrower rule on the main checkout); ADR 0009 and the setup skill updated; 3 tests; WSL launcher install recorded in `docs/setup-wsl-herdr.md` Results | this commit | Follow-ups offered by the lead and accepted by the user 2026-12-18 |
| 2026-12-18 | status line for WSL | `af-core` 0.13.0: `scripts/statusline.ts` + `lib/statusline-setup.ts`; `setup` checks and applies `statusLine` (copies in `<data>/statusline/`, a different existing one only with `--replace-statusline`). User request "item 3, u can do both" (friction: no visual metrics on WSL as on Windows); outside the plan. Contract read from the Claude Code statusline docs, not guessed. Review and commit pending the lead | this commit (branch `feat/statusline-wsl`) | Median ~51 ms per run on this WSL (an empty `.ts` script: ~37 ms), so the 50 ms target is met only roughly; ideas not built: guard `statusLine` as a managed key, `refreshInterval` for the reset countdown, per-session handoff threshold from the state file |
| 2026-12-18 | friction: lead sidebar name | `af-core` 0.14.0: `leadSessionTitle` (`lib/lead.ts`) + `sessionTitle` on the shared hook `context` outcome; the lead's SessionStart sets `lead <terminal>[ · <handoff slug>]` on startup / resume / fork, skips clear / compact and an existing custom title. Evidence: `hc` has no rename (`name` only at `hc run --name`, `title` is program-set); `hc label <t> where=…` works but the sidebar does not render `where` (lead looked at t63); the part before the dot is the folder / space, unreachable for a lead; the part after is Claude's session title, steerable by `sessionTitle` (hooks docs: SessionStart startup / resume / fork, UserPromptSubmit) | this commit | Not done: naming from the task (a lead has none at start; a UserPromptSubmit title from the first prompt would replace Claude's own task summary — user's choice); lifetime of a hook title against Claude's auto title not live-checked. A worker started a read-only docs subagent against the worker rule; reported to the lead |
| 2026-12-18 | fix: shared copy bumps after the merge | `af-controls` 0.4.1, `af-handoff` 0.7.1, `af-metrics` 0.7.1: patch bumps and CHANGELOG entries for the synced `hook-runtime.ts` copy (`sessionTitle`), no behaviour change; the versions check against `origin/dev` failed on the merge `cdfe6cf` without them | this commit (branch `fix/shared-copy-bumps`) | Merge of two branches that each synced shared code left the copies unbumped |
| 2026-12-18 | friction: lead title shows its work | `af-core` 0.15.0: `lib/lead-title.ts`; the lead title is `lead - <topic>` (active ledger pieces → pinned handoff title → first prompt → `lead <terminal>`), set at SessionStart and re-evaluated in the `UserPromptSubmit` hook (`prompt-hints.ts`), emitted only on change; a user-set title is never overridden. User request "i want to see something like lead - descriptive title". Worker piece `feat/lead-title-topic`. | pending commit | Only the first prompt can name a lead; the ledger's `merged` state removes a piece from the title. |
| 2026-12-20 | fix: relay cwd | `af-handoff` 0.7.2: `relayCwd` in `lib/relay.ts`; the herdr relay starts the new terminal in the old terminal's folder only when that folder's project holds the handoff, else in the Stop hook's `cwd` (`degraded` `relay-cwd-fallback`), else refuses before `hc run` (`degraded` `relay-cwd-mismatch`, notification names the folder). Cause proven on a scratch terminal: `hc get`'s top-level `cwd` is the start folder, not the live one (`foreground.cwd`). User request "start a piece to find why the relay cwd was wrong"; worker piece `fix/relay-cwd` | pending commit | The incident terminal was gone, so its start folder could not be read back; the cause is inferred from the code path (`job.cwd` was the right project, so `--cwd` must have come from `hc get`). Not changed: SessionStart in a wrong folder with a rejected `AF_HANDOFF_FILE` still falls through to that folder's newest unclaimed handoff |
| 2026-12-21 | fix: lead outside git | `af-core` 0.16.0, `af-controls` 0.5.0: role `research-lead` for a parentless hc terminal outside a git repository (`lib/lead.ts`, `context/research-lead-rules.md`); `worker.ts scout` starts there in the session's folder; scout template covers web and documentation research; `agent-in-herdr` denial says it is no reason to work alone. User request: the lead was denied Agent in a parent folder that is not a git repository and "decide to go on by himself". Worker piece `fix/lead-outside-git` | pending commit | Beyond the brief's cases: herdr silent at start → a conditional note with the scout command, since the guard may deny later. The installed scout template needs `/af-core:setup` again. No live herdr test yet |
| 2026-12-21 | friction: per-worktree and temp folders pile up | `af-core` 0.17.0, `af-handoff` 0.8.0, `af-controls` 0.5.1, `af-metrics` 0.7.2: `remove` moves transcripts into the main checkout's folder, worktree handoffs and reviews live in the main data folder, `worker.ts sweep` for existing leftovers (§9). Found on the way: `latestClear` and the plain-start claim could take another session's handoff in a shared folder; both now tied to the session's own process and checkout. Review round 1: `relayCwd` accepts the terminal's folder only in the session's own checkout (the shared folder let a worktree session restart in the main checkout), and detached worktrees each have their own review record. User: "yes, start both workers, move transcripts". Dry run on the real folders: 70 to move (66.4 MB), 13 temp to delete (4.6 MB), 27 skipped; not applied. Worker piece `feat/worktree-trash` | pending commit | Running `sweep --apply` is the user's call. |
| 2026-12-21 | fix: sweep and nested folders | `af-core` 0.17.1: `applySweep` purges the deepest folders first, compares `claude purge --dry-run` with the plan before each purge, keeps and reports a folder whose purge would take anything unplanned, and counts by what is gone. Cause reproduced with Claude Code 2.1.354 on synthetic data in an isolated config folder: `claude purge <p>` also deletes the transcripts of `<p>/x`, whether or not `<p>/x` exists, and a later `claude purge <p>/x` exits 1; the sibling `<p>-sib` stays. User request "fix the sweep bug"; worker piece `fix/sweep-nested-purge` | pending commit | A folder kept for a nested one stays until the nested one is gone. The check reads the text output of `--dry-run`; if its format changes, nothing is deleted and the report says so |

Next: the next piece is the user's choice. superpowers: kept until 2026-12-25, then `/af-metrics:plugin-audit`, useful parts ported to `af-core`, plugin removed (user's decision 2026-12-11).
