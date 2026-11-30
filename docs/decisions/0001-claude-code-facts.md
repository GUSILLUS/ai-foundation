# 0001 — Check against the Claude Code documentation

- **Status:** Accepted (facts and the "Consequences" proposals, 2026-11-20). Proposal 2 changed: the Node minimum is 22.18, not 24.12.
- **Date:** 2026-11-09
- **Source:** the official Claude Code documentation (code.claude.com/docs) and Node.js (nodejs.org/api/typescript), read 2026-11-09
- **Target platforms:** Windows and Linux from day one. Everything below is assessed for both; the differences between them are collected in the "Cross-platform" section.
- **Updated 2026-11-10:** open questions worked through (see the section of that name); added the results of a practical check of `claude plugin validate` and the transcript schema from a real file.
- **Version:** the documentation mentions features up to Claude Code v2.1.307. The main Windows machine has 2.1.321 — the newest as of 2026-11-10. Machine requirement — **Claude Code ≥ 2.1.321**; CI checks exactly this version (see "Consequences", item 4).

## Context

`docs/tech-start.md`, the "Check against the Claude Code documentation" section, lists 13 assumptions taken from a friend's experience or general knowledge. This file checks each against the official documentation. Marks:

- ✅ confirmed
- ⚠️ confirmed partially or with important nuances
- ❌ differs from the assumption

## Summary

| # | Item | Result | Key point |
| --- | --- | --- | --- |
| 1 | Format and paths of `marketplace.json` / `plugin.json` | ⚠️ | Paths match; `plugin.json` is optional, only `name` is required; Claude Code does not check semver and silently ignores unknown keys; files outside the plugin folder are not copied into the cache |
| 2 | Local loading for development | ✅ | `--plugin-dir ./plugins` loads all plugins in the folder; `/reload-plugins` after changes |
| 3 | Installing and updating from a git marketplace; built-in validation | ✅ | `claude plugin marketplace add` + `install`; auto-update for own marketplaces is off; there is `claude plugin validate --strict --json`, plus `plugin tag` and `plugin eval` |
| 4 | Hook events and input/output format | ✅ | All needed events exist, plus useful extra ones (`PostToolUseFailure`, `PostToolBatch`, `StopFailure`, `InstructionsLoaded`) |
| 5 | How a start hook adds context | ⚠️ | stdout or `additionalContext`; a hard limit of 10,000 characters |
| 6 | How a hook blocks an action and reports the reason | ✅ | exit 2 + stderr or `permissionDecision: "deny"` + a reason; failures do not block by default — this matches our principle 6 |
| 7 | Skill format and progressive loading | ✅ | `description` + `when_to_use` ≤ 1,536 characters; the skill listing budget — 1% of the context window; `SKILL.md` < 500 lines |
| 8 | Subagents: role, model, tools | ⚠️ | For **plugin** agents `permissionMode`, `hooks` and `mcpServers` are ignored |
| 9 | Rules with `paths:` globs | ❌ | The mechanism exists, but **a plugin cannot ship rules or `CLAUDE.md`** — only the project (`.claude/rules/`) or the user (`~/.claude/rules/`) |
| 10 | git worktree support | ✅ | Full built-in support; nothing to build ourselves |
| 11 | Session transcripts: where and in what format | ⚠️ | `~/.claude/projects/<project>/<session-id>.jsonl`, but the record format is **internal and undocumented**, and transcripts are kept only 30 days by default |
| 12 | Built-in OpenTelemetry | ✅ | Tokens, cost, tool results, denials, API errors; no file exporter |
| 13 | What built-in features already solve | — | See the separate section below |

## Details by item

### 1. Format and paths of manifests ⚠️

**Confirmed:**

- The marketplace — `.claude-plugin/marketplace.json` at the repository root. The marketplace root is the folder containing `.claude-plugin/`; relative paths resolve from it.
- The plugin manifest — `<plugin>/.claude-plugin/plugin.json`. Everything else (`skills/`, `commands/`, `agents/`, `hooks/hooks.json`, `.mcp.json`) lives at the plugin root, **not** in `.claude-plugin/` — components there are not loaded.
- The structure from `docs/tech-start.md` matches the documentation.

**Required fields:**

- `marketplace.json`: `name`, `owner` (with a required `owner.name`), `plugins`. A plugin entry: `name` and `source`.
- A relative `source` must start with `./` (e.g. `"./plugins/af-core"`), without `..` and without backslashes. Alternative — `metadata.pluginRoot: "./plugins"` and bare names (`"source": "af-core"`), since v2.1.239.
- `plugin.json`: **only `name`** (kebab-case). The manifest itself is optional: without it the name comes from the marketplace entry or the folder name.

**Differs from the assumptions:**

