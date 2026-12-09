# Changelog

Format — [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), plugin versions — [semver](https://semver.org/). Each plugin is versioned separately; an entry names the plugin it concerns.

## [Unreleased]

### Added

- Guard (Stage 3 plan, step 0.6) — `af-controls` 0.3.0: one `guard` hook on `PreToolUse` for Read, Bash, Edit, Write, MultiEdit, NotebookEdit and Agent replaces `env-guard`. Rules: `secrets-file` (env files, SSH private keys, `*.pem/key/p12/pfx`, age keys, `~/.config/ai-foundation/secrets/`), `secrets-bash`, `secret-command` (password-manager reads from `guard.secretCommands`), `managed-config`, `worktree-scope`, `sleep-poll`, `hc-run`, `hc-send`, `agent-in-herdr` (opt-in through `guard.agentInHerdr`, default off: until lead and workers exist it would take subagents away with nothing in their place); reasons start with the rule id. One shell reader (heredocs dropped, segments, quotes, wrappers, `jq` filters and pattern-flag values skipped, `~` and `cwd` resolved). A decision-case corpus `tests/cases.jsonl` (76 cases, every deny with an allow twin) run by `scripts/lib/hook-cases.ts` with a sandboxed home and a stub `hc`; the `env-guard` fixtures became cases. `af-core` 0.7.0: `setup` also adds AI Foundation's `permissions.deny` rules (force push, hard reset, `git clean -f`, `git branch -D`, `npm publish`, `rm -rf` by absolute path, in `~` or above the working folder), keeping the user's own; the list lives in shared `managed-settings.ts`, which the guard reads to protect it. `af-metrics` 0.6.0: denial labels carry the guard rule (`af-controls/guard secrets-bash`); older `env-guard` reasons still parse; the plugin audit names the guard in its overlap note.

- Repository — hook latency check (Stage 3 plan, step 0.5): `validate` runs every `node` hook from every `hooks.json` five times on a synthetic input of its event, in a sandbox (temporary `HOME`, data folder and plugin data), and warns when the median is over budget — 50 ms for `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, 200 ms otherwise. Never an error. First measurement: on a local Linux file system every hook fits (slowest 51 ms, node start-up 14 ms); on a Windows drive mounted into Linux `git status` alone takes ~0.8 s, so keep repos on the Linux file system in WSL.

- `af-controls` 0.3.0 — git tree drift sensor (Stage 3 plan, step 0.4): a `drift` hook on `Stop` stores `{top, HEAD, porcelain status}` per session in the plugin data folder; on the next `UserPromptSubmit`, if the tree changed between turns, the agent gets "The git tree changed outside this session since your last turn. Re-read files before editing them." with `HEAD moved: a → b` and up to 20 changed paths (gone ones as `(reverted)`), once per change. In a worker worktree under `worktreeDir` with uncommitted changes `Stop` shows one line for the user per session. No repo, no snapshot or a git error — pass.

- `af-metrics` 0.6.0 — friction log (Stage 3 plan, step 0.3): `PostToolUseFailure` logs a `friction` event classed `interrupt` / `user` / `hook-deny` / `error` (our own hook denials are skipped, they are already logged), `PermissionDenied` logs class `permission`; a `SessionStart` digest once per day per machine — `last 24 h: N denials (…); N degraded; N tool failures (…)` — only when non-zero. `analyze-history.ts --events` writes a per-week, per-project summary of the log (`events-<date>.md`). No error text or tool input is stored. The data folder honours `AF_DATA_DIR` in all `af-metrics` scripts (shared `project-registry.ts`, now copied into `af-metrics` with the hook runtime and config).

- Shared hook runtime (Stage 3 plan, step 0.2) — `af-controls` 0.2.1, `af-core` 0.6.2, `af-handoff` 0.3.1: a `block` outcome for `Stop` / `SubagentStop`; every deny and degrade is appended to `~/ai-foundation-data/metrics/events.jsonl` (time, short session id, project label from the registry, plugin, hook, kind, rule, tool — no paths, no tool input; rotation at `events.maxBytes`); `once(session, key)` markers and `sweepState`; `herdrTerminal()`; `runTool()` / `hc()` that strip `HC_TERMINAL_ID` and `HC_SCOPE`. New shared `harness-config.ts` — `~/ai-foundation-data/config/harness.json` over shipped defaults (worktree dir, handoff thresholds, guard secret commands, latency budget, event log size); invalid values fall back to defaults. `project-registry.ts` is now copied into `af-controls` too. `env-guard` names its rule (`secrets-file`, `invalid-input`). Tests that run hooks as processes use a temporary data folder.
- ADR 0007 — harness gaps against current harness-engineering frameworks: sensors on client code, hard boundaries, a closed steering loop (G1–G10); the vision gets a "Design fidelity" scope item (`ui-fidelity`), G7 in Controls and G2–G10 in the backlog. Direction only, no code.
- ADR 0008 — takeaways from a friend's multi-session harness: live friction log and git tree drift sensor first; guard rules (Bash secret parsing, keys, password managers, worktree boundary), a decision-case corpus and a hook latency budget; ledger, briefs, reports, commit gate and verifier classes for Stage 3 lead and workers; proactive handoff with an opt-in restart per terminal for `af-handoff` 0.4; herdr as the worker runtime and WSL2 as the daily environment (decided); a lean plugin profile; roles with model tiers; one combined order for ADR 0006–0008. Amends ADR 0006 and ADR 0007 (new G11); vision, CLAUDE.md and the handoff updated. Direction only, no code.
- `docs/stage-3-plan.md` — the Stage 3 plan: order and deliverables, one config file, hook runtime extensions (`block` for `Stop`, event log, `once`, herdr detection), friction log, drift sensor, latency check, guard rules with one shell parser and a case corpus, lead and workers on herdr (roles, names, worker start, lead rules, ledger, briefs, takeover), cleanup, handoff with restart, known sharp edges. Daily work moved to WSL2 (2026-12-09); herdr setup is the current step. ADR 0008 open items 2 and 7 closed; ADR 0007 G2 step 1 done.
- Removed `docs/ai-foundation-handoff.md`: everything in it lives in `CLAUDE.md`, `docs/tech-start.md`, `docs/vision.md` and ADR 0008; the `/context` numbers moved to ADR 0004.
- `docs/setup-wsl-herdr.md` — a step-by-step checklist for moving daily work to WSL2 and setting up herdr (ADR 0008, T16, T15), with a results table.

### Fixed

- `af-controls` guard: an `hc` error object (`{"error":…}`) is no longer read as a terminal without a parent (a lead); the rule degrades instead. Checked against herdr-core 0.1.23.
- `af-controls` guard corpus: the two `worktree-scope` deny cases passed only on Windows — on Linux the sandbox home sits under `/tmp`, which the guard allows as scratch space. They now use a `worktreeDir` outside the temp folder.
- `af-core` 0.6.1: global rule 8 (language) — a bare slash command (`/af-core:setup`) has no words to take the language from, and the agent picked the language of the Ukrainian project card. Now: the language of the user's own words; with none — their previous message's language, otherwise English; never from the card, knowledge or tool output.

## [Stage 2] — 2026-12-01

Released: `af-core` 0.6.0, `af-handoff` 0.3.0, `af-controls` 0.2.0, `af-metrics` 0.5.0.

### Added

- `af-metrics` 0.5.0: MCP A/B comparison — `analyze-history.ts --compare-mcp <server> [--project <label>]`. Splits sessions by whether the server's tools were available (from `deferred_tools_delta` / `mcp_instructions_delta` attachments in the transcript, no manual log), excludes sessions where it was switched off mid-way and sessions without prompts, and compares medians: tokens, cost, tool calls, Read/Grep/Glob before the first edit, edit rounds, server calls. Verdict by ADR 0004 §7 — `keep` / `drop` / `not enough data` (under 4 sessions per arm). For the code graph experiment.
- `af-core` 0.6.0: `setup` skill and `scripts/setup.ts` — machine setup for the Claude Code user settings AI Foundation relies on: auto-compact window 300k (`env.CLAUDE_CODE_AUTO_COMPACT_WINDOW`; the 1M default compacts only near ~967k) and transcript retention ≥ 365 days (`cleanupPeriodDays`; the default deletes transcripts after 30 days). Check by default, `--apply` after the user confirms; a backup `settings.json.bak`; an invalid `settings.json` is never written. Only the managed keys are read and printed.
- Docs: ADR 0005 (third-party plugins after the first audit), ADR 0006 (Stage 3 direction: lead and worker sessions, automatic review with passes chosen from the diff, response style).

### Fixed

- `af-metrics` 0.4.1: `plugin-audit` sees LSP servers — from `.lsp.json`, `lspServers` in `plugin.json` and the marketplace entry (plugins with `strict: false` declare them only there, e.g. `typescript-lsp`). It checks whether the server command resolves (PATH or the plugin folder; only the base name is printed) and counts calls of the built-in `LSP` tool. A missing server binary — "remove" (the plugin does nothing); a pure-LSP plugin with no `LSP` calls — "review" (passive diagnostics are not visible in transcripts). Before, such plugins showed as "no components found".

### Changed

- `af-core` 0.5.0, `af-handoff` 0.3.0, `af-controls` 0.2.0, `af-metrics` 0.4.0: everything the model or the user sees is in English — global rules (plus rule 8: reply in the user's language, code and commits in English), card and handoff templates, skills and their references, eval prompts, hook and script messages, snapshot headings, report texts. `plugin-audit` verdicts are `keep / review / remove`. Behavior is unchanged; inflection-aware hint matching still supports Ukrainian aliases. Existing cards and knowledge records are not touched; `index` regenerates `_topic.md`, `_index.md` and the card's Knowledge section in English.
- Repository: the `names` check reads only the local list `~/ai-foundation-data/private-names.txt`; `.private-names.json`, the HMAC key, `names:update` and the `AF_NAMES_KEY` CI secret are removed. Without the list the check is skipped, including in CI.

### Added (plugins)

- `af-metrics` 0.3.0: `plugin-audit` skill and `scripts/plugin-audit.ts` script (`npm run metrics:audit`) — an audit of installed plugins, personal skills, agents and commands, and MCP servers. Usage from transcripts (skills, subagents, slash commands, MCP calls and errors, our hooks' denials), estimated characters at start (listing descriptions + MCP instructions from transcripts; exact — `/context`), conflicts with our rules (SessionStart/UserPromptSubmit hooks next to af-core, PreToolUse on Read/Edit/Write next to env-guard, subagent mentions, duplicate skill names). A verdict with numbers; "remove" only for a window ≥ 14 days and never for our `af-*`. Window — 30 days, `--days`, `--since`, `--all`. MCP `env` and header values and project paths from `~/.claude.json` are never printed. The script removes nothing; the skill asks about each item separately. Eval cases: confirmation before removal and a question the skill must not fire on.
- `af-handoff` 0.2.0: automatic session snapshots from the transcript, no model — `PreCompact` and `SessionEnd` (`clear`) save recent requests, tasks, changed and read files, knowledge records read, candidates and the last reply (up to 4,000 characters) to `~/ai-foundation-data/projects/<client>/<project>/handoff/` (unregistered folders — separately, in `unregistered/`). `SessionStart`: after compaction returns this session's snapshot, after `/clear` — only a pointer to a fresh snapshot, on a fresh start — to a manual handoff from the last week. The `handoff` skill writes a manual handoff from the template; it agrees the next step and open questions with the user before writing (eval case `01-handoff-asks`). The last 20 automatic snapshots are kept.
- `af-core` 0.4.1: project identification moved to the shared `shared/project-registry.ts` (copies in `af-core` and `af-handoff`); behavior unchanged.
- `af-metrics` 0.2.0: tool result volume in characters (by tool); Read/Grep/Glob before the first edit — average per session with edits; knowledge base reads (`project: …` / `client: …`, without names). Metrics for checking ADR 0004 (item 9).
- `af-core` 0.4.0: hints at knowledge records without a model — `UserPromptSubmit` by names and `aliases` (inflection-aware: "деплою" ~ "деплой"), `PostToolUse` for Read/Edit/Write when a file is under a project record's `paths`. At most three records; what was already hinted or read in the session is not repeated; `/clear` and compaction reset the state (`CLAUDE_PLUGIN_DATA`). A `Stop` hook reminds the user in one line about new candidates in `_inbox/`; small edits made without asking are logged in `knowledge/_changes.md`.
- `af-controls` 0.1.3: updated copy of the shared hook wrapper (context for `PostToolUse` too, a line for the user for any event); `env-guard` behavior unchanged.
- `af-core` 0.3.0: `project-knowledge` skill — project registration (by git remote, never overwrites existing entries in `projects.json`), a card from the template, knowledge records with sources, a stale record check and moving notes from auto memory via `_inbox/` candidates; everything with the user's approval. The `scripts/knowledge.ts` script (`where`, `register`, `index`, `stale`) generates `_topic.md`, `_index.md` and the card's Knowledge section. Eval cases: recording knowledge and a question the skill must not fire on.
- `af-core` 0.2.0: SessionStart hook — global rules (`context/global-rules.md`) and the project card from `~/ai-foundation-data/projects/<client>/<project>/context.md`; the project is identified by the `projects.json` registry (git remote, worktree, fallback — path); degradation without blocking. Card template — `templates/context.md`.
- Shared hook wrapper: a `context` result (additionalContext for SessionStart and UserPromptSubmit + a line for the user); a copy now in `af-core` too.

### Changed

- `af-controls` 0.1.2: the hook name in the denial reason is no longer duplicated — checked in a live session.
- `af-controls` 0.1.1: a hook denial reason starts with its name (`[af-controls/env-guard] …`) — the history analyzer sees which barrier denied (lesson L2 of a friend's roadmap).
- `af-metrics` 0.1.1: hook denials are told apart by our hook's name (`hook / hook:PreToolUse / af-controls/env-guard`); third-party hook denials — as before, `hook / hook:PreToolUse`.

### Added

- Repository: `skills` check — `name` matches the folder, links to skill files exist, code blocks are closed.
- Repository: `budget` check — global rules and the project card template fit the SessionStart budget (warning).
- Repository: `versions` check — a changed plugin (except `tests/`, `evals/`, `README.md`) needs a new version; base — `--base` in CI or the branch upstream locally.
- Repository: `names` check — client and project names never reach the public repo (since 2026-11-23 against a local list only, see above); `pre-push` git hook (`npm run hooks:install`).

## [0.1.0] — 2026-11-20

The first release of all four plugins (`af-core`, `af-controls`, `af-handoff`, `af-metrics` — 0.1.0). Stage 1 "scaffold" is complete.

### Added

- Repository scaffold: the `ai-foundation` marketplace, empty plugins `af-core`, `af-controls`, `af-handoff`, `af-metrics` (all 0.1.0).
- `npm run validate`: our own manifest, skill and hook checks, `claude plugin validate --strict` for the marketplace and each plugin, `tsc --noEmit`, a secret scanner, tests; `npm test`.
- Shared code: `shared/` + the `shared/sync.json` map, copies in `plugins/<plugin>/lib/shared/`; `npm run sync` and `--check` (catches changed, missing and extra copies).
- `shared/hook-runtime.ts`: hook wrapper — safe degradation (exit 0 and a message), blocking only via a JSON decision, hook input is never printed.
- **af-controls:** `env-guard` hook (PreToolUse) blocks reading and editing `.env`, `.env.*`, `*.env`, `.envrc`; allows `.env.example`/`.sample`/`.template`/`.dist`.
- CI (GitHub Actions): `npm run validate` on Ubuntu and Windows with Node 22.18 and 24, Claude Code — the pinned version from `package.json`; a weekly non-blocking run on Claude Code `@latest`.
- `validate`: allow-list fixture check — only `<fixture>` placeholders, paths under `/fixtures/`, short tokens; e-mails, real paths and free text are errors.
- **af-metrics:** session history analyzer, `--inventory` mode (`npm run metrics:inventory`): a description of transcripts in aggregates — record types, keys without values, enums, versions, file layout; no texts, paths or project names.
- **af-metrics:** metrics mode (`npm run metrics:baseline`): sessions, human and other prompts, responses and tokens by model, cost, active time, tools (MCP by server), skills, subagents, tool, API and hook errors, denials with a reason, compactions, turns and edit rounds; breakdowns by week, project and entry point; `--since`, `--anonymize`. Report — `baseline-<date>.json` and `.md` in `~/ai-foundation-data/metrics/`.
