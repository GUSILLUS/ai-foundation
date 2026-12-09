# AI Foundation — context handoff

State as of 30.11.2026. This file carries the project context into a new account or a new Claude session: put it into the instructions or knowledge of the "AI Foundation" project. The full documents are in the `GUSILLUS/ai-foundation` repository: `CLAUDE.md`, `docs/vision.md`, `docs/tech-start.md`, `docs/decisions/`.

## What it is

AI Foundation is a set of Claude Code plugins for my commercial development and self-learning. The tool is personal (I am the only user) but production-grade: its failures cost time and money on real projects.

Two directions:

- **Work:** context, controls and checks, handoff, the workflow chain (idea → design → spec → plan → implementation → verification), metrics, self-improvement from mistakes and metrics, cost optimization, roles (including a tester and a security specialist), styles, worktrees, reports, capturing learning moments (`/capture`).
- **Self-learning** (pet projects only): a "do it / teach me" learning mode, pet projects with learning variants of the steps, reviewing captured moments, a knowledge map, the scout (`/scout`).

Goals: not explaining context again; optimizing responses (quality, format, cost); laying a foundation.

## Principles

1. Context once.
2. Local and portable: nothing extra in client repositories.
3. Production-grade quality: tests, versioning, CI.
4. Measure first, then improve.
5. A human approves: self-improvement only through proposals.
6. Safe degradation: a hook failure does not block work.
7. New things only from real need.
8. Client isolation.
9. Claude Code built-ins first.

## Accepted decisions

