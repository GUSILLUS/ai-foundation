# 0007 — Harness gaps: sensors, boundaries, steering loop

- **Status:** Accepted as direction (2026-12-08); each item starts only with an explicit go, details are refined then
- **Date:** 2026-12-08
- **Related:** ADR 0003 (code review), ADR 0005 (third-party plugins: `figma`, `typescript-lsp`, `superpowers`), ADR 0006 (Stage 3 direction: review passes, lead and workers), ADR 0008 (amends G5, G6, G7; adds G11); principles 4, 5, 6, 7, 8, 9

## Context

The repository (state 2026-12-08: Stage 2 complete; `af-core` 0.6.1, `af-handoff` 0.3.0, `af-metrics` 0.5.0, `af-controls` 0.2.0) was compared with current harness-engineering frameworks: Böckeler's "Harness engineering for coding agent users" on martinfowler.com (guides vs sensors, computational vs inferential, maintainability / architecture fitness / behaviour harness, keep quality left, steering loop), the eleven harness responsibilities and the H0–H3 ladder of arXiv 2605.13357 "AI Harness Engineering", and Trivedy's "The Anatomy of an Agent Harness" (LangChain).

Trigger: on real client work, UI tasks still finish with visible gaps against Figma (the design source). ADR 0006's UI pass (Playwright screenshots + a short checklist) and the planned Playwright recipe (visual regression, e2e, console, a11y) compare the UI with its own earlier state or a checklist, so they cannot catch a screen that never matched the design.

Facts from current work:

- My seat on the client's Figma files is View today; I am going to ask for Dev. Other clients may give other seats and plans.
- Figma MCP is the first choice (`figma` plugin: 41 uses, ~15.7k chars at start, ADR 0005), but on the current seat it hits rate limits; the fallback today is manual: the agent looks at the Figma page opened in Playwright.
- Designs do not always have frames per breakpoint or variants for states.
- Icons in the projects are SVG.

## Concept summary — where the harness stands

### Guides and sensors (Böckeler)

| | Computational (deterministic) | Inferential (model-based) |
| --- | --- | --- |
| **Guides** (before the agent acts) | done: SessionStart injection of rules and card, knowledge hints, context budget; missing: LSP | strong: rules, card, knowledge base, skills |
| **Sensors** (after the agent acts) | on client code only `env-guard`; `npm run validate` checks the harness itself, not the agent's work | none working; review passes planned (ADR 0003, 0006) |

The whole sensor row is empty. A harness of guides only means rules nobody checks: errors are caught by me, not by the system.

### Timing (keep quality left)

| When | Now |
| --- | --- |
| Right after an edit | nothing (no LSP, lint or types) |
| Before "done" / commit | planned (ADR 0006 pass selection) |
| Continuously, outside tasks | nothing (drift, dead code, dependencies) |

### Eleven responsibilities (arXiv 2605.13357)

| Responsibility | Status |
| --- | --- |
| Task interface | planned (ADR 0006 briefs) |
| Context manager | done |
| Tool registry | done (Claude Code built-ins + card commands) |
| Project memory | done |
| Task state | done per session (handoff); per task — with ADR 0006 |
| Observability | partial: retrospective transcript analysis; live — OTel planned |
| Failure attribution | planned (verify classes, debug protocol) |
| Verification protocol | planned |
| Permission boundary | partial: secrets only → G7 |
| Entropy auditor | gap → G4 |
| Intervention logger | partial: edit-round count only → G6 |

Level: H2 of H0–H3. H3 is exactly the sensors, verification and failure attribution.

### Three conceptual gaps, by impact

1. **Sensors on client code.** The agent cannot find out on its own that it broke types, drifted from Figma or left residue. → G1, G2, G3, G4, G8 (+ planned review passes).
2. **Hard boundaries.** Rules are requests; only `.env` is enforced. → G7.
3. **A closed steering loop.** Metrics see edit rounds, but nothing turns a repeated miss into a new guide or sensor, nobody sees which sensors never fire, and guides from different plugins are not checked against each other. → G5, G6, G9 (+ planned lessons → rules).

Cross-cutting: there is no "task" unit yet to tie verification, state and metrics to — ADR 0006 and the vision backlog introduce it.

## Coverage map

