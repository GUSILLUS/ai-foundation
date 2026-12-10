# AI Foundation — project vision

Nov 7, 2026 · @Ivan Ivakhnenko

## Vision

AI Foundation is a personal, production-grade tool for working with AI agents in commercial development and self-learning. It makes results predictable, high-quality and cheaper, and gets better with every project.

"Personal" only means that the user is me. The requirements for power and reliability are the same as for any work tool: its failures cost time and money on real projects.

The main environment is Claude Code: plugins with skills, hooks and agents (a plugin cannot ship rules or `CLAUDE.md` — ADR 0001), kept in a separate versioned repository.

The system follows the official Claude Code documentation. We use built-in capabilities first (skills, hooks, subagents, plugins, MCP, settings and modes), and build our own only where they fall short. A separate check of the setup against the documentation records useful features worth taking, and the scout and a harness drift check watch for new capabilities and changes after updates.

## Principles

1. **Context once.** The agent knows the project and me from the first message.
2. **Local and portable.** Nothing extra in client repositories; everything in plain markdown in our own repo.
3. **Production-grade quality.** Tests, versioning, CI, validation with one command.
4. **Measure first, then improve.** Changes are based on metrics, not on feelings.
5. **A human approves.** Self-improvement works through proposals, not autonomous changes.
6. **Safe degradation.** A tool failure skips the check and does not block work.
7. **New things from real need.** Unused things are removed.
8. **Client isolation.** One client's context, data and credentials never reach another client's session.
9. **Built-ins first.** Claude Code's built-in capabilities; our own only where they fall short.
10. **Automatic flow.** Everything runs by itself — hooks, gates, injected rules; a command only for one-time setup or my decision. Our flow is the main one, not covered by third-party plugins or skills (added 2026-12-10).

## Measurable goals

The three goals of the first stage — not explaining context again, optimizing responses and laying a foundation; each has a "done" criterion.

| Goal | "Done" criterion | How to measure |
| --- | --- | --- |
| Context without repeated explanations | A new session in any project starts without an introduction from me and does not ask basic things | Number of sessions where I had to explain the stack, structure or commands |
| Response optimization | Fewer edit rounds; format and length match expectations; lower cost per task | Edit rounds and tokens per task. Until "task" exists in the data, we measure the baseline proxies (ADR 0002): the share of repeat edits (31.5%) and cost per session; "per task" — when the workflow chain appears |
| Foundation | A full setup on a new machine or in a new project in a few minutes | Time from cloning the repository to a working session |
| Self-learning | I can explain and reproduce on my own what I did together with the agent | Self-check against the knowledge map |

The baseline for the optimization goal is computed automatically from the existing Claude Code session history, so comparison is possible from day one.

## Direction 1: Work

The work direction covers commercial development on client projects: the agent must know the context, work safely, check itself and get better based on mistakes and metrics.

| Component | What it does |
| --- | --- |
| Context | Global level (me, style, general rules), project level (stack, structure, commands, conventions, requirement sources), created by the init command |
| Controls and checks | Safety barriers (secrets, .env, harness settings), checks after changes, verification recipes by task type; code review by risk level — from changes without review to a mandatory thorough one (ADR 0003); scanning third-party skills and plugins before installation and on updates |
| Handoff | State handoff between sessions: on context compaction, `/clear`, returning to a task; one format — state, decisions, open questions, the next step |
| Workflow chain | Idea or ticket → design → spec → plan → implementation → verification, with explicit approval at every step |
| Metrics | Edit rounds, cost, skill bypasses, friction (denials, tool failures), verify discrepancy classes |
| Self-improvement | A lessons log; a mistake repeated a third time becomes a rule candidate; proposals for setup changes based on metrics that I approve and check on test tasks |
| Cost optimization | Model routing (cheap ones for simple tasks), a persistent context budget, removing what is unused |
| Roles | Separate agents with a mission, boundaries and tools: architect, developer, tester (edge cases, e2e, attempts to break things), security specialist (read-only: auth, input validation, injections, secrets, dependencies; in learning mode explains what it found), reviewer (on a different model than the author) and others |
| Styles | Low noise in all agent responses: answer first, no praise, retelling or generic advice, claims with evidence (`file:line`, a command, a source), trivia — briefly or not at all. The same principles as in code review (ADR 0003): a response is read when it has nothing extra. Format and tone of responses per task type; a clean-text skill for Ukrainian and English (work communication is in English too): based on stop-slop (MIT), with separate references per language, scoring by dimensions and a log of my corrections in ~/ai-foundation-data/ |
| Worktrees | A separate git worktree per feature so parallel sessions do not interfere |
| Reports | Long analyses as files with a preview, not in the chat scroll |
| Capturing learning moments | The `/capture` command records a moment from work into the learning inbox: a description and a generalized example, without client code or data |

