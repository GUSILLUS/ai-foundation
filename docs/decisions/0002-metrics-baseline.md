# 0002 — Metrics baseline from session history

- **Status:** Accepted (2026-11-20)
- **Date:** 2026-11-20
- **Related:** ADR 0001 (item 11 "Transcripts", "Consequences" item 9), `docs/tech-start.md` — the last item of stage 1

## Context

Principle 4: measure first, then improve. Before adding skills, roles or self-improvement we need a baseline: how I work with Claude Code now. The source is the transcripts Claude Code already stores locally (`<CLAUDE_CONFIG_DIR>/projects/<project>/<session>.jsonl`, default `~/.claude`).

Constraints from ADR 0001:

- the record format is **internal and changes between versions** — the parser has to be tolerant;
- tokens are duplicated: one model response is several lines with the same `message.id`;
- transcripts contain file contents, tool inputs, e-mails — we read only allowed fields;
- CLI history lives 30 days (`cleanupPeriodDays`), so the baseline covers only what is left.

After the baseline, ongoing metrics are collected by built-in telemetry (OTel), and the analyzer stays a tool for history.

## Decision

### 1. What we analyze

- All `*.jsonl` under `<CLAUDE_CONFIG_DIR>/projects/`, including subagent transcripts if they are stored there as separate files.
- **Deduplication is global, not per file:** `/branch`, `--fork-session` and resume copy history into a new file. Keys: `message.id` for model responses, `uuid` for other records, `id` for tool calls.
- Records without the needed fields are skipped and counted as "unrecognized" by type — a signal that the format changed.

### 2. The first run — inventory

The `--inventory` mode counts nothing and only describes the data in aggregates:

- number of files and lines, date range;
- record types, `entrypoint` values, Claude Code versions;
- the set of keys (without values) for each record type.

The inventory on the Windows machine closes open questions 4 and 5 from ADR 0001: whether the schema matches and whether Desktop sessions get there. Only after it do we pin down the final parser.

### 3. Metric definitions

| Metric | Definition | Fields |
| --- | --- | --- |
| **Session** | A unique `sessionId`. Duration — from the first to the last `timestamp`; idle periods over 30 min do not count towards "active time" | `sessionId`, `timestamp`, `entrypoint`, `version` |
| **Human prompt** | A `user` record outside a subagent (`isSidechain: false`) whose content is not a tool result, without service markers (meta message, compaction summary) | `type`, `isSidechain`, `message.content` block types (no text) |
| **Model response** | A unique `message.id` of an `assistant` record | `message.id`, `message.model` |
| **Tokens** | Sum of `usage` over unique `message.id`s: input, output, cache read, cache creation, thinking — per model | `message.usage.*` |
| **Cost** | The last `cost-state.totalCostUSD` snapshot in the session. Without a snapshot (old versions) the cost is "unknown"; we keep no price table of our own (principle 7) | `cost-state` |
| **Tool calls** | `tool_use` blocks by name; MCP grouped by server (`mcp__<server>__*`) | `name` |
| **Skills and subagents** | For the `Skill` tool — the skill name; for `Agent`/`Task` — the subagent type. The only fields from `input` we read | `input.skill`, `input.subagent_type` |
| **Errors** | (a) a tool result with `is_error: true` — by tool name; (b) hook errors from `hookErrors`; (c) API error records, if the inventory finds them | `is_error`, `hookErrors` (count), `system` subtype |
| **Denied actions** | `permissionDecision.decision` ≠ `accept`, by source (`user_reject`, `hook`, `config` …). The exact value set is refined by the inventory | `permissionDecision.decision`, `.source` |
| **Context compaction** | Number of compactions in a session (manual and automatic) | compaction service records |

### 4. Approximate estimate of edit rounds

There is no direct metric for "how many times I corrected the agent". I propose three approximations that together give a picture:

1. **Edit turn** — a turn (from a human prompt to the next) with at least one successful `Edit`/`Write`/`MultiEdit`/`NotebookEdit`.
2. **Edit round** — an edit turn followed by another edit turn in the same session. We count how many times in a row the agent goes back to changing code after my next prompt.
3. **Re-edited files** — files changed in ≥ 2 different turns of one session. The file path is read only in memory as a key and **never printed** — only the count goes into the result.

The headline number is the share of edit turns immediately followed by another edit turn. It is an estimate, not a fact: the next turn may be a new task. The report labels it so.

### 5. Result

- A file `~/ai-foundation-data/metrics/baseline-<date>.json` and a short `baseline-<date>.md` for reading.
- Breakdowns: overall, by week, by project, by `entrypoint`, by model, by Claude Code version.
- **Aggregates only:** counters, token sums, names of tools, skills, subagents and models, versions, dates. No prompt or reply texts, file paths, commands, tool contents.
- **Project names.** These are working folder names (often client names). The file stays local outside git, so by default I propose real names. The `--anonymize` flag replaces them with stable aliases (`project-1`, …) — for cases where the report needs to be shared.

### 6. Implementation

- `plugins/af-metrics/scripts/analyze-history.ts` — TypeScript without dependencies, streaming line reading (transcripts can be large), transcripts read-only.
- Run: `npm run metrics:baseline` from the repository or `node <path>/analyze-history.ts` from the installed copy. Flags: `--inventory`, `--since <date>`, `--config-dir`, `--out`, `--anonymize`.
- No command or skill for a session — at stage 1 that is functionality (CLAUDE.md, "Current stage").
- The parser reads fields through an allow-list; unknown record types and fields are ignored but counted in the inventory.
- Tests — on synthetic fixtures only. Together with the analyzer, `validate` gets an allow-list fixture check (ADR 0001, "Consequences" item 9). Allowed path prefixes in fixtures — `/fixtures/` and `C:/fixtures/` (for checking Windows paths).

