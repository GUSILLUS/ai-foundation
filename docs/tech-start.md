# AI Foundation — tech start

Nov 8, 2026 · @Ivan Ivakhnenko · updated 09.12.2026: stages 1 and 2 complete; Stage 3 plan in `docs/stage-3-plan.md`

## Purpose

This document answers "how exactly do we start": decisions before the first line of code, repository structure, development environment, checks and the readiness criteria of the stages. The vision ("what and why") is a separate document, `docs/vision.md`; the short persistent context for the agent is `CLAUDE.md`.

Once the repository exists, the repo is the main source of truth: decision changes are recorded in `docs/decisions/`, not here.

## Decisions before the first line of code

These decisions are the most expensive to redo after the start. All decisions are accepted; changing any of them — a new ADR in `docs/decisions/`.

| Decision | Proposal | Why | Status |
| --- | --- | --- | --- |
| Environment | Claude Code | No alternatives yet; reviewed periodically via the scout | Accepted |
| Hook and script language | TypeScript on Node without a build step (modern Node runs .ts directly); bash only as a thin wrapper if needed | Types and tests without jq, cross-platform, and Node backend practice on the way. The cost — slightly slower process start than bash. Only "erasable" TS syntax (no enum or namespace); minimum — Node 22.18 (from it `.ts` runs without a flag or warnings; ADR 0001); CI checks Node 22 and 24 | Accepted |
| Tests | Node's built-in test runner (`node --test`) | No dependencies and runs .ts directly; enough for hook fixtures. If mocks or snapshots are needed — Vitest (Jest-compatible API, native TS); not Jest, since it needs a separate TS transform | Accepted |
| Repository | One marketplace repository, plugins split by capability | One place for everything, installation on a new machine with one command | Accepted |
| Shared code | A canonical file + copies in plugins + sync `--check` | A plugin works on its own; the check catches drift | Accepted |
| Client data | `projects/` with contexts, specs and handoffs — in a separate folder ~/ai-foundation-data/ outside any git; protection from loss — a backup (in WSL since 2026-12-09: restic to a `D:` folder with a daily timer; not `.gitignore` and not a separate repo); no secrets here — they are separate, see the "Secrets" row | The plugin repo may be public or in a portfolio, and client data must not get there | Accepted |
| Names | Plugins with the `af-` prefix (`af-core`, `af-controls`…), skills and commands — kebab-case | No conflicts with third-party plugins, easy to search | Accepted |
| Versioning | Semver only in each plugin's `plugin.json`, `CHANGELOG.md`, tags via `claude plugin tag`; dependencies — `dependencies` with a minimum version (`>=`, `^`, `~`) | Consistency across machines and a clear change history | Accepted |
| Secrets | The system keychain, separately per client; fallback — a folder per client outside the data: `~/.config/ai-foundation/secrets/<client>/` (Linux), `%APPDATA%\ai-foundation\secrets\<client>\` (Windows), owner-only permissions, excluded from backup. Inside: `_shared.env` (shared by the client's projects) and `<project>.env`; lookup — project, then shared | Client isolation (principle 8); data in `~/ai-foundation-data/` goes into the system backup, so secrets do not belong there | Accepted |
| Delivery to machines | Installing plugins from our own git marketplace: `claude plugin marketplace add GUSILLUS/ai-foundation` + `claude plugin install af-<…>@ai-foundation`; auto-update enabled manually on my machines | The standard Claude Code mechanism (ADR 0001, item 3) | Accepted |
| Claude Code version | Machines — ≥ 2.1.321; CI — exactly the version from `package.json`, plus a non-blocking job on `@latest` | Reproducible CI and deliberate version bumps (ADR 0001, "Consequences", item 4) | Accepted |
| License | MIT | A public repository for the portfolio; no client data in it | Accepted |
| Language | Everything in the repository is English (since 2026-11-23); the agent replies in the user's language | Fewer tokens in persistent context, a shareable library | Accepted |

## Repository structure

The plugin repository holds only the system's code, templates and documentation; client data lives separately.

```
ai-foundation/
├── .claude-plugin/
│   └── marketplace.json        # plugin catalog (the ai-foundation marketplace)
├── .github/workflows/ci.yml    # validate on Ubuntu and Windows, Node 22.18 and 24
├── plugins/
│   ├── af-core/                # project context and knowledge base (ADR 0004)
│   │   ├── hooks/              # session-start, prompt-hints, tool-hints, inbox-reminder
│   │   ├── lib/                # session-context, knowledge, hints, inbox; lib/shared/ — copies
│   │   ├── context/global-rules.md  # global rules (SessionStart)
│   │   ├── templates/context.md     # project card template
│   │   ├── skills/project-knowledge/ # registration, card, knowledge records, verification
│   │   ├── scripts/knowledge.ts     # where, register, index, stale
│   │   ├── evals/              # claude plugin eval scenarios
│   │   └── tests/
│   ├── af-controls/            # safety barriers
│   │   ├── .claude-plugin/plugin.json
│   │   ├── hooks/hooks.json    # hook registration (exec form)
│   │   ├── hooks/env-guard.ts  # hook entry points
│   │   ├── lib/env-guard.ts    # the logic we test
│   │   ├── lib/shared/         # copies from shared/ (npm run sync), do not edit
│   │   └── tests/              # tests and synthetic fixtures
│   ├── af-handoff/             # session snapshots and manual handoff
│   │   ├── hooks/              # pre-compact, session-end (clear), session-start
│   │   ├── lib/snapshot.ts     # a snapshot from the transcript without a model
│   │   ├── skills/handoff/     # manual handoff from a template
│   │   ├── templates/handoff.md
│   │   ├── scripts/handoff.ts  # where, snapshot
│   │   └── tests/
│   └── af-metrics/             # session history analyzer, plugin audit
│       ├── scripts/analyze-history.ts
│       ├── scripts/plugin-audit.ts
│       ├── skills/plugin-audit/  # plugin, skill and MCP audit with a verdict
│       ├── lib/                # transcripts, inventory, metrics, report, audit*
│       ├── evals/
│       └── tests/
├── shared/                     # hook-runtime.ts, project-registry.ts + sync.json (copy map)
├── .githooks/pre-push          # names check in new commits (npm run hooks:install)
├── scripts/
│   ├── validate.ts             # npm run validate
│   ├── checks/                 # individual validate checks
│   ├── sync-shared.ts          # npm run sync / --check
│   ├── test.ts                 # npm test
│   ├── lib/                    # shared script utilities
│   └── tests/                  # validator and sync tests
├── docs/
│   ├── vision.md
│   ├── tech-start.md
│   ├── install-check.md        # checking installation from the marketplace + log
│   ├── setup-wsl-herdr.md      # machine setup (WSL2, herdr) + results
│   ├── stage-3-plan.md         # Stage 3 order, deliverables, implementation contracts
│   └── decisions/              # ADRs: one decision — one file
├── CLAUDE.md                   # persistent context for the agent
├── CHANGELOG.md
├── LICENSE                     # MIT
├── package.json                # engines, config.claudeCodeVersion, scripts
└── tsconfig.json               # erasableSyntaxOnly, verbatimModuleSyntax