| Harness responsibility | Status |
| --- | --- |
| Guides: rules, card, knowledge, budget, handoff | done |
| Task interface, requirements check | planned (ADR 0006 briefs, requirements pass) |
| Code / security review | planned (ADR 0003, 0006) |
| Worktrees, workers, model routing | planned (vision: Worktrees, Extensions; ADR 0006) |
| Debug protocol, failure classes in verify | planned (vision: Verification and quality) |
| Lessons → rules | planned (vision: Self-improvement) |
| Live telemetry | planned (OTel, vision: Metrics) |
| Secrets barrier | done for file tools; Bash — backlog |
| **Design fidelity (UI vs Figma)** | **gap → G1** |
| **Fast sensors right after edits** | **gap → G2** |
| **Sensor output for an LLM reader** | **gap → G3** |
| **Residue the agent leaves** | **gap → G4** |
| **Coverage of hooks and sensors** | **partial (review passes only) → G5** |
| **Why I had to step in** | **partial (edit rounds count only) → G6** |
| **Destructive actions outside secrets** | **gap → G7** |
| **Continuous drift and health sensors** | **gap → G8** |
| **Coherence of guides across plugins** | **partial (plugin-audit sees conflicts at install level) → G9** |
| **Architecture fitness per project** | **gap → G10** |
| **Changes to the tree made outside the session** | **gap → G11** (ADR 0008) |

## Decision

| # | Gap (framework term) | Decision | Priority |
| --- | --- | --- | --- |
| G1 | Design fidelity sensor — behaviour harness for UI | `ui-fidelity`: Figma (expected) vs running app (actual), adapting to the Figma access level; the engine behind ADR 0006's UI pass | 1 |
| G2 | Fast computational sensors after edits — keep quality left | Built-in LSP diagnostics first; our post-edit hook only where LSP has no coverage | 2 |
| G3 | Sensor output for an LLM reader | Shared convention for every sensor's output | 2 (with G1, G2) |
| G7 | Permission boundary beyond secrets | Built-in permission deny rules via the `setup` skill + a small guard hook only for what rules cannot express | 2 |
| G11 | Shared-tree drift sensor (added by ADR 0008) | Warn on the next prompt when `HEAD` or the working tree changed outside the session | 2 |
| G4 | Entropy auditor — residue the agent leaves | Deterministic diff check, run as level 0–1 of the review pass selection | 3 |
| G5 | Harness coverage | Extend ADR 0006's finding log to hooks and sensors | 3 |
| G9 | Coherence of guides | Check that rules from all installed plugins and the card do not contradict each other | 3 |
| G6 | Intervention logger | Reason tag for edit rounds | 4 |
| G8 | Drift and health sensors | Periodic run of the project's own tools for dead code and dependencies, on request | 4 |
| G10 | Architecture fitness | Project-specific structural rules recorded in the card and enforced by the project's own tools | 4 |

### G1. `ui-fidelity` — UI against Figma

Goal: a UI task is not "done" while the implemented screen differs from its Figma frame beyond tolerances, or the check says plainly why it could not run. Relation to ADR 0006: when UI files change and a Figma link is known, the UI pass runs `ui-fidelity`; without a link it stays the screenshot + checklist pass.

#### Constraints

- An LLM is weak at spatial pixel comparison, so the core check is computational; the model judges only what numbers do not cover.
- In Claude Code the Figma MCP `get_screenshot` currently returns only a description of the image.
- Figma limits depend on the **seat and the plan the file lives in**, so they differ per client and can change (View → Dev). Published limits for MCP reads as of 2026-12: View / Collab seat or Starter-plan file — a monthly cap of single digits to ~20 calls (docs pages differ: 6 vs 20); Full / Dev on Professional — ~200 per day and 10 per minute; Organization — ~200 per day and 15 per minute; Enterprise — ~600 per day and 20 per minute. The REST API with a personal access token follows the same tiers per user and per plan of the file. Figma may change these numbers, so they live in config, not in code.

#### Principle: one check, access profiles

The check is the same at every access level; only the source order and the budget change.

| Profile | When | Main source of "expected" | Figma MCP | REST token | Budget guard |
| --- | --- | --- | --- | --- | --- |
| `low` | View / Collab seat, or the file in a Starter plan | cache → Figma page in Playwright | only with my approval, never automatic | off (same cap) | monthly counter, ask before every call |
| `standard` | Dev / Full seat on Professional or Organization | cache → Figma MCP (exact numbers) | automatic within limits, throttled per minute | optional, for batch reads of several frames | daily counter, ask only above a per-task threshold |
| `high` | Dev / Full seat on Enterprise | same as `standard` | same, higher limits | optional | same, higher thresholds |
| `none` | no access to the file | — | — | — | check reports "skipped: no Figma access" |

