# 0008 — Takeaways from a multi-session harness: workers, guard, handoff, friction

- **Status:** Accepted as direction (2026-12-09, revised the same day: session restart, one combined order). **Decided 2026-12-09:** herdr is the worker runtime (T15) and daily work runs in WSL2 (T16, done 2026-12-09). Implementation contracts — `docs/stage-3-plan.md`. Other items start only with an explicit go; details are refined then
- **Date:** 2026-12-09
- **Related:** ADR 0003 (code review), ADR 0004 (start budget), ADR 0005 (third-party plugins), ADR 0006 (Stage 3 direction — amended here), ADR 0007 (harness gaps — amended here: G5, G6, G7, new G11); principles 4, 5, 6, 7, 8, 9

## Context

A friend shared his daily multi-session Claude Code harness (`generic-harness`: a setup guide written for an agent, four compiled hook helpers, role templates, examples). It runs on Linux and macOS with Nix and **herdr** — an open-source (Apache-2.0, free) terminal multiplexer built for coding agents, with a CLI and socket API (`hc`) that lets one session start, message, wait for and read other sessions. His guide says herdr is Linux / macOS only; checked on herdr.dev on 2026-12-09, herdr now also ships a **Windows x86_64 build (preview beta)**. The harness is a working answer to several things ADR 0006 and ADR 0007 leave open, so it was read in full and compared item by item. The source was not changed.

What it is, in short:

| Piece | Job |
| --- | --- |
| Lead rule | Injected at session start only into the lead (top-level session inside git). The lead does not edit the repo: every request becomes a worktree plus a visible worker session; the lead reviews, the worker commits after "review passed", the user merges |
| Role templates | worker, reviewer, scout, researcher, debugger, verifier — each with a model tier; none may start agents |
| Ledger and briefs | One file per repo tracks every piece in flight; long task texts are brief files |
| Guard hook | Denies secret reads in file tools **and** Bash, password-manager reads, edits of generated config, writes outside the worker's worktree, malformed orchestration calls, foreground sleep loops; warns when the git tree changed between turns; logs friction; shows a daily digest |
| Handoff hook | Counts context tokens from the transcript; at a budget the Stop hook demands a handoff document, then the session is restarted from it (herdr: a new terminal, the old one closed; tmux / kitty: `/clear` typed into the pane); a `/handoff` skill with a fork mode; blocks the built-in Agent tool inside herdr so workers stay visible |
| Pane resume, cleanup | Resume sessions per terminal pane after reboot; remove worker terminals, worktree and branch only when safe |
| Lean settings | Only two third-party plugins enabled; every plugin, skill and MCP server is paid again in each worker's context |

**License.** The source permits use and reimplementation only on condition that its author's startup banner is shown on every new session. Originally we therefore took ideas and contracts only. **2026-12-09:** the author approved using everything from his harness — ideas, code, rule texts and templates — without the banner (open item 1 closed). We port what fits to our stack (TypeScript hooks, our plugins) and credit the source in this ADR. herdr itself is a separate Apache-2.0 project and is not covered by that condition.

## What we do not take

| Item | Why |
| --- | --- |
| Nix packaging, Haskell helpers, global `settings.json` hooks | Our stack: TypeScript hooks inside plugins from the marketplace |
| The `claude` shim and pane-resume helper | POSIX shells and Linux / macOS boot ids; herdr's own agent restore may cover it — revisit after T15 |
| A block on the built-in Agent tool **everywhere** | Only inside herdr lead sessions, once the T15 setup check passes |
| The startup banner | Not ours to ship; see License |

## Decision