~/ai-foundation-data/           # outside any git, on every machine
├── projects.json               # registry: git remote or path → client and project
├── private-names.txt           # client and project names for the names check
├── projects/<client>/
│   ├── _shared/knowledge/      # knowledge shared by the client's projects
│   └── <project>/
│       ├── context.md          # project card (SessionStart)
│       ├── knowledge/          # knowledge tree: _index.md, _topic.md, records, _inbox/, _changes.md
│       └── handoff/            # automatic snapshots and manual handoffs
├── unregistered/<folder>/handoff/ # snapshots of unregistered folders
└── metrics/                    # inventory-<date>.json, baseline-<date>.md/.json, plugin-audit-<date>.md/.json
```

The structure was checked against the Claude Code documentation (ADR 0001); the scaffold — stage 1, context and handoff — stage 2.

## Development environment

Plugins are developed on a local copy of the repository, and Claude Code picks them up without reinstalling after every change.

- **Tools:** Node ≥ 22.18 (runs `.ts` directly), git, Claude Code ≥ 2.1.321.
- **Local loading:** `claude --plugin-dir ./plugins` loads all repository plugins for one session; after hook or agent changes — `/reload-plugins`.
- **Sandbox:** a separate test project without client data for manually checking hooks and skills.
- **Daily environment (since 2026-12-09):** WSL2 — Claude Code, herdr, git and repos inside the WSL filesystem; `~/ai-foundation-data/` in the WSL home with its own backup (restic to a `D:` folder, daily timer); secrets in the per-client folder. The plugins still support native Windows and Linux, and CI keeps both. Details — ADR 0008, T15 and T16; Stage 3 plan — `docs/stage-3-plan.md`.
- **Working copies:** client projects run on the version from the git marketplace (`claude plugin marketplace add GUSILLUS/ai-foundation`), not on the local copy: a marketplace from a local folder loads the working files in place and ignores versions. The installation check procedure — `docs/install-check.md`.

## Validation command and CI

One command, `npm run validate`, runs everything, and the same command runs in CI on every push.

| Check (`id`) | What it catches |
| --- | --- |
| Manifests (`manifests`) | Invalid JSON, semver, name = folder, the `af-` prefix, marketplace entries ↔ folders, version only in `plugin.json`, forward slashes, dependencies by name with an existing minimum version; `af-core` and `af-controls` without dependencies |
| Skills (`skills`) | Frontmatter, `description` + `when_to_use` ≤ 1,536 characters, `SKILL.md` ≤ 500 lines, `name` matches the folder; in all of a skill's `.md` files — closed code blocks and links to existing files (markdown links and `references/…`, `scripts/…` paths in backticks; examples in code blocks are not checked) |
| Hooks (`hooks`) | Exec form only (`node` + `args`), an explicit `timeout` ≤ 60 s, the hook file exists inside the plugin |
| Claude Code (`claude`) | `claude plugin validate --strict` for the marketplace and each plugin; the CLI version is not below the pinned one |
| Types (`typecheck`) | `tsc --noEmit`, including the ban on non-erasable syntax |
| Shared code (`sync`) | Copies match `shared/`; no missing or extra copies |
| Secrets (`secrets`) | Tokens, keys, `.env`; the report has only the file, line and type |
| Versions (`versions`) | A changed plugin (except `tests/`, `evals/`, `README.md`) has a higher version than the base: `--base` in CI, the branch upstream locally |
| Budget (`budget`) | Global rules ≤ 2,000 and the card template ≤ 6,000 characters, ≤ 10,000 in total (the SessionStart limit); exceeding it — a warning |
| Names (`names`) | Client and project names in files, paths and (with `--commits`) commit messages, against the local list `~/ai-foundation-data/private-names.txt`; nothing about the list is in the repo. Without the list — skipped (CI has none). The report has only the file and line. The `pre-push` hook (`npm run hooks:install`) checks new commits before a push |
| Fixtures (`fixtures`) | Synthetic data only: an allow-list of values, no e-mails, real paths or free text |
| Tests (`tests`) | `node --test` for scripts and plugins |

CI — GitHub Actions with an `ubuntu-latest` + `windows-latest` matrix and Node 22 + 24; Claude Code — the pinned version from `package.json`. A separate non-blocking job checks `@latest` once a week. macOS is added when OS-dependent parts appear (e.g. the keychain).

## How we test hooks and skills

Hooks are tested deterministically on fixtures, skills with scenarios, and real skill usage is measured separately, since a passing test does not mean the agent calls the skill.

- **Hooks.** Every hook takes JSON input and returns a decision. A test feeds recorded input (a fixture) and checks the output and the exit code. Mandatory cases: the normal path, blocking, broken or empty input (the hook degrades instead of crashing).
- **Skills.** For each skill — scenarios in the built-in `claude plugin eval` format (`evals/` in the plugin): a request, a `tool_used: Skill` grader (the skill was really called) and a result grader; compared with a run without the plugin. Runs cost tokens, so they are run deliberately, not on every push.
- **Bypasses.** How many times a skill was actually called — from the history analyzer (`af-metrics`), later from OTel (`skill.name`) and `/usage`. Stage 1 baseline: 31 skill calls per 560 prompts.
- **Setup regression.** A set of test tasks with a known good result; run after changes to skills, roles or instructions.

## Stage 1: scaffold — readiness criteria

**Status: completed 2026-11-20** (release 0.1.0 of all four plugins).

Stage 1 is complete when an empty but correct scaffold installs on a new machine and passes all checks. No functionality yet — only the foundation it will sit on.

- [x] The open decisions above are confirmed or changed
- [x] The repository is created with the structure above; `projects/` is outside it
- [x] The marketplace and four empty plugins (`af-core`, `af-controls`, `af-handoff`, `af-metrics`) with valid manifests
- [x] `npm run validate` works locally and in CI and fails on a deliberately broken manifest (CI green on Ubuntu and Windows, Node 22.18 and 24 — 2026-11-20; test `scripts/tests/validate.test.ts`)
- [x] `sync-shared --check` fails on a deliberately changed copy (test `scripts/tests/sync-shared.test.ts`)
- [x] One test hook with fixture tests, including degradation on broken input (`af-controls/env-guard`; manual check in a session on Windows — 2026-11-20)
- [x] Plugins install from the marketplace on another machine or in a clean profile (`docs/install-check.md`)
- [x] Checks pass on Windows and Linux; plugins install on both (CI + `docs/install-check.md`, 2026-11-20)
- [x] `CLAUDE.md`, `docs/vision.md`, `docs/tech-start.md` are in the repo; the first decision is recorded in `docs/decisions/`
- [x] The documentation check below is done (`docs/decisions/0001-claude-code-facts.md`)
- [x] Session history analyzer (`af-metrics`, read-only): a baseline from the existing Claude Code transcripts — sessions, messages, tokens and cost, tool calls, errors, denied actions, an approximate estimate of edit rounds; the result in aggregates only in `~/ai-foundation-data/metrics/`, without client code (`npm run metrics:baseline`; baseline — ADR 0002, 2026-11-20)

## Stage 2: context once — readiness criteria

**Status:** plan approved 2026-11-21; ADR 0004 accepted 2026-11-21. Stage code ready 2026-11-23 (`af-core` 0.4.1, `af-controls` 0.1.3, `af-handoff` 0.2.0, `af-metrics` 0.2.0); the plugin audit added 2026-11-23 (`af-metrics` 0.3.0); English translation of all plugins 2026-11-23 (`af-core` 0.5.0, `af-handoff` 0.3.0, `af-controls` 0.2.0, `af-metrics` 0.4.0). The plugin audit (ADR 0005), machine setup (`af-core` 0.6.0) and the MCP A/B tool (`af-metrics` 0.5.0) — 2026-12-01. **Completed 2026-12-01** (release: `af-core` 0.6.0, `af-handoff` 0.3.0, `af-controls` 0.2.0, `af-metrics` 0.5.0); the code graph A/B continues after the release.

Stage 2 is complete when a new session in two current commercial projects of one client knows the project without an introduction from me, and after context compaction or `/clear` continues from the same place. Order: context → handoff. The workflow chain, code review (ADR 0003) and worktrees — stage 3.

Checks (cheap, from the experience of a friend's roadmap):

- [x] Client and project names never reach the public repo: the `names` check in validate, the `pre-push` hook for commit messages (2026-11-21; since 2026-11-23 — against the local list only, nothing in the repo or CI)
- [x] Skill check: `name` matches the folder name, links to skill files exist, code blocks are closed; each with a failing test on a broken example
- [x] A validate warning: global rules + the card template do not fit the SessionStart budget (the `budget` check)
- [x] A hook denial is visible in the transcript: `permissionDecision.source = hook`, `reasonCode = hook:PreToolUse` — separate from the classifier, but without the hook name. Now `processHook` writes the name into the reason (`[af-controls/env-guard] …`), and `af-metrics` recognizes it. In a live session (2026-11-21) the reason with the hook name is visible to the agent in the Read result; `af-metrics` on a real transcript counts it as `hook / hook:PreToolUse / af-controls/env-guard`
- [x] CI: a change in a plugin without a version bump is an error (the `versions` check)

Context (ADR 0004):

- [x] ADR 0004 approved (2026-11-21)
- [x] `af-core`: SessionStart hook — project identification by the registry, global rules + card, degradation; tests on synthetic fixtures (normal path, unknown project, no registry, broken input, card over the limit) — `af-core` 0.2.0
- [x] `af-core`: global rules (ADR 0004, item 8) — `context/global-rules.md`
- [x] `af-core`: knowledge tree — `_topic.md` and `_index.md` are generated from record frontmatter (`scripts/knowledge.ts index`), record field check; tests on synthetic data
- [x] `af-core`: `project-knowledge` skill (0.3.0; eval cases written, the run — after the first work on a real project) — register a project in `projects.json` (git remote, client, project; no longer done by hand — later part of `/foundation-init`), create a card, add or update a record, check freshness (including moving notes from auto memory); eval cases
- [x] `af-core`: hints — `UserPromptSubmit` by names and `aliases`, a hint when working with files under a record's `paths`; tests on synthetic data (`af-core` 0.4.0). In live sessions `PostToolUse` `additionalContext` is accepted: 5 hints in a real project's transcripts, 2026-11-23…26
- [x] `af-core`: candidates in `_inbox/` during a session, batch approval, automatic updates only for small confirmed changes with the `_changes.md` log (rules — in the skill); a `Stop` reminder only about new candidates (`af-core` 0.4.0)
- [x] `af-metrics`: tool result volume in characters, Read/Grep/Glob before the first edit, knowledge record reads (`af-metrics` 0.2.0). Accepted and rejected candidates — from the `_changes.md` log and `_inbox/`, once there are enough of them
- [ ] Code graph experiment on one project (terms — ADR 0004, item 7); the decision recorded. Carried over after the release (decision 2026-12-01): Codebase-Memory set up on one project, the comparison — `analyze-history.ts --compare-mcp` (`af-metrics` 0.5.0); keep/drop once each arm has 4+ sessions
- [x] `af-metrics`: `plugin-audit` skill — usage of installed plugins, personal skills and MCP from transcripts, an estimate of the cost at start (exact — `/context`), conflicts with our rules, a verdict with numbers; removal only after confirming each item (`af-metrics` 0.3.0, 2026-11-23). Approved within stage 2 as the tool for assessing third-party plugins' contribution (superpowers)
- [x] The first audit with `--all` and `/context`; the decision on third-party plugins recorded (ADR 0005, 2026-12-01)

Handoff:

- [x] Handoff template: state, decisions, open questions, the next step, what was already studied (files and knowledge records) and unapproved knowledge candidates — `af-handoff/templates/handoff.md`
- [x] `af-handoff`: `handoff` skill, PreCompact and SessionEnd (`clear`) hooks save a snapshot to `~/ai-foundation-data/projects/<client>/<project>/handoff/`; SessionStart after compaction returns the snapshot, after `/clear` and on a fresh start — only a pointer to it (`/clear` stays `/clear`); tests on synthetic data (`af-handoff` 0.2.0). SessionEnd on a large transcript (65 MB, 3 compactions) — the `/clear` snapshot is written, 2026-11-26. PreCompact on a real `/compact` — confirmed 2026-11-23 (a snapshot appeared in the project's handoff folder)

Verification and release:

- [x] Cards and the first knowledge records for both projects (names — only in `~/ai-foundation-data/`, not in the repo); two weeks of work; comparison with the baseline (ADR 0004, item 9) — about 1.5 weeks of real work, baseline report 2026-12-01 in `~/ai-foundation-data/metrics/` (thin on this machine: 12 sessions); auto-compaction at the 300k window confirmed 2026-12-01
- [x] `npm run validate` green on Windows and Linux; release of the changed plugins (tags 2026-12-01; CI after push)

## Stage 3: lead and workers on herdr — readiness criteria

In `docs/stage-3-plan.md` §1 (the "Done when" column); decisions — ADR 0006, ADR 0007, ADR 0008.

## Check against the Claude Code documentation

These facts were first taken from a friend's experience or general knowledge, so before stage 1 started each was checked against the official documentation. When we bump `config.claudeCodeVersion`, we review the Claude Code changelog and repeat the check for the ADR 0001 items the changes concern. The signal that it is time to bump the version is a failure of the weekly CI job on `@latest`.

Done: all items checked, the result — `docs/decisions/0001-claude-code-facts.md`.

- [x] Format and paths of `marketplace.json` and `plugin.json`, required fields
- [x] How to load a plugin from a local folder for development
- [x] How plugins install and update from a git marketplace; whether there is a built-in plugin validation command
- [x] The list of hook events (session start, context compaction, `/clear`, before and after a tool call, stop) and their input and output format
- [x] How a session start hook adds context for the agent
- [x] How a hook blocks an action and how it reports the reason
- [x] Skill format: frontmatter, description limits, how progressive loading works
- [x] Subagents: role definition, model choice, tool restrictions
- [x] Rules with `paths:` globs and how they load
- [x] git worktree support in Claude Code
- [x] Where and in what format Claude Code stores session transcripts; which fields hold tokens, tool calls and errors
- [x] Claude Code's built-in telemetry (OpenTelemetry): what metrics it exports and whether it can replace part of the analyzer
- [x] What on this list is already solved by built-in features, so we do not build our own