- Claude Code **does not check `version` for semver** — it is a string. Our `validate` checks semver.
- An unknown top-level key is silently dropped (a typo does not break loading). `claude plugin validate` shows it as a warning, `--strict` — as an error.
- `version` must not be set both in `plugin.json` and in the marketplace entry: `plugin.json` wins, and `validate` warns about the mismatch. If `version` is set, users get no new commits until the string changes. This matches our semver approach but makes the version bump a mandatory release step.
- **Files outside the plugin folder are not copied into the cache.** A script that reads `../shared` will not find it after installation from the marketplace. A component path that escapes the plugin root is rejected (`path escapes plugin directory`). Symlinks inside a marketplace are expanded on copy, but for a marketplace from a local folder only symlinks inside the plugin are kept, and on Windows symlinks need Developer Mode. **Conclusion: our "canonical file + copies + `sync --check`" decision is right; we do not use symlinks.**
- `CLAUDE.md` at the plugin root is **not loaded** as context (`validate` warns about it). Instructions in a plugin — only via skills.
- A top-level `bin/` folder in a plugin is added to `PATH`, but claude.ai and Cowork refuse to install a plugin that has one. Executable scripts — in `scripts/` or `hooks/`, called via `${CLAUDE_PLUGIN_ROOT}/...`.
- Path variables: `${CLAUDE_PLUGIN_ROOT}` (changes with every version — do not keep state there), `${CLAUDE_PLUGIN_DATA}` (`~/.claude/plugins/data/<id>/`, survives updates, deleted on uninstall), `${CLAUDE_PROJECT_DIR}`.

### 2. Local loading for development ✅

- `claude --plugin-dir <path>` loads a plugin for one session without installing it (id `<name>@inline`). The flag can be repeated.
- Since v2.1.265 `--plugin-dir ./plugins` loads **every subfolder with `.claude-plugin/plugin.json`** — i.e. all four `af-*` with one command. Passing the repository root does not work: `--plugin-dir` does not read `marketplace.json`, and the plugins in `plugins/` will not load, without any error.
- After changes on disk — `/reload-plugins` in the session. Changes only in `SKILL.md` text are picked up automatically; hooks, agents, `.mcp.json` need `/reload-plugins`.
- A session plugin silently replaces an installed one of the same name — handy for a sandbox, but worth remembering when diagnosing.
- Alternative — adding the repository as a marketplace from a local folder: plugins with a relative path load in place, changes are visible after `/reload-plugins` without a version bump. This must not be done for client projects (see "Consequences", item 3).
- There are also `CLAUDE_CODE_PLUGIN_DIRS` (v2.1.280+) and `claude plugin init` (creates a plugin in `~/.claude/skills/<name>/` that always loads — not suitable for us).

### 3. Installation, updates, validation ✅

**Installation:**

- `claude plugin marketplace add <owner/repo | git URL | local path>` → `claude plugin install af-core@<marketplace name>`. The marketplace name comes from `name` in `marketplace.json`, not from the repository name. It is registered in `extraKnownMarketplaces` in the user settings.
- A private repository: Claude Code runs `git` non-interactively with the machine's existing credentials (ssh-agent or a credential helper, e.g. `gh auth setup-git`). The marketplace has no token of its own.

**Updates:**

- Background auto-update for third-party marketplaces is **off by default**; it is enabled in `/plugin` → Marketplaces or via `autoUpdate` in `extraKnownMarketplaces`.
- Manually: `claude plugin marketplace update <name>` and `claude plugin update <plugin>@<marketplace>`; the new version takes effect after `/reload-plugins` or in a new session.
- An update is detected by comparing the computed version: first `version` from `plugin.json`, then from the entry, otherwise the commit SHA.

**Built-in tools that were not in the assumptions:**

- `claude plugin validate <path> [--strict] [--json]` — manifests, skill/agent/command frontmatter; exit codes 0/1/2, suitable for CI. For a folder with `marketplace.json` it checks the marketplace, but **does not open plugin files from other folders** — each plugin has to be validated separately.
- **Checked in practice** (2026-11-10, Claude Code 2.1.321, Linux, a clean `HOME` without any credentials or tokens):
  - `validate` **works without logging in** — in CI it is enough to install the CLI (`npm i -g @anthropic-ai/claude-code`).
  - It catches: an invalid `homepage`, broken YAML in a skill's frontmatter (error), an agent without `description` (warning → error with `--strict`), unknown manifest fields (warning).
  - **It does not catch:** `"version": "banana"` (semver is not checked) and a skill `description` of 1,700 characters (the 1,536 limit is not checked). Both checks stay with our `validate`.
  - Marketplace validation reads the `plugin.json` of plugins with a relative path, but skills and agents only when validating the plugin folder.
  - Checks for the Anthropic directory (README, LICENSE, icon) are printed separately. They do not affect the exit code unless `--profile directory` is passed. To avoid noise, each plugin has a `README.md` and `license` in `plugin.json`.
  - The `--json` output has stable fields `success`, `manifest.errors|warnings`, `contents[]` — suitable for parsing in `validate.ts`.