| # | Item | Lands in | Step (see Consequences) |
| --- | --- | --- | --- |
| T1 | Friction log and daily digest | `af-metrics` / `af-controls`; ADR 0007 G5, G6 | 0 |
| T2 | Git tree drift sensor | `af-controls`; new ADR 0007 **G11** | 0 |
| T3 | Guard extensions: Bash parser, password managers, worktree boundary, sleep polling, managed config | `af-controls`; ADR 0007 G7, `env-guard` Bash backlog | 0 (G7's slot) |
| T4 | Decision-case corpus (`cases.jsonl`) for hook tests | `af-controls`, then all plugins | 0 (with T3) |
| T5 | Hook latency budget | `validate` + `af-metrics` | 0 |
| T15 | herdr as the worker runtime — **decided, current step**; setup and check first | ADR 0006 open item 1 (closed); T6–T9, T11 | 0 (setup), 3 (lead and workers) |
| T16 | WSL2 as the daily environment — **done 2026-12-09** | tech-start "Development environment"; data, secrets, backup | done |
| T10 | Verifier classes and review rounds | ADR 0006 §2, ADR 0003 | 2 |
| T6 | Ledger and takeover | ADR 0006 §1 | 3 |
| T7 | Brief and report contracts | ADR 0006 §1, open item 2 | 3 |
| T8 | Lead-only start context | ADR 0006 §1, ADR 0004 budget | 3 |
| T9 | Commit gate, merge rules, safe cleanup | ADR 0006 §1, vision "Worktrees" | 3 |
| T11 | Proactive handoff with session restart | `af-handoff` 0.4 | 3 |
| T13 | Start cost per worker, lean plugin profile | ADR 0006 cost gate, ADR 0005 | 3 (profile: from step 0 data) |
| T12 | Roles with model tiers | vision "Roles", "Cost optimization" | later (scout: done early, 2026-12-15) |
| T14 | Settings merge and agent-oriented install guide | `af-core` `setup`, `docs/install-check.md` | later |

### T1. Friction log and daily digest

Today friction (denials, tool failures) is seen only afterwards, from transcripts (ADR 0002). Live instead:

- `PostToolUseFailure` and `PermissionDenied` hooks append one event each to `~/ai-foundation-data/metrics/events.jsonl` (bounded size): time, project label, tool, class — `interrupt`, `user` (I rejected), `hook-deny`, `permission`, `error`. No tool input, no output text beyond a short error class (principle: aggregates only).
- Every deliberate denial by our own hooks writes one event too, through the shared hook runtime — one denial function for all hooks.
- Once a day the first session start shows a one-line 24 h digest (denials and failures by class), only when non-zero.

Why now: ADR 0006 sets pass thresholds "from the first two weeks of Stage 3 data", and ADR 0007 G5 / G6 need a before / after. Logging must start before the things it measures. This replaces the vision's "first check whether a hook denial is visible in the transcript" for our own hooks: a live log is cheaper than reconstructing it.

### T2. Git tree drift sensor (ADR 0007 G11)

- `Stop`: store `HEAD` and `git status --porcelain` per session in `CLAUDE_PLUGIN_DATA`.
- `UserPromptSubmit`: if they changed since that turn, add context once: the tree changed outside this session (me, another session or a worker) — re-read files before editing; with up to 20 changed paths and "HEAD moved" when it did.
- `Stop` in a worker worktree with uncommitted changes: one line to me.
- Lead session start (T6): list worktrees of this repo with uncommitted changes.

Computational, no tokens unless it fires, fail-open. Essential once parallel sessions exist; useful already when I edit next to a session.

### T3. Guard extensions (ADR 0007 G7)

All in one `af-controls` guard that absorbs `env-guard` (one `PreToolUse` entry point, rules as modules, one shell parser — `docs/stage-3-plan.md` §7):

1. **Bash secrets.** Split a command into segments on `;`, `|`, `&` outside quotes; tokenize with quotes respected; drop `jq` filter arguments and values of `--exclude`-style flags (they are patterns, not paths); resolve each remaining token against `cwd` and `~`, and apply the same secret-file rules as the file tools. Includes RTK-rewritten commands (handoff backlog). PowerShell command forms are covered where Claude Code runs them. Heredoc bodies are text, not commands: the parser skips them for every rule below.
2. **Secret files beyond `.env`:** private SSH keys (not `.pub`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, age `keys.txt`, our per-client secrets folder.
3. **Password-manager reads** — the commands of the managers I actually use; the denial tells the agent to ask me to run it myself with `!`.
4. **Worktree boundary.** In a worker worktree, `Edit` / `Write` outside it are denied, except temp folders and `~/ai-foundation-data/`.
5. **Generated config.** Edits of settings keys our `setup` skill manages point to `setup` instead.
6. **Foreground sleep polling** (`while … sleep` / `until … sleep`) is denied unless the command runs in the background; a loop that only appears inside a heredoc (a script being written to a file) is not a match.
7. **Malformed orchestration calls** — once workers run in herdr (T15), `hc run` without the flags our flow needs (auto-remove, outlive the parent, both workspace labels) and `hc send <t> /<command>` (arrives as chat text, not a command) are denied with the correct form.

Exit 2 / deny only for these deliberate cases; internal errors degrade (principle 6); every denial goes to T1.

### T4. Decision-case corpus

One `cases.jsonl` per hook: `name`, hook event / subcommand, stdin (JSON or raw text), expected `allow` / `deny` / `degraded` / `context` / `event`, optional text to find. One generic runner in `npm test` feeds each line through the hook in a child process. Rules:

- every deny rule has an allow twin (`.env` denied, `.env.example` allowed);
- every subcommand has a garbage-stdin case expecting `degraded` and exit 0;
- placeholders such as `@HOME@` keep cases portable across Windows and Linux.

Existing fixture files in `af-controls/tests/fixtures` move into the corpus; fixtures stay synthetic.

### T5. Hook latency budget

Hooks on `PreToolUse` and `UserPromptSubmit` run on every call and prompt. Budget: ~50 ms median per hook on those paths, ~200 ms elsewhere. Our hooks start Node per call, so:

- a `validate` check times each hook on a sample input (several runs, median) and warns above budget; CI runs it on Windows and Linux;
- `af-metrics` reports per-hook duration from real sessions where the transcript has it;
- if Node start-up (WSL daily, Windows in CI) breaks the budget, merge hooks of one event per plugin into one entry point before writing anything faster.

### T6. Ledger and takeover

The lead keeps one ledger per repo in `~/ai-foundation-data/projects/<client>/<project>/lead/ledger.md` (unregistered: under `unregistered/`). One section per piece: worker name and terminal, branch, worktree, task (brief path), verify command, state — `working` / `findings round N` (with the findings) / `review passed` / `committed <sha>` / `merged`. Updated after every event; a section is dropped after cleanup; the file is deleted when empty. A handoff points to the ledger instead of copying it.

**Takeover:** a lead that starts and finds a ledger first reconciles it with `git worktree list` and the live sessions (`hc ls` in herdr), tells live workers where to report, fixes the ledger, and continues each piece from its recorded state.

This is the "task" unit ADR 0007 and the vision miss: verification, state and metrics attach to a ledger piece.

### T7. Brief and report contracts (closes ADR 0006 open item 2)

**Brief** (file next to the ledger): my request **word for word** at the top; goal; files in scope; out of scope; acceptance criteria and the verify command; everything the lead already knows that helps (findings, log lines, paths, commands tried and their results, decisions, constraints) — the worker starts with none of the lead's context; "do not commit before the lead says the review passed".

**Report** (from worker to lead — `hc send` to the parent in herdr, a file next to the ledger otherwise): what changed, files, how it was verified (the command and its real result), what was not done, open questions. Findings from the lead back to a worker: `path:line`, the problem, a concrete failure scenario (the ADR 0007 G3 shape).

### T8. Lead-only start context

The lead rules are injected at session start only into a lead (top-level session in the main checkout or a task worktree, not a worker — in herdr: a terminal without a parent), and kept short — every session pays for them. Workers get the brief and our normal start context, not the lead rules. A lead running inside a task worktree may continue that worktree's own task in place; anything else is a new piece. Counted against the `af-core` start budget (ADR 0004).

**Open choice — how strict the lead is** (decided in Stage 3c from T13 cost data):

| Option | The lead answers itself | Trade-off |
| --- | --- | --- |
| Strict (the source's rule) | Only from what is already in its context: this conversation, its workers, the ledger. Anything that needs a file read, a search or a command — even "check X" — becomes a worker | The main checkout and the lead's context stay clean; every small question costs a worker start (T13) |
| Pragmatic | Also small read-only lookups (a few reads or searches, no edits, no commands with side effects) | Cheaper for quick questions; the lead's context grows and the line between "small" and "a task" needs judgement |

Either way the lead never edits the main checkout. The measure: start tokens and cost per small question as a worker vs in the lead, and how often a "small" lookup in the lead turned into a task.

### T9. Commit gate, merge rules, safe cleanup

- A worker commits only after the lead's "review passed", in our commit style, and reports the sha.
- The lead never merges or pushes on its own; when I say "merge", it merges into the main checkout, resolves conflicts and runs the verify command on the result.
- A new request while workers run gets its own worktree; it is not pushed into a running worker unless it extends that worker's task.
- Cleanup refuses when the branch is not merged into the main checkout's `HEAD`, the worktree is dirty, a worker is still working, or I typed into the worker after the review. It closes the worker's herdr terminals, then removes the worktree and the branch. Built-in worktree cleanup first; our check only wraps it.

### T10. Verifier classes and review rounds (ADR 0006 §2)

The Requirements pass reports each brief / spec item in fixed classes: `OK`, `Missed scope`, `Silent expansion`, `Schema drift`, `Uncovered`, `Intentional`, each with a recommended action, plus the real output of the verify commands. These are the vision's verify classes plus `OK` and `Intentional`; the finding log counts acceptance per class. Review rounds: from round 2 a reviewer sees only the new diff against its earlier findings; after round 3 the decision is mine (ADR 0003).

### T11. Proactive handoff with session restart (`af-handoff` 0.4)

Today handoff is reactive (`PreCompact`, `/clear`). Add:

1. **Context size** from the transcript: the last main-chain assistant turn's `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`. Thresholds in config: a one-time note at the warn level, an insistent note at the strong level, a separate one-time warning when total tool output in the session is very large. Defaults chosen against our auto-compact window (300k, `setup`), e.g. warn 150k / strong 230k.
2. **Stop gate:** over the warn level and no handoff written yet → the `Stop` hook blocks once with instructions and the exact path; once written, it lets the session stop. `stop_hook_active` prevents loops.
3. **Restore:** the next session claims the handoff **atomically** (rename) so two sessions never restore the same one.
4. **Fork:** `/af-handoff:handoff fork <focus>` writes a handoff for a second session while this one continues.
5. **Content rules** added to the template: reference specs, plans, ADRs, commits by path or sha instead of repeating them; copy my open requests word for word; list background work still running; the ledger path when leading; a "Suggested skills" section; no secrets.
6. **Restart (opt-in, off by default).** Claude Code has no way for a hook to clear its own session, so a detached relay restarts it from outside, chosen by where the session runs:

   | Where | Restart |
   | --- | --- |
   | herdr (any OS) | A new terminal in the same place, with the same labels and parent, that loads the handoff; when it is live, the old one is closed |
   | tmux / kitty | `/clear` and a "continue from the handoff" prompt typed into the same pane |
   | Anything else | One line asking me to start a fresh session; it restores the handoff |

   Kept flags are an allow-list (model, plugin dirs, settings files, permission mode except bypass); `--dangerously-skip-permissions` and any bypass mode are never carried over — a restart must not widen what the session may do. Off by default because a weak handoff plus an automatic restart loses context silently; turned on per machine after the handoff quality is checked on real sessions.

7. **Notification (opt-in, low priority).** A desktop notification when the warn or strong level is reached, or when a restart happened — for sessions I am not watching. In herdr the sidebar state (working / blocked / done) covers most of it, so this comes last and only if friction (T1) shows missed handoffs.

   **Pulled forward 2026-12-15 on the user's word** (before friction data, together with "needs input" and an optional "turn finished"). Built: shared `notify.ts` — one notifier for WSL and native Windows (`powershell.exe` silent WinRT toast, then the Windows notify wav via `Media.SoundPlayer` — the toast's own sound was not heard in the live test; no modules), macOS (`osascript` with a sound) and Linux (`notify-send`, sound via `paplay` / `canberra-gtk-play`); a missing tool is a silent skip; inside herdr a toast without our sound (herdr beeps itself); one notification per event and session within 60 s; a detached child, never awaited. `af-handoff` notifies at warn, strong (once per session), handoff saved and handoff requested but not written; `af-core` hook `notify` on `Notification` (needs permission / input; fixed text by `notification_type`, never the payload message) and on `Stop` (turn finished, off by default). Config `notify` (`enabled` false; `events.handoff`, `events.attention` on, `events.stop` off; `sound` on). Restart notifications wait for the restart (part 2).

The start budget stays ~4,100 characters (ADR 0004).

### T12. Roles with model tiers

When roles arrive (vision "Roles"), built-ins first — plugin agents with a `model` field, or herdr templates when workers run there — and these defaults:

| Role | Model tier | Boundaries |
| --- | --- | --- |
| scout | smallest | read-only; search first, excerpts only; answers as `path:line` + one line |
| researcher | mid | web only; a source for every claim; says what it could not verify |
| reviewer | mid, different from the author (ADR 0003) | read-only; defects first; `path:line`, problem, failure scenario; T10 rounds |
| verifier | mid | read-only; T10 classes |
| debugger | strongest | root cause only, no fix; reverts probes; stops after three refuted hypotheses |
| worker | strongest | only its worktree; verifies before reporting |

No role may start agents or workers. Tiers are config, not code.

Status 2026-12-15: `scout` is done early (`af-core` 0.9.0, stage-3-plan §8 and §13) — a herdr template in the lead's own space, model from `roles.scout.model` (default `haiku`); the lead sends bigger read-only lookups to it. The built-in `Explore` subagent was considered and rejected: it is not visible in herdr. The other roles stay later.

### T13. Start cost per worker, lean plugin profile

Every plugin, skill and MCP server is paid again in every worker's context. ADR 0006's cost gate adds: start tokens per worker (from `/context` or transcripts) and total start tokens per task.

**Lean profile** — the source's habit of enabling almost nothing beyond the harness, adapted to principles 4 and 7:

- the default for lead and workers is our `af-*` plugins plus what `plugin-audit` shows as used;
- third-party plugins are enabled per need, not globally: `figma` for UI work (ADR 0005, G1), the TypeScript LSP plugin where its binary exists (ADR 0007 G2), `superpowers` until our brainstorm skill replaces it (ADR 0005);
- a third-party item with a `remove` or `review` verdict from `plugin-audit` over a ≥ 14-day window is removed after my confirmation;
- per-role settings (a worker's `--settings` file or herdr template) pick the profile; nothing is removed by rule alone.
- applied in WSL on 2026-12-09: `superpowers`, `figma`, `playwright`, `typescript-lsp` enabled; `feature-dev` and `slack` left out.

### T14. Settings merge and agent-oriented install guide

- `setup` already backs up and writes only managed keys; add: re-running is idempotent (our previous entries are replaced, never duplicated) and a check that every hook command path it writes exists.
- `docs/install-check.md` becomes a guide an agent can follow on a new machine: questions to ask first, install order (including herdr after T15), and a verification list where each step shows real output (hooks registered, a sample deny, a sample `degraded`, hook timings). Serves the vision goal "full setup on a new machine in minutes".

### T15. herdr as the worker runtime (decided 2026-12-09)

Why herdr: workers become full sessions I can see and type into, with a working / blocked / done state per session; the lead gets a CLI to start, message, wait for and read workers — the orchestration Claude Code does not have built in; sessions survive closing the app; T11's restart works the same everywhere; the source proves the flow daily. Apache-2.0, free, one Rust binary. Principle 9 holds: there is no built-in equivalent, so a third-party runtime is allowed; it is pinned, checked and measured like any third-party tool.

Runs in WSL2 (T16) with the Linux build, which is herdr's main platform; the Windows build (preview beta) is not needed for daily work.

Current step since 2026-12-09 (WSL2 is ready). Contracts for everything built on herdr — `docs/stage-3-plan.md`, §8–§12.

**Setup and check (step 0, a throwaway repo, then one real project):**

1. Install a pinned version from the release page; read the install script before running it; license and release-source check.
2. `herdr integration install claude`; its status is `current` and the state script's dependencies (`python3`) exist.
3. A lead in herdr starts a worker in a new worktree with both workspace labels, sends it a message, waits for its report, reads its screen.
4. Restart of a terminal (T11 relay path): a new terminal with the same labels loads a file, the old one closes.
5. Our hooks inside herdr panes: env-guard, af-core start context, handoff, latency (T5).
6. Agent state restore after closing and reopening herdr.
7. A real half-day of work; friction goes to T1.

A failing check is fixed or worked around before Stage 3c builds on it; it does not reopen the decision unless it blocks the flow. **Then:** the lead rules (T8) use `hc`; T3 adds the orchestration checks; inside herdr lead sessions the built-in Agent tool is denied with instructions to start a visible worker (cheap read-only lookups excepted if the check shows they are needed). Built-in agents with worktree isolation stay only as the emergency fallback.

Isolation: our hooks detect herdr by its terminal id variable and behave the same without it (principle 6); nothing herdr-specific reaches client repos.

### T16. WSL2 as the daily environment (done 2026-12-09)

Daily work — Claude Code, herdr, git, client repos — moves into WSL2 (Linux). The plugins keep supporting native Windows and Linux (CI on both stays): another machine or a client may still need native Windows, and safe degradation must not depend on the environment.

Done 2026-12-09; steps and results — `docs/setup-wsl-herdr.md`. What was settled:

| Area | Decision |
| --- | --- |
| Repos | Client and pet repos live in the WSL filesystem (`~/…`), not under `/mnt/c` — file access and watchers there are slow and unreliable |
| `~/ai-foundation-data/` | Moves to the WSL home; one copy only, no sync between Windows and WSL homes |
| Backup | The Windows backup does not see the WSL disk, so `~/ai-foundation-data/` has its own: restic to a `D:` folder the Windows backup covers, a daily systemd timer, restore tested; secrets excluded |
| Secrets | The per-client folder `~/.config/ai-foundation/secrets/<client>/` (`700` / `600`); the system keychain waits until keychain code exists |
| Git credentials | One credential helper for WSL (e.g. the Windows Git Credential Manager used from WSL); no tokens in files |
| Browser checks | Playwright runs inside WSL (headless; headed through WSLg when I need to watch); the Figma page in Playwright (ADR 0007, G1) uses a per-client browser profile in WSL — setup step 6, still open |
| Claude Code | Installed inside WSL with the native installer; `setup` applied, plugins from the marketplace, the lean profile (T13); the Windows install stays for native work |
| herdr UI | The TUI in Windows Terminal; the desktop app through WSLg only if it adds something. **Changed 2026-12-11:** the desktop app (`herdr-app`, through WSLg) is where leads run — its terminals are hc terminals, TUI panes are not, so a lead in the TUI has no hc id for workers to report to (`docs/stage-3-plan.md` §12) |

## Amendments

**ADR 0006**

1. §1: T6 (ledger, takeover), T7 (brief and report — closes open item 2), T8 (lead-only start context), T9 (commit gate, merge, cleanup).
2. §2: the Requirements pass uses T10 classes; reviewer rounds per T10.
3. Cost gate: plus T13 (start tokens per worker, lean plugin profile).
4. Mechanism (open item 1) — closed 2026-12-09: workers run in herdr (T15), in WSL2 (T16); built-in agents with worktree isolation are only the emergency fallback.

**ADR 0007**

1. New **G11 — git tree drift sensor** (T2), priority 2.
2. G5 and G6 start with T1's live friction log.
3. G7 gets T3's concrete rules and T4's corpus, in G7's slot (before or next to Stage 3 style).

## Consequences

1. **One combined order** for ADR 0006, ADR 0007 and this ADR:

   | Step | What | Why here |
   | --- | --- | --- |
   | 0. Before or next to style | T16 (done 2026-12-09); T15 herdr setup and check — current; T1 friction log, T2 / G11 drift sensor, T5 latency check; G2 LSP; G7 + T3 / T4 guard and case corpus | The environment first, so everything else is built and measured where it will run; the rest is small and starts the data Stage 3 needs |
   | 1. Stage 3a | Response style (ADR 0006 §3) | Smallest Stage 3 piece |
   | 2. Stage 3b — review in one session | G3 output convention, T10 classes, G4 residue check, G5 finding log (fed by T1), G9 coherence | Review works before workers depend on it |
   | 3. Stage 3c — lead and workers | T6–T9, T8 lead rules on herdr, T11 handoff with restart, T13 cost gate and lean profile | Built on herdr |
   | Separate track | G1 `ui-fidelity` — Figma side-panel experiment first | Own item (ADR 0007) |
   | Later | G6, G8, G10, T12 roles, T14 install guide | Need the task unit or more data |

   If step 0 delays style too long, T15, T1 and T2 go first and G7 / T3 run next to style.
2. Every item is code with tests and a `CHANGELOG.md` entry when it starts; this ADR is direction only.
3. Code, rule texts and templates from the source may be ported (author's approval, 2026-12-09); credit stays in this ADR.
4. Order, deliverables and implementation contracts for every step — `docs/stage-3-plan.md`.

## Open

1. Ask the source's author whether borrowing the ideas without the banner is fine; until then nothing from this ADR is released. **Closed 2026-12-09:** the author approved using everything from his harness; no banner condition.
2. Does `PostToolUse` accept `additionalContext` in our pinned Claude Code version (needed for T11 warnings after tool calls)? **Closed 2026-12-09:** yes — `af-core` tool hints already return it through the shared runtime (since 0.4.0).
3. Node hook start-up time (T5) — measured in WSL (daily) and on Windows (CI) before deciding on merged entry points; the check — `docs/stage-3-plan.md` §6.
4. T15: herdr integration script dependencies in WSL, labels and restart behaviour, stability over a working day. (T16 parts closed 2026-12-09: backup — restic with a daily timer; secrets — the folder.)
5. Default token thresholds for T11 against the 300k auto-compact window.
6. Which password managers to cover in T3.
7. One worktree location for herdr workers: herdr's `~/.herdr/worktrees/` (outside the repo) or the built-in `.claude/worktrees/` excluded via `.git/info/exclude` (vision, item 8); decided during setup (`docs/setup-wsl-herdr.md`, step 4). **Closed 2026-12-09:** herdr's `~/.herdr/worktrees/<repo>/<type>-<name>` — client repos stay untouched with nothing to exclude, herdr runs the workers, and the project registry matches by git remote, so `af-core` still finds the project. The guard (T3) and the lead rules (T8) use this location; `.claude/worktrees/` stays only for the built-in emergency fallback. Revisited only if the T15 checks fail.
8. Ask the source's author for the `sdd` plugin his role templates call (`sdd:debug`, `sdd:verify`) — likely his spec-driven chain (spec → plan → implementation → verify); it was not in the shared folder. Relevant to the workflow chain (vision, item 6) and T10; read and compared like this source once received. Asked together with open item 1. **Closed 2026-12-09** together with item 1.
9. ~~Strict or pragmatic lead (T8) — decided in Stage 3c from T13 data.~~ Decided 2026-12-10: strict — every request goes to a worker, read-only questions to a scout, cost measured instead of gated (ADR 0006, amended).
