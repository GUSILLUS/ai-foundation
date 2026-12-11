# af-metrics

Agent usage metrics for AI Foundation.

Metrics: a Claude Code session history analyzer for the baseline (read-only, aggregates only) and later collection through built-in telemetry. Results go to ~/ai-foundation-data/metrics/, without transcript contents or client code.

The plugin is part of the [AI Foundation](../../README.md) marketplace. Installation:

```bash
claude plugin marketplace add GUSILLUS/ai-foundation
claude plugin install af-metrics@ai-foundation
```

## Session history analyzer

Only reads Claude Code transcripts (`<CLAUDE_CONFIG_DIR>/projects/**/*.jsonl`, default `~/.claude`). Metric definitions — `docs/decisions/0002-metrics-baseline.md`.

```bash
npm run metrics:baseline              # baseline: baseline-<date>.md and .json
npm run metrics:baseline -- --since 2026-11-01 --anonymize
npm run metrics:inventory             # data description for schema analysis
npm run metrics:baseline -- --compare-mcp <server> --project <label> --since 2026-12-01   # MCP A/B
# or from the installed copy:
node <plugin folder>/scripts/analyze-history.ts [--events | --findings | --inventory | --compare-mcp <server> [--project <label>]] [--since YYYY-MM-DD] [--anonymize] [--config-dir <Claude Code folder>] [--out <report folder>]
```

Reports are written to `~/ai-foundation-data/metrics/`.

- **Baseline** contains aggregates only: counters, tokens, cost, names of tools, skills, subagents and models. No prompt or reply texts, file paths or commands. Project names are real (the last part of the working folder); `--anonymize` replaces them with `project-1`, `project-2`, … — for a report to share.
- **Inventory** describes the transcript structure: record types, keys without values, enums, versions. It has no project names — it can be shared for schema analysis after a Claude Code update.
- **Context and knowledge** (ADR 0004, item 9): tool result volume in characters, the count and volume of Read/Grep/Glob before the first edit in a session, which knowledge records the agent read (`project: branch/record` or `client: …` — without client or project names).
- **MCP A/B** (`--compare-mcp`, ADR 0004 §7): sessions with the MCP server available vs without, per arm — median tokens, cost, tool calls, Read/Grep/Glob before the first edit, edit rounds, and how often the server was called. Arms come from the transcript (`deferred_tools_delta` / `mcp_instructions_delta` attachments list the server's tools as added or removed); sessions where it was switched off mid-way are excluded. Verdict `keep` / `drop` / `not enough data` (under 4 sessions per arm). Writes `compare-<server>-<date>.md` and `.json`; contains the project label if `--project` is given.

## Friction log (hooks)

Three hooks feed and read the shared event log `~/ai-foundation-data/metrics/events.jsonl` (Stage 3 plan §4). The other plugins' hooks write their denials and degradations there through the shared runtime; `af-metrics` owns the file.

- `PostToolUseFailure` → a `friction` event with class `interrupt`, `user` (the user rejected the call), `hook-deny` (another hook blocked it; our own denials are already logged and skipped) or `error`.
- `PermissionDenied` → a `friction` event with class `permission`.
- `SessionStart` → once per day per machine, only when there is something to report, one line for the user: `last 24 h: 3 denials (secrets-bash 2, worktree-scope 1); 1 degraded; 5 tool failures (error 4, user 1); 2 review findings (acted 1, open 1); 7 days: acceptance 60%, false 20%`. Review findings come from `metrics/findings.jsonl` (written by `af-core` review); the 7-day rate appears once a finding in that window is decided.
- The same once-a-day start checks for last week's report `metrics/weekly-<monday>.md`; when it is missing, `scripts/weekly-report.ts` writes it in the background (the hook does not wait) and the line names the file. It holds the week's session totals (sessions, prompts, active hours, cost, edit rounds, denials, tool errors), hook events per project and rule, and review acceptance per pass — aggregates only. By hand: `node <plugin folder>/scripts/weekly-report.ts [--week <monday>]`.
- Plugin coherence (ADR 0007 G9): every session start compares the installed plugin set (ids, versions, enabled flags) with the last checked one. When it changed, `scripts/coherence-check.ts` runs in the background: it runs the other enabled plugins' `SessionStart` hooks in a sandbox (temporary HOME and project folder, 5 s each) and reads their output styles, then lists, per topic (language, response style, clarifying questions, subagents, commits, review, mandatory workflow), their sentences next to af-core's rules and output style in `metrics/coherence-<date>.md`. Keyword match, no model; you decide. The next start names the report once when it found a topic. MCP server instructions are not covered. By hand: `node <plugin folder>/scripts/coherence-check.ts [--print]`.

An event holds time, a short session id, the project label from the registry (`unregistered` otherwise), plugin, hook, kind, rule and tool name. No paths, tool input or error text. A per-week summary:

```bash
npm run metrics:baseline -- --events [--since YYYY-MM-DD]   # events-<date>.md
npm run metrics:baseline -- --findings [--since YYYY-MM-DD] # findings-<date>.md: review findings, acceptance per pass, rule, class, project
```

## Plugin, skill and MCP audit

The `plugin-audit` skill (`/af-metrics:plugin-audit`) or the script directly — read-only, removes nothing:

```bash
npm run metrics:audit                 # window — the last 30 days
npm run metrics:audit -- --all        # all available transcripts (first run)
node <plugin folder>/scripts/plugin-audit.ts [--days <n> | --since YYYY-MM-DD | --all] [--print] [--config-dir <folder>] [--claude-json <file>] [--out <folder>]
```

Report `plugin-audit-<date>.md` and `.json` in `~/ai-foundation-data/metrics/`. For every plugin, standalone MCP server and personal skill, agent or command: usage in the window (skills, subagents, slash commands, MCP calls and errors, our hooks' denials), estimated characters at start, conflicts with AI Foundation rules, and a verdict "keep / review / remove" with a reason. Thresholds — `THRESHOLDS` in `lib/audit.ts`.

- Sources: `installed_plugins.json` and `settings.json` in the Claude Code folder, installed plugin folders, `skills/`, `agents/`, `commands/` in the Claude Code folder, `~/.claude.json` (MCP server names and scope only — no `env`, headers or project paths).
- The "at start" estimate is based on descriptions in the skill, agent and command listing and on MCP instructions from transcripts. MCP tool schemas and hook context are not split by plugin — `/context` gives exact numbers, and the skill asks for its output.
- Conflicts are heuristics: a SessionStart or UserPromptSubmit hook next to `af-core`, PreToolUse on Read/Edit/Write next to the `af-controls` guard, a subagent mention in instructions, duplicate skill names across sources.

Version 0.6.0. Every change comes with a test and an entry in the root `CHANGELOG.md`.