- `claude plugin tag <path>` — creates a git tag `<name>--v<version>` and checks that the versions in `plugin.json` and the marketplace match. Version ranges in inter-plugin dependencies are resolved by tags in exactly this format.
- `claude plugin eval` — runs scenarios from `evals/` in the plugin, compares with a run without the plugin, has a `tool_used: Skill` grader (whether the skill really fired). Every run is real model calls on the plan's quota.
- Inter-plugin dependencies: `dependencies` in `plugin.json` with semver ranges.

### 4. Hook events and format ✅

**The events we need exist:**

| Our need | Event | Details |
| --- | --- | --- |
| Session start | `SessionStart` | matcher: `startup`, `resume`, `clear`, `compact`, `fork` |
| Context compaction | `PreCompact` / `PostCompact` | matcher: `manual`, `auto` |
| `/clear` | `SessionEnd` (`clear`) + `SessionStart` (`clear`) | |
| Before/after a tool | `PreToolUse`, `PostToolUse`, `PostToolUseFailure` | matcher — the tool name |
| Stop | `Stop`, `SubagentStop`, `SessionEnd` | `StopFailure` — when a turn ended with an API error |

Useful extras: `PostToolBatch`, `PermissionRequest`, `PermissionDenied`, `UserPromptSubmit`, `InstructionsLoaded`, `SubagentStart`, `WorktreeCreate`/`WorktreeRemove`, `PreModelSwitch`.

**Input (JSON on stdin):** `session_id`, `prompt_id`, `transcript_path`, `cwd`, `permission_mode`, `effort`, `hook_event_name`; in a subagent — `agent_id`, `agent_type`; for tools — `tool_name`, `tool_input`, `tool_use_id`.

**Output:** an exit code + optionally JSON on stdout (`continue`, `stopReason`, `systemMessage`, `decision`/`reason`, `hookSpecificOutput`).

**Hook types:** `command`, `http`, `mcp_tool`, `prompt`, `agent` (experimental).

**Default timeouts:** 600 s for `command`/`http`/`mcp_tool`, and 30 s for `UserPromptSubmit`.

**The shell depends on the OS:** in shell form (`command` only) the string runs via `sh -c` on Linux and macOS, via Git Bash on Windows, and without Git Bash — via PowerShell. The `shell` field (`"bash"` or `"powershell"`) overrides the choice. Exec form (`command` + `args`) runs the program directly, **without any shell on any OS**, and `${CLAUDE_PLUGIN_ROOT}` is substituted into the arguments as a plain string. On Windows exec form needs a real `.exe`, not a `.cmd` shim (`node.exe` works). An example from the documentation:

```json
{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/scripts/format.js", "--fix"] }
```

The `timeout` field is in seconds. `SessionEnd` hooks share a 1.5-second budget (up to 60 s if a larger `timeout` is set explicitly). More — in the "Cross-platform" section.

In a plugin, hooks live in `hooks/hooks.json` under the `"hooks"` key in the same form as in `settings.json`.

### 5. How SessionStart adds context ⚠️

- Plain text on stdout (exit 0) or `hookSpecificOutput.additionalContext`. The text is wrapped in a system reminder and placed at the start of the conversation.
- **A 10,000-character limit** on `additionalContext`, `systemMessage` and stdout. Beyond that Claude Code saves the output to a file and passes only the path and the first 2,000 characters, and does not ask the agent to read the file. Critical context has to fit into the limit.
- `SessionStart` additionally accepts `initialUserMessage`, `watchPaths`, `sessionTitle`, `reloadSkills`.

### 6. How a hook blocks an action ✅

- **Exit 2:** stderr is the reason. For `PreToolUse` the call is blocked and Claude sees the reason; for `UserPromptSubmit` the prompt is blocked; for `Stop` the agent continues working. For `SessionStart`/`SessionEnd` only the user sees stderr.
- **JSON:** `hookSpecificOutput.permissionDecision: "deny"` + `permissionDecisionReason` (also `allow`, `ask`, `defer`; the input can be changed via `updatedInput`).
- **Degradation:** any other non-zero code, a missing script, invalid JSON or a timeout **do not block** the action — a hook error message appears in the transcript. An unhandled exception in Node exits with code 1, so by default this is safe degradation. Strict behavior is enabled by `onFailure: "block"` (v2.1.295+). **Matches principle 6**; the remaining rule is never to return exit 2 on a hook's internal error.

### 7. Skill format ✅