In every profile: the cache is read first and the fix → recheck loop never touches Figma; the Figma page in Playwright is always a zero-call fallback; on a rate-limit error the run drops to the next source for the rest of the session and the report says so.

#### Where the profile comes from

1. **Config per client** — `~/ai-foundation-data/projects/<client>/figma.json`: profile and limits. Per client, because the limit follows the plan of the client's files. Defaults per profile ship with the plugin.
2. **Check on first use and on change** — the skill proposes to confirm the seat (`whoami`; under `low` it asks before spending a call).
3. **Adapt down automatically, up only with confirmation.** A rate-limit error moves the client to `low`; a move up is a one-line config change or one `whoami` check that I confirm.

#### Sources for "expected"

1. **Cache — 0 calls.** `~/ai-foundation-data/projects/<client>/<project>/design/<fileKey>/<nodeId>.json` + reference image, with date and source. Outside git. Invalidated when I say the design changed; in `standard` / `high` also by a cheap version check.
2. **Figma MCP — exact numbers.** `get_design_context` on the exact node from the link (never the whole page); normalized JSON: element tree, text, typography, colors with variable names, padding / gap, sizes, radius. `get_variable_defs` once per file → the project's token map.
3. **REST batch — optional in `standard` / `high`.** `GET /v1/files/:key/nodes?ids=a,b,c`; only with a per-client token stored by the secrets scheme in `vision.md`.
4. **Figma page in Playwright — 0 API calls.** A logged-in browser profile per client opens the frame link, zooms to fit, screenshots the frame. If the experiment below succeeds, it also reads numbers and texts from the side panel.

#### Experiment first (useful in every profile)

The canvas is WebGL, so layer properties are not in the page DOM — but the side panel is ordinary HTML. In a live session: does selecting a layer show size, spacing, typography, color and text on a View seat, what more Dev Mode shows on a Dev seat, and can Playwright select a layer from a node id in the URL and read the panel reliably. If yes, `low` becomes nearly as precise as `standard`.

#### Stable capture

Viewport width = frame width, fixed `deviceScaleFactor`, scrollbars hidden; fonts loaded (`document.fonts.ready`), animations off, caret hidden; data that matches the design (below); states forced (hover / focus / active via Playwright, `disabled` / `error` via the mapping); tolerances per project (default: ±1 px, ΔE2000 ≤ 2, exact text and font weight).

#### Test data from the design

Each mapped text element is `static` (UI copy — must match exactly) or `dynamic` (data — layout only; default). Content gets in by: (1) mocked API responses via `page.route` with a fixture built once per screen from the design texts and the real response shape, stored in `~/ai-foundation-data/…/design/fixtures/`; (2) text injection after render when the API shape is unknown ("text injected" in the report); (3) real data as is, with text-length-dependent checks excluded. List lengths come from the design. Nothing is added to the client repo.

#### What exactly is measured

| What | Expected (Figma) | Actual (app) | Notes |
| --- | --- | --- | --- |
| Paddings | auto-layout padding | distance from the parent's border box (minus border) to the first / last child | geometry, not CSS properties |
| Gaps | auto-layout item spacing | distances between neighbouring boxes | absolute coordinates for frames without auto-layout |
| Sizes, radius, border, shadow | layer properties | box + computed styles | shadow by offset / blur / color |
| Fonts | family, weight, size, line height, letter spacing, case | computed styles + the font actually rendered (CDP `CSS.getPlatformFontsForNode`) | catches silent fallback; line height as a value |
| Colors and tokens | color + variable name | computed color + authored value (CDP `CSS.getMatchedStylesForNode`) | `Token drift` for hard-coded values |
| Icons (SVG) | component name, size, color | identity from the SVG markup, box, `color` / `fill` | below |
| Images | box, crop mode | box, `object-fit`, aspect ratio | content not compared |

#### Icons (SVG)

Identity from markup, no client code changes: inline `<svg>` — normalized path data hashed and matched against an index of the project's SVG files; `<img src>` / CSS background — file name; sprite `<use href>` — symbol id. The icon index lives in `~/ai-foundation-data/` and is rebuilt when icon files change. The icon map (Figma component ↔ project file) is a `project-knowledge` record, proposed by name similarity and confirmed by me once → `Wrong icon` by name. Size and color as numbers. Shape (SSIM / perceptual hash on a crop) only for icons not in the index.

#### Compare and report

