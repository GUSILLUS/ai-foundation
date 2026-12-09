---
name: plugin-audit
description: Audit installed Claude Code plugins, personal skills, agents and commands, and MCP servers — usage from transcripts, cost at session start, errors, conflicts with AI Foundation rules; verdict "keep / review / remove" with numbers.
when_to_use: When the user asks which plugins, skills or MCP servers are used, what can be removed, how much context they cost, or to assess a third-party plugin's contribution (e.g. superpowers). Not for installing new plugins.
argument-hint: "[--all | --days <n> | --since <YYYY-MM-DD>]"
allowed-tools: Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/plugin-audit.ts *)
---

# plugin-audit

Shows what of the installed things actually works and what only takes up context. The user decides on removal — one item at a time.

## Hard rules

- **Nothing is removed without confirmation.** Every item with the "remove" verdict is a separate question with a choice "Remove / Keep / Later" (AskUserQuestion). Without "Remove" do not run the command. A list of several items is not confirmed by a single "yes".
- **Never remove our `af-*` plugins.** For them — a conclusion only; changes are made in the AI Foundation repository.
- **Aggregates only.** Do not read transcripts, `~/.claude.json`, `settings.json` or MCP configs yourself — only the script's report. Never print `env` values, headers or tokens.
- **Personal items are moved, not deleted** — to `~/.claude/_removed/`, so they are easy to restore.

## Steps

1. Run the script with the user's arguments; without them — a 30-day window. The first audit on a machine (no `plugin-audit-*.md` in `~/ai-foundation-data/metrics/` yet) — with `--all`.

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/plugin-audit.ts [--all | --days <n> | --since <YYYY-MM-DD>]
   ```

   The script writes `plugin-audit-<date>.md` and `.json` and prints the path. Read the `.md`.
2. Ask the user to run `/context` and paste the output (the agent cannot run it). Compare its sections with the report's "at start" estimate; if they differ a lot — say so and trust `/context`.
3. The answer — short, with numbers:
   - summary: window, sessions, how many "remove / review / keep";
   - a table of "remove" and "review" only: name, uses, characters at start (from `/context` if available), reason;
   - for "review" — what exactly to check (conflict, MCP errors, disabled plugin); call heuristics (subagent mention, hook overlap) heuristics;
   - if the window is shorter than 14 days — say there is too little data for "remove".
4. For each "remove" — a separate question. After "Remove" run the command from the report (`claude plugin uninstall …`, `claude mcp remove … -s …`; for `local` scope — in the project folder the user names) or move the personal item to `~/.claude/_removed/`. Show the command's output after each action.
5. At the end — what was changed, what was postponed, and a reminder about `/reload-plugins` or a new session.

## Reading the verdicts

- **remove** — zero uses in a window ≥ 14 days (skills, agents, commands, MCP calls).
- **review** — disabled; empty plugin; MCP errors ≥ 5 and ≥ 20% of calls; rare (≤ 2) and expensive (≥ 2,000 characters at start); a conflict with our rules (a SessionStart or UserPromptSubmit hook next to af-core, PreToolUse on Read/Edit/Write next to the af-controls guard, a subagent mention, duplicate skill names).
- **keep** — used without remarks, or a hooks-only plugin without conflicts (the transcript does not show their work — say so).

A hooks-only plugin can be useful without any "usage" in the transcript: do not advise removing it based on zero.