- `skills/<name>/SKILL.md`; frontmatter is optional, but `description` is recommended.
- Fields: `name`, `description`, `when_to_use`, `argument-hint`, `arguments`, `disable-model-invocation`, `user-invocable`, `allowed-tools`, `disallowed-tools`, `model`, `effort`, `context: fork` + `agent`, `background`, `hooks`, `paths`, `shell`.
- **Limits:** `description` + `when_to_use` are cut at **1,536 characters**. The list of names and descriptions of all skills has a budget of **1% of the context window**; on overflow the descriptions of the least used skills disappear first. `SKILL.md` — up to 500 lines, details in separate files.
- **Progressive loading:** at start — only the name and description; on invocation — the full `SKILL.md`, which stays in the conversation; supporting files — on demand, scripts are executed rather than loaded. After compaction the first 5,000 tokens of each skill are re-added, at most 25,000 in total — so the most important part must be at the start of the file.
- Plugin skills have a prefix: `/af-core:<skill>`.
- **Useful for "forcing skill use":** the `hooks` field in a skill's frontmatter applies from invocation to the end of the session. The documentation advises moving rules that must always apply into hooks rather than skill text.

### 8. Subagents ⚠️

**Confirmed:**

- An `agents/<name>.md` file with frontmatter. Only `name` and `description` are required. In a plugin the agent is called `af-core:<name>`; subfolders are added to the name.
- **Tool restrictions:** `tools` (allowlist) and `disallowedTools` (denylist, applied first). Without `tools` the agent inherits all tools. A specifier like `Bash(git push *)` in `disallowedTools` removes the whole tool; targeted bans are done with `permissions.deny` rules.
- **Model:** `sonnet`, `opus`, `haiku`, `fable`, a full id or `inherit`. Order: the call parameter → frontmatter → `CLAUDE_CODE_SUBAGENT_MODEL` → the main conversation's model. There are also `effort` and `maxTurns`.
- Subagents load the `CLAUDE.md` hierarchy, except the built-in Explore/Plan and agents with `omitClaudeMd: true`. They get neither the conversation history nor auto memory; there is a `memory` field for their own memory.
- Nesting — up to 3 levels, in parallel — up to 20 agents.

**Differs:** for **plugin** agents the `permissionMode`, `hooks` and `mcpServers` fields are **ignored**. Tester/security roles from a plugin cannot have their own permission mode or hooks. Restrictions are done via `tools`/`disallowedTools`, and hooks — at the plugin level, checking `agent_type` in the hook input.

### 9. Rules with `paths:` globs ❌

**The mechanism is confirmed:**

- `.claude/rules/**/*.md`; the `paths:` frontmatter is the only field Claude Code reads (a YAML list or a comma-separated string, globs with `**` and `{a,b}`).
- A rule without `paths` loads at start together with `.claude/CLAUDE.md`. A rule with `paths` — when the agent reads, writes or edits a matching file, including via `cat`/`head`.
- The user level — `~/.claude/rules/`, loaded in all projects; globs there are relative to the session's main working directory.
- A symlink to rules outside the project needs a one-time approval, and after it only rules **without** `paths` load.

**Difference from the assumption:** plugin components include neither rules nor `CLAUDE.md`. The principle "rules with `paths:` globs where possible" can only be implemented via the client repository's `.claude/rules/` (contradicts principle 2) or via `~/.claude/rules/` (global for all projects and all clients — contradicts principle 8).

**What a plugin can offer instead of rules:**

- skills with a `paths` field (activated for matching files, loaded on demand);
- a `SessionStart` hook (≤ 10,000 characters);
- an `InstructionsLoaded` hook for observation.

**Related facts:** `CLAUDE.md` — preferably up to 200 lines, `@path` imports — up to 4 levels of nesting (and they do not reduce the context cost), HTML comments `<!-- -->` are stripped before loading.

### 10. git worktrees ✅

- `claude --worktree <name>` / `-w` creates `.claude/worktrees/<name>/` on a `worktree-<name>` branch. There is a PR number variant (`--worktree "#123"`). The agent can enter a worktree itself via `EnterWorktree`. In the desktop app — a worktree option at session start.
- `.worktreeinclude` (`.gitignore` syntax) copies ignored files (`.env` etc.) into a new worktree.
- `worktree.baseRef`: `"fresh"` (from the remote default branch) or `"head"`.
- Cleanup: a clean worktree is deleted automatically; with unsaved work — a question on exit; for subagent worktrees — periodic cleanup by `cleanupPeriodDays`.
- Subagents with `isolation: worktree`.
- `WorktreeCreate`/`WorktreeRemove` hooks for non-git VCS.
- A worktree shares `.git`, project-level plugins, permissions and unindexed `.claude/skills|agents|commands` with the main checkout.
- A nuance for our hooks: `${CLAUDE_PROJECT_DIR}` stays on the main checkout, and the actual worktree path is in the `cwd` field of the input JSON.
- A nuance for principle 2: the documentation advises adding `.claude/worktrees/` to the project's `.gitignore`.

### 11. Session transcripts ⚠️

**Confirmed:**

- Path: `~/.claude/projects/<project>/<session-id>.jsonl`, where `<project>` is the working directory path with all non-alphanumeric characters replaced by `-`. Names longer than 200 characters are cut with a hash.
- `CLAUDE_CONFIG_DIR` changes the location.
- Each line is a JSON object of a message, a tool call or metadata.
- Hooks get `transcript_path`.
- The project folder name depends on the OS. By the character replacement rule `D:\Pet Projects\ai-foundations` gives roughly `D--Pet-Projects-ai-foundations`, and `/home/ivan/ai-foundations` — `-home-ivan-ai-foundations` (an inference from the rule, not an example from the docs). The analyzer must not reconstruct the path from the folder name; the real path comes from the records' own fields.