Numbers → a deterministic TypeScript comparison. Failure classes: `Missing element`, `Extra element`, `Text mismatch` (`static` only), `Typography`, `Font fallback`, `Spacing`, `Size`, `Color`, `Token drift`, `Wrong icon`. Image only → pixel diff of aligned regions + a model's judgement, marked "visual only". Info, not failure: `Not in design` (missing breakpoint or state) — a list of questions for the designer. The report states the profile, sources and data mode, so a weaker pass is never read as an exact one.

Missing breakpoints / states: only layout-independent checks (texts, typography, tokens, icons, presence) + generic ones (no horizontal overflow, no clipped or overlapping text, tap target size, visible focus).

#### Gate, isolation, dependencies

- A standalone skill first; then the engine of ADR 0006's UI pass. A `Stop` hook reminder when UI files changed and no run happened; a skip counts as a bypass.
- No access / cache / running app / mapping → "skipped / partial: <reason>", never a false pass.
- Per client: profile config, cache, fixtures, icon index and map, token, browser profile.
- New dependencies: image comparison (pixel diff + SSIM), ΔE2000 and an SVG normalizer (own, with tests); libraries after a license check, no cloud services. Existing MIT tools (`uimatch`, `asdesigned`) read Figma via REST — usable only in `standard` / `high` after a SkillSpector scan; decide after the experiment.
- If `ui-fidelity` covers what the agent uses from the `figma` plugin, revisit its ~15.7k chars at start (ADR 0005).

Metric: findings per task by class, rounds until zero failures, Figma calls vs cache hits per profile, data mode share, gaps reported later by a designer / QA (G6).

### G2. Post-edit sensors — built-in LSP first

Böckeler counts language servers as a computational sensor, and Claude Code supports LSP plugins with diagnostics after edits (verify the current behaviour in the docs before relying on it). ADR 0005 removed `typescript-lsp` only because the server binary was not on PATH — the plugin never ran. Steps:

1. Install the server binary and the official LSP plugin again; the `setup` skill checks the binary and reports when it is missing (the same failure must not stay silent). **Plugin and binary done 2026-12-09** in WSL (`typescript-lsp` + `typescript-language-server` 6.1.0); the `setup` check is still to do.
2. Measure for two weeks: diagnostics seen by the agent, type errors that still reach review.
3. Only if LSP leaves a gap (e.g. ESLint rules, other languages): a `PostToolUse` hook that runs the card's lint command on changed files, short timeout, output per G3. `PostToolUse` accepts `additionalContext` — `af-core` tool hints already use it.

Full tests stay in ADR 0006's review pass (levels 0–1).

### G3. Sensor output convention

Every sensor (hooks, review passes, `ui-fidelity`) returns: what failed, where (`file:line` or selector), expected vs actual, one suggested fix, the finding class. Short, no raw tool dumps. A formatter in `shared/` with tests; the same fields feed ADR 0006's finding log.

### G7. Permission boundary beyond secrets

Today rule 4 ("scope of changes") is only an instruction; nothing enforces it. Built-ins first:

1. **Deny / ask rules** in user settings, applied by the `setup` skill with my confirmation (like its other keys): force push, `git reset --hard`, `git clean -fd`, branch deletion, `rm -rf` outside the working tree, publishing (`npm publish`), writes to Claude Code and AI Foundation settings.
2. **Guard hook** in `af-controls` only for what rules cannot express: deletions or writes outside `cwd` / the worktree; the same Bash parsing as the planned `env-guard` Bash support (including RTK-rewritten commands) — one parser for both.
3. Check whether the built-in sandbox mode fits client work on Windows and Linux before writing anything of our own.

Exit 2 only for deliberate blocks; internal errors degrade safely (principle 6). Every block is logged so G5 sees it.

### G11. Shared-tree drift sensor (ADR 0008, T2)

Added 2026-12-09. A session edits files that I, another session or a worker may have changed meanwhile. `Stop` stores `HEAD` and `git status --porcelain` per session; on the next `UserPromptSubmit`, if they changed, the session gets once: the tree changed outside this session — re-read files before editing, with the changed paths. A worker worktree left with uncommitted changes gets one line to me. Computational, fail-open, no tokens unless it fires.

### G4. Entropy check

A deterministic scan of the diff, run as part of ADR 0006 levels 0–1 (no tokens): added `console.log` / `debugger` / `print`, commented-out blocks, new TODO / FIXME without a ticket, new files not referenced anywhere, knowledge records whose `paths` changed (reuses `stale`). Reports, does not block.

### G5. Harness coverage