- Main environment — Claude Code ≥ 2.1.321; plugins support Windows and Linux from day one. Daily work — in WSL2 with herdr as the worker runtime (decided 2026-12-09, ADR 0008 T15, T16).
- Hooks and scripts — TypeScript on Node 22.18+ without a build step (erasable syntax only); tests — `node --test`.
- One public marketplace repository `GUSILLUS/ai-foundation` (MIT); plugins `af-core`, `af-controls`, `af-handoff`, `af-metrics`. Delivery — `claude plugin marketplace add GUSILLUS/ai-foundation` + `claude plugin install af-<…>@ai-foundation`.
- Shared code — a canonical source in `shared/` and copies in plugins (`npm run sync`, `--check`); no symlinks.
- Semver; a release — `version` only in `plugin.json`, a `CHANGELOG.md` entry, `claude plugin tag`.
- CI — GitHub Actions: Ubuntu + Windows, Node 22.18 + 24, Claude Code exactly from `package.json` (`config.claudeCodeVersion`) and a weekly non-blocking run on `@latest`.
- Hooks — exec form only (`node` + `args`) with a short `timeout`; an internal error → exit 0 and a warning, blocking only deliberately.
- A plugin ships no rules or `CLAUDE.md`: conditional instructions — skills with `paths`, mandatory rules — hooks; hook context at start — up to 10,000 characters.
- Client data (contexts, specs, handoffs, metrics) — in `~/ai-foundation-data/`, outside any git.
- Client and project names — checked only against the local list `~/ai-foundation-data/private-names.txt` (`names` check + `pre-push` hook); nothing about it in the repo or CI.
- Tokens — in the system keychain, separately per client; fallback — a folder per client with owner-only permissions outside the data (`~/.config/ai-foundation/secrets/<client>/` / `%APPDATA%\ai-foundation\secrets\<client>\`), excluded from backup; inside — `_shared.env` for what is shared by the client and `<project>.env` for individual projects.
- Test fixtures — synthetic only (`validate` checks with an allow-list).
- Metrics: the baseline — automatically from session history (`af-metrics`), later OTel, `/usage`, `/insights`.
- Visual frontend checks — Playwright.
- Third-party skills and plugins — only after an NVIDIA SkillSpector static scan.
- A clean-text skill for Ukrainian and English based on stop-slop; an `authoring` skill on Agent Skills for Context Engineering principles.
- Language: everything in the repository is English (since 23–30.11.2026); the agent replies in the user's language.

## Current state

**Stage 1 "scaffold" completed 20.11.2026, release 0.1.0. Stage 2 "context once" completed 01.12.2026 (`af-core` 0.6.0, `af-handoff` 0.3.0, `af-controls` 0.2.0, `af-metrics` 0.5.0); the code graph A/B continues. The repository is fully in English (30.11.2026). Stage 3 direction — ADR 0006, amended by ADR 0008; harness gaps — ADR 0007.**

- `npm run validate` — 12 checks: manifests, versions (a changed plugin needs a new version), skills (limits, names, links, code blocks), the SessionStart context budget, hooks, `claude plugin validate --strict`, types, shared code, secrets, client and project names (local list only), fixtures, tests. CI green on Windows and Linux.
- `af-core` 0.6.0 — the `setup` skill (auto-compact window 300k, transcript retention ≥ 365 days); SessionStart: eight global rules (the eighth — language: reply in the user's language, code and commits in English) and the project card by the registry `~/ai-foundation-data/projects.json` (git remote, worktree, fallback — path); the `project-knowledge` skill (registration, card, knowledge records with sources, stale check, candidates and auto memory — all with approval); hints at knowledge records (prompt by names and `aliases`, files under `paths`); a reminder about new candidates on Stop.
- `af-handoff` 0.3.0 — session snapshots from the transcript without a model before compaction and `/clear`; after compaction the snapshot returns, after `/clear` and on a fresh start — only a pointer to it; the `handoff` skill from a template. PreCompact on a real `/compact` — confirmed.
- `af-controls` 0.2.0 — `env-guard` blocks reading and editing `.env*`; the hook name in the denial reason.
- `af-metrics` 0.5.0 — MCP A/B (`--compare-mcp`, ADR 0004 §7); LSP servers in `plugin-audit`; the baseline (ADR 0002), our hook denials told apart, tool result volume, Read/Grep/Glob before the first edit, knowledge record reads; the `plugin-audit` skill — an audit of installed plugins, personal skills and MCP (usage, cost at start, conflicts, a `keep / review / remove` verdict; removal only with confirmation), `npm run metrics:audit`.
- Real cards for both of the client's projects and the first knowledge records were created by the skill (data — only in `~/ai-foundation-data/`). They are still in Ukrainian; `index` regenerates the generated parts in English. If prompts switch to English, add English `aliases` to records.
- Session start budget: `af-core` up to ~8,000 characters, `af-handoff` up to ~4,100, up to ~12,000 in total (ADR 0004).

Baseline (10.09–20.11.2026, ADR 0002): 54 sessions, 560 prompts, 19.9 active hours, $333.56; 7,517 tool calls, 409 with an error (mostly Bash and Playwright); 33 denials (17 — the auto mode classifier unavailable); edit rounds — 31.5% of edit turns; skills — 31 calls per 560 prompts.

`/context` before the translation (23.11.2026): our skills in the listing — `project-knowledge` ~190, `handoff` ~140, `plugin-audit` ~170 tokens; all skills — 10k tokens (mostly third-party plugins).

## Next

- Update the plugins on all machines (`claude plugin marketplace update ai-foundation` + `claude plugin update af-<…>@ai-foundation`); run the `af-core` `setup` skill on each machine.
- Code graph A/B on one project (Codebase-Memory; protocol in `~/ai-foundation-data/experiments/`): 4–5 tasks per arm, then `analyze-history.ts --compare-mcp codebase-memory-mcp --project <label>`; record keep/drop in ADR 0004.
- Combined order — ADR 0008 Consequences. Step 0, before or next to style: friction log + daily digest (T1), drift sensor (T2 / G11), hook latency check (T5), LSP back (G2), guard + case corpus (G7, T3, T4), move to WSL2 and herdr setup and check (T16, T15) — first; checklist `docs/setup-wsl-herdr.md`.
- Stage 3 (ADR 0006 + ADR 0008), plan first: style → review in one session (verifier classes) → lead and workers on herdr (ledger, briefs, reports, handoff with restart, lean plugin profile).
- After stage 2: a new project without code (an interview instead of a scan, a "plan" card, appending a remote, a `personal` client).

## Open questions and backlog

- A detailed init command spec (stack scan, requirement sources, a context template up to 10,000 characters, a freshness check).
- The keychain access mechanism on Windows and Linux.
- `env-guard` does not parse Bash commands (`cat .env`), including those rewritten by RTK — design in ADR 0008, T3.
- Ask the multi-session harness author whether borrowing its ideas without its startup banner is fine (ADR 0008, open 1) — before any release that uses them; in the same message ask for his `sdd` plugin (`sdd:debug`, `sdd:verify`) that his role templates call (open 8).
- Tests and fixtures get into the installed plugin.
- How to store OTel data locally.
- Which Claude Code alternatives to review periodically via the scout.

## Materials

- A friend's plugin marketplace roadmap (the Saleizo project) and his trimmed `flibco-mobile` plugin — a source of ideas and a reference, not a plan to copy. The comparison is recorded in `docs/vision.md`.
- The same friend's multi-session harness (`generic-harness`, Linux / macOS, shared privately) — ideas only, its license conditions reimplementation on its banner; takeaways in ADR 0008, comparison in `docs/vision.md`.
- stop-slop (MIT), Agent Skills for Context Engineering (check the license before borrowing), NVIDIA SkillSpector (Apache-2.0).