**Differs:**

- **The record format is internal and changes between versions** — the documentation explicitly warns that scripts parsing it may break on any release. The fields with tokens, tool calls and errors are **not documented**. They have to be determined from real files, with the parser tolerant to missing fields, with fixtures of several versions.
- **Retention — 30 days by default** (`cleanupPeriodDays`). A baseline "from the existing transcripts" covers at most the last month, and part of the history disappears every day.
- Desktop app and Cowork transcripts have a separate retention (`desktopSessionCleanupPeriodDays`) and separate storage — a separate open question.

**Official structured interfaces:**

- `claude -p --output-format json|stream-json` — usage and cost of a run;
- `claude -p --resume <id>`;
- `transcript_path` in hooks (e.g. archiving in `SessionEnd`);
- the Agent SDK.

**Schema from a real transcript** (2026-11-10). Source — a transcript of a Cowork session in the cloud: 117 `assistant` records and 81 tool results; the Claude Code version changed mid-session from 2.1.319 to 2.1.321. The documentation does not guarantee the schema, so this is a working hypothesis for the analyzer, to be confirmed on transcripts from the Windows machine.

| What we count | Where it is |
| --- | --- |
| Record type | `type`: `user`, `assistant`, `system`, `attachment`, `cost-state`, `ai-title`, `last-prompt`, `mode`, `tools-used`, `queue-operation` etc. |
| Session, time, version | `sessionId`, `timestamp`, `version` — in **every** record; `entrypoint` (e.g. `remote_cowork`), `cwd`, `gitBranch` |
| Model call tokens | `assistant` → `message.usage.input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens_details.thinking_tokens`; model — `message.model`; key — `message.id` / `requestId` |
| Tool call | `assistant` → `message.content[]` with `type: "tool_use"`, fields `id`, `name` (inputs are in `input`, we do not read them) |
| Tool result and error | `user` → `message.content[]` with `type: "tool_result"`, fields `tool_use_id`, `is_error` |
| Permission decision (denied actions) | `user` → `permissionDecision.decision` (`accept`/…), `.source` (`config`, `user_temporary`, …) |
| Session cost | `cost-state` → `totalCostUSD`, `totalDuration`, `totalLinesAdded/Removed`, `modelUsage.<model>.{inputTokens, outputTokens, cacheReadInputTokens, costUSD, …}`. These are cumulative snapshots, so the **last** one in the session is taken |
| Hook activity | `system` with `subtype: "stop_hook_summary"` → `hookCount`, `hookErrors[]`, `hookInfos[].durationMs`, `preventedContinuation` |
| Subagents | `isSidechain`; subagent transcripts are separate files |

Pitfalls found on real data:

- **Tokens are duplicated:** one model response is written as several lines, one per content block (thinking, tool_use, text), and each line carries the same `usage`. Here 117 `assistant` records corresponded to only 51 unique `message.id`s. Sum by unique `message.id`, otherwise tokens are inflated roughly twofold.
- **The transcript contains personal and client data:** full tool inputs, file contents and the user's e-mail in attachments. The analyzer reads only the listed fields and never prints content — only aggregates, as the stage 1 criterion requires. The same applies to fixtures in git — see "Consequences", item 9.

### 12. Built-in telemetry (OpenTelemetry) ✅

**Enabling:** `CLAUDE_CODE_ENABLE_TELEMETRY=1`. Metric exporters — `otlp`, `prometheus` (`localhost:9464/metrics`), `console`; events — `otlp`, `console`. **There is no file exporter:** local storage needs a receiver, e.g. the OpenTelemetry Collector.

**Metrics:**

- `claude_code.session.count`;
- `token.usage` (input/output/cacheRead/cacheCreation);
- `cost.usage` with attributes `skill.name`, `plugin.name`, `agent.name`, `mcp_server.name`;
- `lines_of_code.count`, `commit.count`, `pull_request.count`;
- `code_edit_tool.decision`, `active_time.total`.

**Events:**

- `user_prompt`, `assistant_response`;
- `api_request` (tokens, `cost_usd`, duration), `api_error`;
- `tool_decision` (accept/reject, the decision source, including `hook`);
- `tool_result` (`success`, `error_type`, duration);
- `safety_event` — denials, permission prompts, hook blocks; v2.1.307+.

The documentation mentions a `subagent_completed` event, but we have not seen its attributes.

**Privacy by default:** prompt, response, command and path text is not sent until `OTEL_LOG_*` is enabled. Good for client data.

**Conclusion:** OTel covers almost everything the analyzer was to count (sessions, tokens, cost with attribution to skills and plugins, tool calls, errors, denied actions), and does it with a stable documented contract. But data flows only **from the moment it is enabled** — telemetry does not give a historical baseline. It gives no approximate estimate of edit rounds directly.