ADR 0006 logs review findings with acceptance. Extend the same log to hooks and sensors: how often each ran, fired, was skipped or degraded; plus sessions with edit rounds where no sensor fired — candidates for a new guide or sensor (steering loop), input for lessons → rules. A sensor that never fires over a period is flagged for review (weak detection or no need — principle 7).

### G6. Intervention reasons

When an edit round happens, classify it from the transcript: design gap, wrong scope, bug, style / format, missing context. No model; unknown stays unknown. Gives `ui-fidelity` and G2 a before / after measure.

### G8. Drift and health sensors

Böckeler's sensors outside the change lifecycle: dead code, dependency vulnerabilities and outdated packages, test quality. Not every task, and nothing new in client repos:

- the card lists the project's own tools for this if they exist (e.g. a dead-code finder, the package manager's audit);
- a command runs them on request (or as a scheduled task I set up) and writes a short report to `~/ai-foundation-data/`;
- findings become suggestions, never automatic changes (principle 5).

Low priority: worth it once G1–G7 and the review passes run; until then the client's own CI may already cover part of it — check per project.

### G9. Coherence of guides

Start context comes from several sources: `af-core` rules and card, `superpowers` (SessionStart ~2,700 chars), the `figma` plugin's instructions, other plugins' skills. Böckeler's open question — guides that contradict each other — applies directly. `plugin-audit` already reports install-level conflicts. Extension:

- collect the instructions that reach the session start (rules, card, plugin SessionStart output, MCP server instructions) and flag direct contradictions on the same topic (language, response style, when to use subagents, commit rules);
- a model may help find candidates, but the report lists the exact sentences side by side and I decide (inferential sensor, human approval);
- run after installing or updating a plugin and after rule changes, not every session.

### G10. Architecture fitness per project

Böckeler's architecture fitness harness: project-specific structural rules (layer boundaries, allowed imports, logging and performance requirements) paired with a check. Today such rules can only live as prose in the card or knowledge records (inferential guides). Decision:

- the card gets an optional "architecture rules" section: each rule with the project's own tool that checks it (an existing lint rule, a structural test, a performance budget) — or marked "unchecked";
- the review pass (ADR 0006) reports which unchecked rules the diff touches;
- nothing is added to client repos by us; if a check is missing, it is a suggestion to the team.

Low priority: useful on larger projects; start by listing the rules where they already exist.

### General rule for external services

Any sensor that depends on a limited external service (Figma now; later e.g. Jira, ClickUp) follows the same pattern: per-client access profile in config with shipped defaults, cache first, a zero-call fallback where possible, automatic step down on a limit error, step up only with my confirmation, and the profile shown in the report.

## Consequences

1. `ui-fidelity` is a **separate item** in the vision scope ("Design fidelity"), after "Workflow chain and verification", so the Stage 3 course (style → review passes → lead and workers, ADR 0006) is not disturbed.
2. The vision "Controls" item gains G7; the UI verification recipe points to `ui-fidelity`; G2–G10 go to the backlog.
3. Order when implementation starts: G2 and G7 are small and independent — before or alongside Stage 3 style; G3 with the first review pass; G4, G5 and G9 with ADR 0006's levels and finding log; G1 as its own item; G6 after the task metric exists; G8 and G10 last.
4. No item starts without an explicit go (2026-12-08: understanding first).

## Open

1. Figma side-panel experiment on View and Dev seats (numbers and texts).
2. Does `whoami` count against the MCP limit.
3. UI frameworks and component libraries per project (selectors, token mapping, SVG delivery: inline, files or sprite).
4. How the apps get data (REST / GraphQL, auth) — decides how easy mocking is.
5. Built-in sandbox mode on Windows: does it fit client work (G7).
6. Which drift and health checks the clients' CI already runs (G8).

## Amendments

**2026-12-09 — ADR 0008:**

1. G11 added (shared-tree drift sensor), priority 2.
2. G5 and G6 start with a live friction log (`PostToolUseFailure`, `PermissionDenied`, our own denials) and a daily digest — before Stage 3, so the data exists when thresholds are set (T1).
3. G7 gets concrete guard rules — Bash secret parsing shared with `env-guard`, private keys and certificates, password-manager reads, the worker worktree boundary, foreground sleep polling, managed settings (T3) — and a decision-case corpus for hook tests (T4).

**2026-12-09:** G2 step 1 done (plugin and binary in WSL; the `setup` check remains). Implementation contracts for G7 and G11 — `docs/stage-3-plan.md` §5 and §7.