## Inventory results

| Date | Machine | What was found |
| --- | --- | --- |
| 2026-11-20 | Cloud Cowork session (Linux) | 1 file `<project>/<session>.jsonl`, 1,121 records, 0 invalid; 11 record types, the schema matches ADR 0001 (item 11); Claude Code versions changed within the session (2.1.319 → 2.1.329); `entrypoint: remote_cowork`. Checked: the report has no paths, e-mails or names |
| 2026-11-20 | Main Windows machine | 63 files (54 sessions + 9 subagent transcripts), 383.5 MB, 60,959 records, 0 invalid; 10.09–20.11.2026; 27 Claude Code versions; `entrypoint`: `cli` 27,351, `claude-desktop` 2,890. Permission decisions: `accept` 7,193, `reject` 33 (mostly the auto mode classifier). API errors — `assistant` records with `isApiErrorMessage`/`error`; compaction — `system/compact_boundary` (24); turn duration — `system/turn_duration` (533). `api-request-blob` contains a copy of the conversation — not counted in metrics |

Refinements to the definitions (item 3) from the Windows results:

- metrics count only `assistant` and `user` records; `api-request-blob` is ignored;
- responses with `message.model: "<synthetic>"` (API error messages) go to errors, not tokens;
- active time — the sum of `system/turn_duration.durationMs`, not gaps between records;
- compaction — `system/compact_boundary` records, trigger — `compactMetadata.trigger`;
- denials — `permissionDecision.decision: "reject"`, broken down by `source` and `reasonType`;
- human prompt — `origin.kind: "human"`; in versions without `origin` — `promptSource` `typed` or `suggestion_accepted`; without both fields — a `user` record that is not a tool result, meta message or compaction summary, **but only in sessions where no record has `origin.kind`** (old Claude Code versions). Diagnostics on Windows showed: of 31 unlabeled records, 30 come from versions 2.1.311–2.1.328, where `origin` already exists, i.e. they were not created by a human (interruptions, expanded commands); such records count as "other prompts: `unlabeled`". `peer` records are marked `isMeta` and dropped as service records. `peer` (a message from another session) and `task-notification` (background task notifications) are counted separately as "other prompts" (repeated inventory on Windows: `human` 559, `task-notification` 77, `peer` 9);
- denials come mostly from the auto mode classifier: 17 of 33 — `classifier:auto-mode:unavailable` (classifier unavailable), 13 — classifier decisions, 1 — the `env-guard` hook. Denial breakdown: `source / reasonCode / classifierCategory`;
- session cost: `cost-state` are cumulative snapshots of one Claude Code process (`startTime`), so we take the max per process and sum the session's processes;
- edits made by subagents (`isSidechain`) do not count towards edit turns and rounds, but do count towards tool calls and tokens.

## Baseline (2026-11-20)

Main Windows machine, 10.09–20.11.2026, Claude Code 2.1.260–2.1.329. Report — `~/ai-foundation-data/metrics/baseline-2026-11-20.md`; here — totals without project names, the reference point for comparison after changes.

| Metric | Value |
| --- | --- |
| Sessions (CLI / Desktop) | 54 (46 / 8) |
| Human prompts | 560; other: `task-notification` 77, `unlabeled` 30 |
| Model responses (main / subagents) | 6,431 / 190 |
| Tokens output / cache read / cache write | 3.9 M / 1,277 M / 25.9 M |
| Cost (Claude Code estimate) | $333.56; no data — 23 sessions from older versions |
| Active time | 19.9 h |
| Tool calls / with an error | 7,517 / 409 (5.4%); most errors — Bash 186, Playwright MCP ~150, PowerShell 27 |
| API / hook errors | 3 / 0 |
| Denied actions | 33: 17 — auto mode classifier unavailable, 14 — classifier decisions (`credential_exploration`, `unauthorized_access` etc.), 1 — `env-guard`, 1 — manual |
| Context compactions | 24 (22 automatic) |
| Turns / with edits / edit rounds | 560 / 143 / 45 (31.5%) |
| Changed files / again in another turn | 255 / 31 |
| Skills | 7 distinct, 31 calls (mostly one skill); subagents — 9 `general-purpose` runs |

What stands out (candidates for stage 2, not decisions):

- **Skills are barely used** — 31 calls per 560 prompts, 24 of them one skill.
- **Tool errors are concentrated in Bash and Playwright** — 80% of all errors.
- **Half of the denials are an unavailable classifier**, not dangerous actions.
- **Almost a third of edit turns are a repeat edit** right in the next turn.

## Consequences

- The baseline is a snapshot of the existing history. Because of 30-day retention it is incomplete; the earlier `cleanupPeriodDays` is raised, the more data the next run will have.
- Every Claude Code update may change the format. Protection: the inventory shows "unrecognized" records, and fixtures are labeled with the version their structure was taken from.
- The edit round estimate is deliberately rough. If it turns out useless, it can be removed without changing the rest (principle 7).

## Decided at approval

1. The edit round definition (item 4) is accepted as a first approximation.
2. Project names in the report are real by default; `--anonymize` — when the report needs to be shared. The inventory report contains no project names at all: it can be shared for schema analysis.
3. Desktop and Cowork sessions are included in the baseline if the inventory finds them; the `entrypoint` breakdown shows them separately.
