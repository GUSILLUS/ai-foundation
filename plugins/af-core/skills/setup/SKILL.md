---
name: setup
description: AI Foundation machine setup — check and apply the Claude Code user settings our plugins rely on (auto-compact window 300k, transcript retention 365 days, deny rules for destructive commands).
when_to_use: After installing AI Foundation on a machine, when the user asks to set up or check the AI Foundation setup, or asks about the auto-compact window, transcript retention or the built-in deny rules. Not for project registration — that is project-knowledge.
allowed-tools: Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/setup.ts *)
---

# setup

Checks and applies the Claude Code user settings AI Foundation relies on. Touches only its own keys in `~/.claude/settings.json` and adds its own `permissions.deny` rules (force push, hard reset, `git clean -f`, `git branch -D`, `npm publish`, `rm -rf` by absolute path, in the home folder or above the working folder); the user's own deny rules and everything else in the file are kept and never shown.

## Current state

!`node ${CLAUDE_PLUGIN_ROOT}/scripts/setup.ts`

## Steps

1. Show the table above as is. If everything is `ok` — say so and stop.
2. For each setting not `ok`, one line: what changes and why. If the current value `differs`, say the user's value will be replaced. For deny rules, list the rules to add as the script shows them, and say they block those commands outright (the user runs them by hand with `!` when needed).
3. Ask once for confirmation. Without a clear yes — write nothing.
4. On yes: `node ${CLAUDE_PLUGIN_ROOT}/scripts/setup.ts --apply`, then report the output and that it takes effect in the next session.
5. If the script says `settings.json` is invalid — do not edit the file yourself; tell the user to fix it by hand.

Never read or print other keys of `settings.json`: its `env` block may hold tokens.
