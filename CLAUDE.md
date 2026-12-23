# CLAUDE.md — AI Foundation

## Project

AI Foundation is a set of Claude Code plugins for my commercial development and self-learning. The tool is personal but production-grade: its failures cost time and money on real projects.

## Principles

1. Context once: the agent knows the project from the first message.
2. Nothing extra in client repositories; client data lives outside this repo.
3. Production-grade quality: tests, versioning, CI.
4. Measure first, then improve.
5. Self-improvement only through proposals I approve.
6. Safe degradation: a failing hook skips its check and does not block work.
7. New things only from real need; unused things are removed.
8. Client isolation: one client's data and credentials never reach another client's session.
9. Claude Code built-ins first; our own only where they fall short.
10. Automatic flow: our logic runs through hooks, gates and injected rules, not commands someone must remember; a command only for one-time setup or a decision that is mine. Our flow is the main one — no third-party plugin or skill covers it.

## Architecture rules

- Plugins are split by capability: `af-core`, `af-controls`, `af-handoff`, `af-metrics`. A new plugin only when a capability is truly separate.
- Core and controls depend on nothing. Dependencies — `dependencies` by name with a semver range, never by path.
- Plugin components live at the plugin root, not in `.claude-plugin/`. A plugin ships no `CLAUDE.md` and no rules; no `bin/` folder; no state in `${CLAUDE_PLUGIN_ROOT}`.
- Shared code: canonical source in `shared/`, copies in plugins, `sync-shared --check` must pass. Files outside the plugin folder do not reach the cache; no symlinks.
- Hooks and scripts — TypeScript on Node 22.18+ (CI: 22 and 24) without a build step, erasable syntax only, `.ts` extensions in imports, `import type` for types.
- Hooks are registered in exec form (`node` + path in `args`) with an explicit short `timeout`. Exit 2 only for deliberate blocking; an internal error → exit 0 and a degradation message. Project path from `cwd`, not `${CLAUDE_PROJECT_DIR}`.
- Windows and Linux: forward slashes only in manifests and `hooks.json`; `node:path` and `os.homedir()` in code; lower-case file names; LF line endings.
- Never read or print secrets: token files, `.env`, environment variables. Transcripts and client data — aggregates only, never content.
- Test fixtures — synthetic or scrubbed only. Third-party skills and plugins are not installed without a SkillSpector static scan.
- Persistent context is a budget: conditional instructions — skills with `paths`, mandatory rules — hooks. Hook context at session start — up to 10,000 characters per hook; our budget: `af-core` up to ~8,000 (rules ≤ 2,000 + card ≤ 6,000), `af-handoff` up to ~4,100 (snapshot after compaction), ~12,000 in total.
- `SKILL.md` up to 500 lines, the most important first; `description` + `when_to_use` up to 1,536 characters; templates in `assets/`, details in `references/`.
- Built-ins first: `claude plugin validate`, `plugin tag`, `plugin eval`, worktrees, `/init`, OTel. Our own only where they fall short.
- Every plugin behavior change comes with a test and an entry in the root `CHANGELOG.md` (one file for all plugins; the entry names the plugin).
- Language: everything in the repository is English — code, comments, docs, messages, commits. The agent replies in the user's language.

## Structure

- `plugins/` — plugins; `shared/` — shared code; `scripts/` — checks and sync
- `docs/` — vision, tech start, decisions (`docs/decisions/`)
- Client data — in `~/ai-foundation-data/` (registry `projects.json`, `projects/<client>/<project>/`), not here

## Commands

- `npm run validate` — all checks: `claude plugin validate --strict` for the marketplace and every plugin, our checks, `tsc --noEmit`, sync `--check`, tests, fixtures, secrets, hook latency (a warning only). Run before every commit; full output of the last run — `~/ai-foundation-data/metrics/validate-last.txt` (last failed — `validate-last-failed.txt`).
- `npm test` — all tests (hooks and scripts) without the other checks. `npm run validate -- --only <id>` / `--skip <id>` — selected checks.
- `npm run sync` — update shared code copies from `shared/`.
- Client and project names are checked against the local list `~/ai-foundation-data/private-names.txt` (one name per line); nothing about it is in the repo. `npm run hooks:install` — enable the `pre-push` hook (once per machine). CI has no list and skips the check.
- `npm run metrics:baseline` / `npm run metrics:inventory` — metrics baseline / transcript description; `npm run metrics:audit` — plugin, skill and MCP audit (`--all` for all transcripts); reports in `~/ai-foundation-data/metrics/`.
- `claude --plugin-dir ./plugins` — a session with local plugins; after hook or agent changes — `/reload-plugins`.
- Release: bump `version` only in `plugin.json`, an entry in the root `CHANGELOG.md`, `claude plugin tag plugins/<plugin>`.

## Current stage

Stage 1 — scaffold — completed 2026-11-20 (release 0.1.0). Metrics baseline — `docs/decisions/0002-metrics-baseline.md`.

Stage 2 — context once, then handoff; checklist — `docs/tech-start.md`, decisions — ADR 0004 (accepted). Completed 2026-12-01 (`af-core` 0.6.0, `af-handoff` 0.3.0, `af-controls` 0.2.0, `af-metrics` 0.5.0). Carried over: the code graph A/B on one project (`analyze-history.ts --compare-mcp`, decision once each arm has 4+ sessions).

Stage 3 — direction in ADR 0006 (lead and worker sessions in worktrees, automatic review with passes chosen from the diff, response style), amended by ADR 0008. Daily work runs in WSL2 (done 2026-12-09); workers run in herdr, and its setup is the current step. The plan with order, deliverables and implementation contracts — `docs/stage-3-plan.md`: step 0 (herdr setup, hook runtime extensions, friction log, drift sensor, latency, guard, LSP measurement; code items 0.2–0.6 done 2026-12-09, herdr setup open, LSP measurement paused) → style → review in one session → lead and workers. ADR 0007 and ADR 0008 items start only with an explicit go. Client and project names are never written in the repo — only in `~/ai-foundation-data/`. Anything beyond ADR 0006–0008 and the plan — stop and ask. Every finished step and every deviation goes into the plan's progress log (§13) in the same commit.

## Where the details are

Read only when the task needs it:

- `docs/vision.md` — what and why: directions, goals, scope, comparison with a friend's materials (roadmap, plugin, multi-session harness)
- `docs/tech-start.md` — decisions before the first line of code, environment, checks, stage readiness criteria, comparison with the docs
- `docs/decisions/` — individual decisions with the "why"; a new decision — a new file (0001 — Claude Code facts, 0002 — metrics baseline, 0003 — code review, 0004 — project context and knowledge base, 0005 — third-party plugins after the first audit, 0006 — Stage 3 direction, 0007 — harness gaps: sensors, boundaries, steering loop, 0008 — takeaways from a multi-session harness: workers, guard, handoff, friction, 0009 — Claude account by folder: launcher, token guard)
- `docs/install-check.md` — checking installation from the marketplace
- `docs/setup-wsl-herdr.md` — machine setup: WSL2 and herdr (ADR 0008, T15, T16), with a results table
- `docs/stage-3-plan.md` — Stage 3 order, deliverables and implementation contracts (hook runtime, friction log, drift, guard, lead and workers on herdr, cleanup, handoff)