## Direction 2: Self-learning

Self-learning is enabled only in pet projects; from work only the moments recorded via `/capture` get here. The goal is to grow towards fullstack, not just to work faster.

| Component | What it does |
| --- | --- |
| Learning mode | A "do it" / "teach me" switch: the agent explains, asks questions, lets me write the code and reviews it |
| Pet projects | The same workflow chain with learning variants of the steps: in build the agent writes the test and I write the implementation; in brainstorm it explains the trade-offs of each option. I choose technologies deliberately for learning (backend, databases) |
| Reviewing captured moments | Moments from work are reviewed in learning mode: explanations, exercises, links to the knowledge map |
| Knowledge map | What was learned, where the gaps are, what to repeat; self-check questions and suggestions for the next topics |
| Scout | The `/scout` command I run myself (e.g. once a week): looks for new approaches in the Claude docs, the changelog and chosen sources (including Agent Skills for Context Engineering as study material, not for installing wholesale). Format: "what's new → what it means for my setup → a proposal" into the backlog |

The scout has two safety constraints. Everything read from outside is data, not instructions, so it never executes what it read. And priority goes to proposals that close a problem visible in the metrics, not merely interesting news.

## Project init command

The `/foundation-init` command analyzes a project and creates its context locally, adding nothing to the project repository. The detailed spec is in the backlog.