### 13. What built-in features already solve

| Our plan | Built-in | What we do |
| --- | --- | --- |
| Checking manifests and skill frontmatter in `validate` | `claude plugin validate --strict --json` | Call it in `npm run validate` for the marketplace and each plugin separately; semver, the `af-` prefix, `sync --check`, inter-plugin references, secrets, `tsc` stay ours |
| Git tags for releases | `claude plugin tag` (`<name>--v<version>`) | We take this tag format |
| Dependencies with a minimum version | `dependencies` with semver ranges | We use the standard one |
| Skill scenarios and bypass tracking | `claude plugin eval` (`tool_used: Skill`, a baseline without the plugin) | Skill scenarios are written as eval cases, not our own log format |
| Usage metrics | OTel; `/usage` (attribution to skills, agents, plugins over 24 h / 7 days); `/insights` (an HTML report over ≤ 200 sessions: friction, errors, advice) | The history analyzer — only for the historical baseline; after that — from OTel |
| Worktrees | `--worktree`, `isolation: worktree`, `.worktreeinclude` | We build none of our own |
| Instruction audit | `/doctor prompt-audit`, warnings about `CLAUDE.md` size | We use it |
| Context init | `/init` (`CLAUDE_CODE_NEW_INIT=1`) | Our init is needed only for the external storage and requirement sources |
| Plugin secrets | `userConfig` with `sensitive: true` → the system credential store | Fits plugin settings, but it is one value per plugin, **not per client** — we do client isolation ourselves |
| Hooks in TypeScript | Mods — JS/TS handlers inside the Claude Code process (v2.1.287+), with `claude plugin test` | Not taken at stage 1: they run without a sandbox with full rights. Recorded as a candidate for later |

## Reference: TypeScript in Node without a build

Checked against nodejs.org/api/typescript:

- Type stripping is enabled by default from **Node 22.18 / 23.6**, stable from **24.12 / 25.2**.
- Node does not read `tsconfig.json`.
- Not supported: `enum`, `namespace` with code, parameter properties, import aliases, decorators.
- `.ts` extensions in imports are mandatory.
- Types are imported only via `import type`.
- `.ts` in `node_modules` is not executed.
- Recommended `tsconfig` for `tsc --noEmit`: `erasableSyntaxOnly`, `verbatimModuleSyntax`, `rewriteRelativeImportExtensions`, `module: nodenext`.

Plugin hooks run with whatever `node` is on the machine's `PATH`. If there is no `node`, it is a non-blocking hook error, i.e. safe degradation.

## Cross-platform: Windows and Linux

Documentation facts where behavior depends on the OS:

| Topic | Windows | Linux |
| --- | --- | --- |
| Shell for command hooks in shell form | Git Bash if installed, otherwise PowerShell | `sh -c` |
| Hook exec form | no shell | no shell |
| Hook exec form (`args`) | only a real `.exe` | any executable |
| Backslash in component paths and `source` | works | the path is **rejected** (the component does not load) |
| Symlinks | need Developer Mode or elevated rights | work |
| A plugin's `command` source | via `cmd.exe`; `link` mode is forbidden | via `sh`; `link` is allowed |
| UNC paths (`\\server\share`) | not loaded for rules/`CLAUDE.md`, forbidden for `command` sources | — |
| OS credential store | Windows Credential Manager | Secret Service (libsecret); may be absent on a machine without a graphical session |
| Where Claude Code keeps its own login | `%USERPROFILE%\.claude\.credentials.json`, protected by profile permissions | `~/.claude/.credentials.json` with `0600` permissions |

What follows for us:

- **Paths** in manifests and `hooks.json` — forward slashes only. In code — only `node:path` and `os.homedir()`, no hard-coded `\` or `/` and no `~` in strings.
- **Hooks are called in exec form** (`node` + the path to the `.ts` in `args`) so as not to depend on Git Bash, PowerShell or `sh` and their quoting rules. The syntax is checked — see item 4.
- **No bash scripts as logic.** Thin wrappers, if needed, must exist for PowerShell too, or not at all.
- **File name case:** Linux distinguishes `Context.md` and `context.md`, Windows does not. Names and links — always lower case (kebab-case already ensures that).
- **Line endings:** `.gitattributes` with `* text=auto eol=lf`, so hook fixtures and `sync --check` comparisons do not break because of CRLF on Windows.
- **No symlinks** at all — another argument for copies + `sync --check`.
- **Secrets:** an abstraction over the keychain with two implementations; without an available keychain — a fallback folder per client with owner-only permissions: `~/.config/ai-foundation/secrets/<client>/` or `%APPDATA%\ai-foundation\secrets\<client>\`, outside `~/ai-foundation-data/` (that folder is backed up) and excluded from backup (see "Open questions", item 7).

## Consequences and accepted changes

1. **Delivery to machines — closed as "Accepted":** a git marketplace + `claude plugin marketplace add` / `install`; auto-update enabled manually on my machines; a release = bumping `version` in `plugin.json` (only there, not in the marketplace) + `claude plugin tag`.
2. **Minimum Node version:** 22.18+ (changed at approval: the main machine has Node 22.22.2, and from 22.18 type stripping is on by default without warnings). CI checks Node 22 and 24. Node 22 support ends in April 2027 — before that the minimum goes up to 24. `tsconfig` with `erasableSyntaxOnly` + `verbatimModuleSyntax`, so `tsc --noEmit` catches incompatible syntax.
3. **Development:** `claude --plugin-dir ./plugins` in a sandbox. Client machines add the marketplace from git, **not** from a local folder: a local folder loads the working copy in place and ignores versions.
4. **`npm run validate`** calls `claude plugin validate --strict` for `.` and for each `plugins/af-*` with `--json` and parses the result. `validate` works without authentication (checked), so CI only needs the CLI installed. Semver and skill description length are checked by our code.
   - **Two different versions — two different roles.** The requirement for the machines where the plugins run is a lower bound: **≥ 2.1.321**, since local Claude Code updates itself and will always be newer. CI is a test bench, and it must check a **specific** version: "≥" when installing from npm means "the newest at run time", i.e. the same floating CI. The pinned CI version equals the lower bound, so we are guaranteed to check the oldest one we support.
   - **Early signal:** a second, non-blocking CI job on `@latest` (weekly or on every push). Its failure does not break the build but means "time to bump the version deliberately".
   - **The CLI version in CI is pinned exactly:** `npm i -g @anthropic-ai/claude-code@2.1.321`, no `latest` and no ranges. Validator formats and rules change between releases, and a floating version may break CI without any change in our code. The version lives in one place (`package.json` → `config.claudeCodeVersion`), so CI and the docs take it from there.
   - **A version bump is a deliberate step** in a separate commit: update the pinned version, run `validate` and the analyzer tests, review the Claude Code changelog for changes in manifests, hooks and the transcript format, record it in `CHANGELOG.md`. The lower bound for machines goes up with it.
   - Locally Claude Code updates itself, so a developer machine may be newer than CI. The difference is acceptable; if a local `validate` gives a different result than CI, it is a signal to bump the pinned version.
5. **Hooks:** every hook has an explicit short `timeout`; exit 2 only for deliberate blocking; an internal error → exit 0 + a degradation message. The project path comes from `cwd`, not from `${CLAUDE_PROJECT_DIR}` (because of worktrees). Fixture tests cover both Git Bash and PowerShell launches on Windows.
6. **Context at start** fits into 10,000 characters; the `context.md` template is designed for this limit.
7. **`paths:` rules** — revise the architecture rule in `CLAUDE.md`. Proposal: "persistent context is a budget: conditional instructions — skills with `paths`; mandatory rules — hooks". Options with the client repo's `.claude/rules/` or `~/.claude/rules/` — only by a separate decision.
8. **Roles** (tester, security) as plugin agents: restrictions via `tools`/`disallowedTools`; hooks and MCP — at the plugin level, filtered by `agent_type`.
9. **History analyzer:** read `~/.claude/projects/**/*.jsonl` tolerantly to the format, per the schema in item 11. Sum tokens by unique `message.id`. Label fixtures with the `version` field from the records themselves.
   - **Fixtures are synthetic or scrubbed only.** Fixtures go into git, so a real transcript from a client project is unacceptable there, not even one and not even partially. Fixtures are built from real files only as a structural sample: all values are replaced with made-up ones (`cwd: "/fixtures/project-a"`, a generated `sessionId`, `message.content` with placeholder text), and `tool_use.input`, `tool_result` content and attachments (`attachment`) are empty or a placeholder.
   - **`validate` checks fixtures** (`plugins/*/tests/fixtures/**`) and fails if it finds:
     - e-mail addresses;
     - absolute paths outside the allowed `/fixtures/` prefix — Windows (`X:\`, `\\server\`), Linux and macOS (`/home/`, `/Users/`, `/root/`), `~/ai-foundation-data`;
     - non-empty `tool_use.input`, `tool_result` or attachment content other than the agreed placeholder;
     - token- or key-like strings (the same check as "Secrets" for the whole repo).
   - The check works as an allow-list, not only as a search for forbidden patterns: only fields from the item 11 schema and placeholder values are allowed; everything else is an error. This way a new field in a future transcript format cannot slip into git unnoticed.
   - **Raise `cleanupPeriodDays` right now** (e.g. to 365; the minimum is 1, and cleanup cannot be disabled), so history does not disappear before the analyzer exists. After the baseline, move to OTel.
10. **Worktrees in client repos:** add `.claude/worktrees/` not to `.gitignore` (that changes the repository) but to `.git/info/exclude` (local, not committed).
11. **CI on two OSes from the first stage:** a GitHub Actions matrix `ubuntu-latest` + `windows-latest` for `npm run validate`. This changes the line in `docs/tech-start.md` ("CI — GitHub Actions on Linux; macOS later"): Windows is added right away, macOS — later, as before. The stage 1 readiness criteria get the item "checks pass on Windows and Linux, plugins install on both".
12. **Manual hook checks** in a sandbox — on both OSes (WSL or a VM is enough for Linux), since the shells that run hooks differ.

## Open questions

Worked through 2026-11-10. Marks: ✅ closed, ◐ partially closed, ⏸ postponed.

| # | Question | State | Answer / what is left |
| --- | --- | --- | --- |
| 1 | Claude Code version: installed and minimum | ◐ | Minimum — **≥ 2.1.321**. Technically the needed features appeared earlier (the plugins folder in `--plugin-dir` — 2.1.281, marketplace validation together with plugins — 2.1.289), but everything was checked only on 2.1.321, so the minimum equals the version we test on. The minimum goes up together with the pinned CI version. The main Windows machine has 2.1.321 (2026-11-10). Left: check the Linux machine when it comes into use |
| 2 | `claude plugin validate` in CI without login | ✅ | Works without any credentials — see item 3 |
| 3 | Delivering client context into the session | ⏸ | This is af-core design, and stage 1 has no functional skills. Options are recorded in item 9 and "Consequences", item 6; the decision — a separate ADR before af-core (became ADR 0004) |
| 4 | Transcript field schema | ✅ | Determined from a real file (item 11) and confirmed by the inventory on the Windows machine 2026-11-20: 63 files, 60,959 records, 0 invalid, 27 Claude Code versions (2.1.260–2.1.329). The token, tool, error and permission fields match; additionally there are types `api-request`, `api-request-blob` (a copy of the conversation — not counted in metrics), `api-request-shape`, `permission-mode`, `session-owner`, `file-history-delta`, `custom-title`, `agent-name`. Details — ADR 0002, "Inventory results" |
| 5 | Desktop app and Cowork transcripts | ✅ | Desktop sessions are in the same `~/.claude/projects/` with `entrypoint: "claude-desktop"` (inventory on Windows, 2026-11-20). There are no local Cowork transcripts: cloud sessions write the transcript in the cloud environment. History on Windows goes back to 10.09.2026 — longer than 30 days |
| 6 | Hook shell on Linux without bash | ✅ | The question goes away: shell form on Linux goes via `sh -c`, and we use exec form, which needs no shell on any OS — see item 4 |
| 7 | Keychain on Linux without a graphical session | ✅ (proposal) | Claude Code itself on Linux keeps its login in `~/.claude/.credentials.json` with `0600` permissions, and on Windows — in a file protected by profile permissions. Proposal: the OS store when available (Credential Manager, Secret Service), otherwise a folder per client with owner-only permissions — `~/.config/ai-foundation/secrets/<client>/` or `%APPDATA%\ai-foundation\secrets\<client>\`; not in `~/ai-foundation-data/`, since that folder goes into the system backup (clarified 2026-11-21). The concrete keychain access mechanism is chosen when we get to secrets (not stage 1) |

## Sources

- [Marketplace reference](https://code.claude.com/docs/en/plugins/marketplace-reference)
- [Plugin manifest reference](https://code.claude.com/docs/en/plugins/manifest-reference.md)
- [Add components to a plugin](https://code.claude.com/docs/en/plugins/components.md)
- [Plugin loading reference](https://code.claude.com/docs/en/plugins/loading)
- [Plugin commands reference](https://code.claude.com/docs/en/plugins/cli-reference)
- [Create a Claude Code plugin](https://code.claude.com/docs/en/plugins/create.md)
- [Host and maintain a marketplace](https://code.claude.com/docs/en/plugins/host-marketplace.md)
- [Test plugins with evals](https://code.claude.com/docs/en/plugin-evals.md)
- [Hooks reference](https://code.claude.com/docs/en/hooks.md)
- [Skills](https://code.claude.com/docs/en/skills.md)
- [Subagents](https://code.claude.com/docs/en/sub-agents.md)
- [Memory, CLAUDE.md and rules](https://code.claude.com/docs/en/memory.md)
- [Worktrees](https://code.claude.com/docs/en/worktrees.md)
- [Manage sessions](https://code.claude.com/docs/en/sessions.md)
- [Monitoring (OpenTelemetry)](https://code.claude.com/docs/en/monitoring-usage.md)
- [Manage costs](https://code.claude.com/docs/en/costs.md)
- [Commands](https://code.claude.com/docs/en/commands.md)
- [Authentication — credential management](https://code.claude.com/docs/en/authentication)
- [Explore the .claude directory](https://code.claude.com/docs/en/claude-directory.md)
- [Mods overview](https://code.claude.com/docs/en/plugins/mods/overview.md)
- [Node.js: Modules — TypeScript](https://nodejs.org/api/typescript.md)