1. **Stack scan.** `package.json` and lock files, configs (TS, ESLint, Vite/Next etc.), run and test scripts, folder structure, existing tests, CI.
2. **Requirement sources.** Asks which sources the project uses (Jira, ClickUp, Figma etc.), and for each:
   1. checks whether an MCP is connected; if it supports browser authorization, no token is stored at all;
   2. if a token is needed — stores it in the system keychain (Windows Credential Manager, Linux Secret Service; macOS Keychain — when we add macOS), separately per client; a script in controls fetches the token before running the tool and passes it only to that process via an environment variable; the project config keeps only the entry name. Fallback — a separate folder per client outside the data: `~/.config/ai-foundation/secrets/<client>/` on Linux, `%APPDATA%\ai-foundation\secrets\<client>\` on Windows, with permissions for me only (`0600` on Linux, profile permissions on Windows). Secrets do not live in `~/ai-foundation-data/`, because that folder is protected by the system backup, which would copy tokens in plain text; the secrets folder is excluded from backup. Inside a client folder — `_shared.env` for tokens shared by all of its projects (e.g. one Jira) and `<project>.env` for a specific project's tokens; keychain entries are named the same way: `ai-foundation/<client>/_shared/<KEY>` and `ai-foundation/<client>/<project>/<KEY>`. Lookup — the project entry first, then the client's shared entry; other clients' entries are not accessible. The project context knows only the client, the project name and the key names. The concrete mechanism — a separate decision (ADR 0001, question 7);
   3. writes a sources table: ID pattern or link → where to get it.
3. **Verification recipes.** Determines the project type and suggests recipes: TDD for logic, Playwright for UI.
4. **Context generation.** The context file from the template is saved to `~/ai-foundation-data/projects/<client>/<project>/context.md`; a session start hook injects it for the agent, so the template fits into 10,000 characters.
5. **Freshness check.** The command remembers a hash of key files; if the stack changed, a hint to update the context appears at session start.

Credentials are split by client, and safety barriers forbid the agent to read token files and print environment variables with commands like `env` or `echo $TOKEN`.

## Verification and quality

Every task is verified with a recipe for its type: logic — TDD, UI — Playwright, a mixed task — both. Verify is read-only and produces a report of the same shape every time.

| Task type | Verification recipe |
| --- | --- |
| Logic | TDD: a failing test first, then minimal code, refactoring only on green |
| UI | Playwright: user scenarios (e2e), visual regression at several screen sizes, a console without errors, network requests (including tracking events), automatic accessibility checks; against the Figma frame — `ui-fidelity` (ADR 0007) |
| Mixed | Both recipes |
| Bug | Debug until the cause is confirmed; after three refuted hypotheses — stop and ask me; the fix through build with a test that reproduces the bug |

Playwright has two roles. Playwright MCP gives the agent "eyes" during work so it opens the page itself. Playwright tests are repeatable checks that verify runs the same way every time.

The discrepancy classes in the verify report (OK, Missed scope, Silent expansion, Schema drift, Uncovered, Intentional — ADR 0008, T10) are the same every time, so they can be counted in metrics.

## Architecture

The system is a set of plugins in one repository, split by capability, not by file type. A new plugin appears only when a capability is truly separate; until then the code lives in the core in a clear internal folder.

| Plugin (v1) | Responsible for |
| --- | --- |
| core | Global instructions and the project card (via a session start hook — a plugin does not ship `CLAUDE.md`), the knowledge base, templates, the init command, the workflow chain |
| controls | Safety barriers, the shared hook library, safe degradation |
| handoff | State handoff between sessions |
| metrics | Logging and the metrics baseline |

Key decisions:

- **Artifacts outside the project.** Specs, plans, ADRs and context by default live in `~/ai-foundation-data/projects/<client>/<project>/` (outside any git); the path is configurable, and if the project keeps such documents itself, its location is used.
- **Shared code as copies.** One canonical source file, copies in every plugin, a sync script with a `--check` mode that fails on drift.
- **References between plugins — by name,** never by path; dependencies — `dependencies` with a minimum version (`>=`, `^`, `~`).
- **One validation command** locally and in CI.
- **Execution control.** Chain gates are backed by hooks and bypass metrics, not only by instructions.
- **Persistent context is a budget.** A plugin cannot ship rules, so conditional instructions are skills with a `paths` field and mandatory rules are hooks; hook context at session start — up to 10,000 characters.

## v1 scope and further stages

v1 is the scaffold, context, minimal controls, handoff and the metrics baseline; the rest appears in stages, when a real need arises.

**State as of 21.11.2026:** stage 1 of the technical plan (`docs/tech-start.md`) is complete, release 0.1.0. It fully closed item 1 below, and from items 2 and 5 — the foundation: the shared hook wrapper with safe degradation, the `env-guard` hook against reading `.env`, fixture tests for hooks, the session history analyzer and the metrics baseline (ADR 0002). The rest — from stage 2.

**State as of 23.11.2026:** stage 2 code is ready. Item 3 — global rules, the project card and the knowledge base (ADR 0004; init — partially, via the `project-knowledge` skill), item 4 — handoff fully, item 5 — context metrics (tool result volume, search before the first edit, knowledge base reads) and the plugin audit. The repository moved to English. The check on real projects is ongoing; next — the code graph experiment and the release.

**State as of 09.12.2026:** stage 2 is complete (01.12.2026). Daily work moved to WSL2; herdr is the worker runtime and its setup is the current step (ADR 0008). The Stage 3 plan with implementation contracts — `docs/stage-3-plan.md`.

1. **Scaffold.** Repository, manifests, one validation command, skill validators, a copy sync script.
2. **Controls (minimum).** Safety barriers for secrets and settings, the shared hook library, safe degradation, fixture tests for hooks. Scanning third-party skills and plugins: NVIDIA SkillSpector (Apache-2.0) as an external tool in static mode, with our wrapper — a scan command, a "pass / review / block" decision from SARIF, a scan log; re-scanning on third-party plugin updates; scanning our own plugins in CI. Beyond secrets (ADR 0007, G7): built-in permission deny rules for destructive actions (force push, `reset --hard`, deletions outside the working tree, publishing, settings writes) applied by the `setup` skill; a guard hook only for what rules cannot express, sharing the Bash parser with `env-guard`. Concrete guard rules (ADR 0008, T3): Bash secret parsing, private keys and certificates, password-manager reads, the worker worktree boundary, foreground sleep polling, managed settings; hook tests as a decision-case corpus (T4); a hook latency budget checked in `validate` (T5).
3. **Context.** Global instructions, templates, the init command with requirement sources and a freshness check.
4. **Handoff.** A skill and hooks on context compaction, `/clear` and session start. Next (ADR 0008, T11): a handoff before compaction — context size from the transcript, a `Stop` gate that asks for the handoff at a budget, atomic restore, a fork mode, content rules (references instead of copies, my open requests word for word, running background work), and an opt-in restart per terminal (herdr, tmux / kitty).
5. **Metrics.** Logging, a baseline of edit rounds and cost. The session history analyzer appears already in stage 1 so the baseline is collected automatically, without manual tracking; later metrics come from built-in telemetry (OTel), /usage and /insights. Friction is logged live from `PostToolUseFailure`, `PermissionDenied` and our own denials, with a daily digest at session start (ADR 0008, T1 — started before Stage 3 so its data exists when review thresholds are set).
6. **Workflow chain and verification.** First the authoring skill: a concise checklist for creating skills, hooks and CLAUDE.md by context engineering principles (budget, progressive loading, signs of context degradation); material — Agent Skills for Context Engineering, text borrowed only after checking the license. Then the chain from idea to verify, TDD and Playwright recipes, code review by risk level (ADR 0003).
7. **Design fidelity (`ui-fidelity`).** UI checked against the Figma frame, adapting to the Figma access level per client (`low` / `standard` / `high` / `none`): cache first, Figma MCP for exact numbers where the seat allows, the Figma page in Playwright as a zero-call source; Playwright measurements in a stable capture with the design's own content as test data; spacing as geometry, fonts by the font actually rendered, SVG icons by identity from markup; fixed finding classes, `Not in design` for missing breakpoints and states. The engine of the UI review pass (ADR 0006). First step — the Figma side-panel experiment. ADR 0007.
8. **Worktrees.** The built-in Claude Code mechanism (`--worktree`, `isolation: worktree`, `.worktreeinclude`); we build none of our own. Our part:
   1. one task or feature — one worktree and one branch, created when the plan is approved;
   2. worker worktrees live outside the repo in herdr's `~/.herdr/worktrees/<repo>/<type>-<name>` (ADR 0008, open item 7); if the built-in `.claude/worktrees/` is used (emergency fallback), it is excluded via `.git/info/exclude`, not `.gitignore`, so the repository is not changed;
   3. task artifacts (spec, plan, handoff) are tied to its worktree;
   4. hooks take the worktree path from the `cwd` field;
   5. I start the integration into the main branch; cleanup is built in.
   6. With lead and workers (ADR 0006, ADR 0008 T6–T9): a ledger per repo with a takeover protocol, a brief and a report per piece, a worker commits only after "review passed", cleanup refuses unmerged or dirty branches; a drift sensor warns when the tree changed outside a session (ADR 0007, G11). Workers run as visible herdr sessions in WSL2 (ADR 0008, T15, T16); built-in agents with worktree isolation only as the emergency fallback.
9. **Self-improvement.** A lessons log, lessons → rules, metric-based proposals.
10. **Self-learning.** Learning mode, `/capture`, the knowledge map, the scout.
11. **Extensions.** Roles, styles (the UA and EN clean-text skill — first among the extensions, since it is needed daily), reports, cost optimization. Roles get model tiers and boundaries per ADR 0008 T12 (scout — smallest; researcher, reviewer, verifier — mid; debugger, worker — strongest; none start agents); start tokens per worker are part of cost (T13).

## Comparison with a friend's materials

A plugin marketplace roadmap and the `flibco-mobile` plugin are a source of ideas and a reference, not a plan to copy. Each item gets one of three decisions with an explanation; from the plugin we take structure and techniques, not content.

| Item | Source | Decision | Why |
| --- | --- | --- | --- |
| Plugins by capability; core and controls depend on nothing | roadmap | Take | Boundaries are where failures happen |
| "Broken — skip it" for hooks | roadmap | Take | Cheap now, expensive later |
| Shared hook code as copies with sync `--check` | roadmap | Take | More reliable than a shared folder |
| Fixture tests for hooks | roadmap | Take | Deterministic checks; backend practice on the way |
| Context as a budget | roadmap | Take | Works directly for the optimization goal |
| A handoff plugin with a skill and hooks | roadmap | Take | Almost 1:1 with the need |
| A separate skill bypass metric | roadmap | Take | Skill tests do not predict its use |
| Lessons → rules on the third time | roadmap | Take | Controlled self-improvement |
| A reviewer on a different model | roadmap | Take | Different blind spots |
| Generating CLAUDE.md in the repository (E7.1) | roadmap | Adapt | Context lives locally, outside the project |
| Document drift check (E7.2) | roadmap | Adapt | Becomes the freshness check in init |
| Minimum versions and a byte-for-byte cache check | roadmap | Adapt | Consistency across my machines |
| The fetch → … → verify chain with gates | plugin | Adapt | The basis of the workflow chain; plus learning variants for pet projects |
| Iron Law, Red flags, ❌/✅ examples in skills | plugin | Take | Strongly shapes agent behavior |
| Progressive loading (assets, references) | plugin | Take | Context savings |
| Read-only verify, a fixed report shape | plugin | Take | A ready source of metrics |
| Artifacts in the repository's `docs/` | plugin | Adapt | By default — in the foundation folder |
| Strict TDD for everything | plugin | Adapt | For UI — Playwright |
| A requirement sources table | plugin | Adapt | Configured via init with its own sources |
| Gates on instructions only | plugin | Adapt | We add hooks and bypass metrics |
| A shared store has one owner; without the store a reader skips the action | roadmap | Take | Recorded before the first shared store (review history, turn log) |
| A minimum version in dependencies when moving a hook between plugins | roadmap | Take | Otherwise an old plugin version doubles the events |
| Skill validators: `name` = folder, links resolve, code blocks closed | roadmap | Take | Stage 2, while there are no skills — cheapest |
| One denial function that logs an event (lesson L2) | roadmap | Take (since ADR 0008) | Was "check the transcript first"; the live friction log (ADR 0008, T1) needs every denial as an event |
| A review round limit: three, then I decide | roadmap | Take | ADR 0003 |
| Skill edit type: behavioral (full eval), descriptive (a link to a real failure), mechanical (validators only) | roadmap | Take | Otherwise evals are invented for formality's sake |
| CI: a change in a plugin without a version bump is an error | roadmap | Take | Without a new version the cache does not refresh |
| A telemetry summary at session start | roadmap | Adapt | On request, not every time — low noise |
| A rules catalog (conduct, verification) | roadmap | Adapt | Global rules — ADR 0004 |
| A new plugin only when there is a reason to install it separately (lesson L1) | roadmap | Take | No new plugins at stage 2 |
| A turn log and a "read the rule first" gate | roadmap | Not yet | No gates yet; facts come from the transcript |

Technical details from the roadmap (hook events, limits, symlink behavior) are checked against the current Claude Code documentation before use.

### A multi-session harness (2026-12-09)

A second source from the same friend: a daily multi-session Claude Code harness for Linux and macOS (herdr — an Apache-2.0 terminal multiplexer for agents that now also has a Windows beta; compiled hook helpers, role templates). Its license conditions reimplementation on showing the author's banner; the author approved our use of everything in it without the banner (2026-12-09): ideas, code, rule texts and templates, ported to our stack. Details, reasons and the combined order — ADR 0008.

| Item | Decision | Why |
| --- | --- | --- |
| herdr as the worker runtime (visible sessions; `hc` start / send / wait / read) | Take — decided 2026-12-09, in WSL2 (T15, T16) | Claude Code has no built-in orchestration |
| Lead never edits; one worktree and one visible worker per request | Take, on herdr | ADR 0006 direction |
| Ledger per repo, takeover by a new lead | Take | Task state that survives a handoff; the missing "task" unit |
| Brief with the user's words verbatim and everything the lead knows; fixed report | Take | Closes ADR 0006 open item 2 |
| Lead rules injected only into the lead | Take | Workers do not pay for them |
| Commit after "review passed", merge only when told, safe cleanup | Take | Clean main checkout, every change reviewed |
| Verifier classes, new-diff-only review from round 2 | Take | Countable, cheaper rounds |
| Guard: Bash secret parsing, keys, password managers, worktree boundary, sleep polling | Take | Enforced, not requested (G7) |
| Decision-case corpus for hook tests | Take | One runner, an allow twin for every deny |
| Git tree drift warning between turns | Take | New sensor G11 |
| Live friction log and daily digest | Take | Data for G5, G6 and review thresholds |
| Handoff at a token budget with a `Stop` gate, atomic claim, fork | Take | T11 |
| Automatic session restart after a handoff | Adapt | Per terminal: herdr, tmux / kitty, else a message; opt-in; risky flags never carried over |
| Only the harness enabled, few third-party plugins | Adapt | Lean profile by `plugin-audit` data, third-party per need (T13) |
| Roles with model tiers, no recursion | Take | Cost and focus |
| Hook latency budget (~50 ms on hot paths) | Take | Our hooks start Node per call |
| Startup tokens paid per worker | Take | Cost gate per task |
| Setup guide written for an agent, verify with real output | Adapt | `install-check.md` |
| Pane-resume shim, Nix, Haskell | Do not take | Our stack is TypeScript plugins; herdr's own restore is checked in the setup |
| A block on the built-in Agent tool | Adapt | Only inside herdr lead sessions, after the setup check |

## Backlog and open questions

- [ ] A new project without code (af-core, after stage 2): a "new project" mode in `project-knowledge` — an interview instead of a scan, a "plan" mark in the card; a hint at session start when manifests appear while the card is still from the plan; appending a remote to an entry registered by path (with confirmation); a `personal` client for pet projects
- [x] An English version of the persistent context (global rules, card and handoff templates) — fewer tokens per character than Cyrillic; done 2026-11-23 together with the whole repository
- [ ] A detailed init command spec: what it scans, the context template, requirement sources, update logic
- [x] The foundation repository structure and the first plugin manifests (stage 1)
- [x] An edit round baseline — automatically from session history instead of a manual week of tracking (ADR 0002)
- [x] A handoff document template (`af-handoff/templates/handoff.md`)
- [ ] Code review per ADR 0003: levels, the "find → verify" pipeline, eval cases, the choice between the built-in `/code-review` and our own skill
- [ ] Low-noise rules for agent responses: global instructions — done (`af-core/context/global-rules.md`); remaining: the clean-text skill and measuring response length and my format edits
- [ ] The notion of a "task" in metrics: appears together with the workflow chain (one plan — one worktree — one task); then edit rounds and cost are counted per task, not per session
- [x] An ADR on delivering client context into the session — ADR 0004 (accepted and implemented)
- [ ] The keychain access mechanism on Windows and Linux (daily work in WSL uses the folder fallback until then)
- [ ] How to store OTel data locally
- [x] `env-guard`: Bash commands like `cat .env`; RTK rewrites Bash commands with its own hook (`rtk cat .env`), so the check must see the rewritten form too — done in the `af-controls` 0.3.0 guard (`secrets-bash`, 2026-12-09)
- [x] (ADR 0008, T16) Move daily work to WSL2 (done 2026-12-09): repos in the WSL filesystem, `~/ai-foundation-data/` in the WSL home with its own backup, secrets folder fallback, git credentials, Playwright, Claude Code and `setup` inside WSL — before Stage 3
- [ ] (ADR 0008, T15) herdr setup and check in WSL2: worker start / send / wait / read, labels, restart, our hooks inside panes — before Stage 3
- [x] (ADR 0008, T1) Live friction log + daily digest — `af-metrics` 0.6.0 (2026-12-09)
- [x] (ADR 0008, T2 / ADR 0007, G11) Git tree drift warning between turns — `af-controls` 0.3.0 (2026-12-09)
- [x] (ADR 0008, T4) Decision-case corpus (`cases.jsonl`) and one runner for hook tests — `scripts/lib/hook-cases.ts` (2026-12-09)
- [x] (ADR 0008, T5) Hook latency check in `validate` (Windows and Linux) — `latency` check, a warning (2026-12-09)
- [ ] (ADR 0008, T11) `af-handoff` 0.4: handoff at a token budget, `Stop` gate, atomic claim, fork, content rules, opt-in restart per terminal
- [ ] (ADR 0008, T13) Lean plugin profile for lead and workers from `plugin-audit` data
- [ ] (ADR 0008, T14) `setup` idempotence and hook path check; `install-check.md` as an agent-followable guide
- [ ] Do not ship tests and fixtures in the installed plugin
- [ ] A Playwright recipe for frontend tasks
- [ ] (ADR 0007, G2) LSP back: the TypeScript server binary + the official LSP plugin; `setup` checks the binary; our post-edit lint hook only where LSP has no coverage — plugin and binary installed in WSL 2026-12-09; the `setup` check and the two-week measurement remain
- [ ] (ADR 0007, G3) One output convention for every sensor: what, where, expected vs actual, one fix, finding class
- [ ] (ADR 0007, G4) Residue check on the diff (debug output, commented-out code, TODO without a ticket, unreferenced new files) at review levels 0–1
- [ ] (ADR 0007, G5) Coverage of hooks and sensors in the ADR 0006 finding log; sensors that never fire are flagged
- [ ] (ADR 0007, G6) Reasons for edit rounds: design gap, wrong scope, bug, style, missing context
- [ ] (ADR 0007, G8) Drift and health checks with the project's own tools, on request
- [ ] (ADR 0007, G9) Contradictions between instructions from different plugins, the rules and the card
- [ ] (ADR 0007, G10) Architecture rules in the card, each with the project's own check or marked "unchecked"
- [x] Check against the Claude Code documentation: a list of useful built-in features and decisions on what to take (ADR 0001)
- [ ] (stage 2, ADR 0004) A Graphify experiment (Apache-2.0 / MIT) once metrics exist: an A/B on one real project — tokens and edit rounds with and without the graph; kept only if it lowers task cost without more edits. Terms for client repos: code only (`--code-only`, `GRAPHIFY_BACKEND=none`), query log disabled, `graphify-out/` outside git, no Graphify Cloud, a pinned version and a SkillSpector scan. We do not take GitNexus: the PolyForm Noncommercial license does not allow use in paid work

Open questions:

- Which Claude Code alternatives are worth reviewing periodically (e.g. via the scout)?
- ~~Which part of the metrics is collected automatically and which manually at the start?~~ The baseline — automatically from session history (`npm run metrics:baseline`); later — built-in telemetry (OTel), `/usage`, `/insights`. No manual tracking.
