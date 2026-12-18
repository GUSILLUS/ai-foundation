---
name: setup
description: AI Foundation machine setup — check and apply the Claude Code user settings our plugins rely on (auto-compact window 300k, transcript retention 365 days, deny rules for destructive commands) and the optional `claude` launcher that picks the Claude account by folder.
when_to_use: After installing AI Foundation on a machine, when the user asks to set up or check the AI Foundation setup, or asks about the auto-compact window, transcript retention or the built-in deny rules, or wants a different Claude account (login, usage limits) per folder, or to renew an account token. Not for project registration — that is project-knowledge.
allowed-tools: Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/setup.ts *)
---

# setup

Checks and applies the Claude Code user settings AI Foundation relies on. Touches only its own keys in `~/.claude/settings.json` and adds its own `permissions.deny` rules (force push, hard reset, `git clean -f`, `git branch -D`, `npm publish`, `rm -rf` by absolute path, in the home folder or above the working folder); the user's own deny rules and everything else in the file are kept and never shown.

## Current state

!`node ${CLAUDE_PLUGIN_ROOT}/scripts/setup.ts`

## Steps

1. Show the tables above as is. If everything is `ok` (a launcher that is "not set up" counts as ok unless the user asked for it) — say so and stop. For the launcher, follow "Account by folder" below.
2. For each setting not `ok`, one line: what changes and why. If the current value `differs`, say the user's value will be replaced. For deny rules, list the rules to add as the script shows them, and say they block those commands outright (the user runs them by hand with `!` when needed).
3. Ask once for confirmation. Without a clear yes — write nothing.
4. On yes: `node ${CLAUDE_PLUGIN_ROOT}/scripts/setup.ts --apply`, then report the output and that it takes effect in the next session.
5. If the script says `settings.json` is invalid — do not edit the file yourself; tell the user to fix it by hand.

Never read or print other keys of `settings.json`: its `env` block may hold tokens.

## Account by folder (ADR 0009)

Optional: a `claude` launcher picks the Claude account from the folder a session starts in — a personal subscription for pet projects, the stored `/login` elsewhere. The table above shows its state when harness.json has an `accounts` key or the launcher is installed. Only the login and its usage limits change; history, settings and plugins stay shared. A token session has no claude.ai connectors and no Remote Control.

Never read, print or copy a token file, and never ask the user to paste a token into this session. The check only looks at whether each file exists, its mode and its age.

### Install

Do each step only after the user says yes to it; the user edits their own files.

1. Launcher files: `node ${CLAUDE_PLUGIN_ROOT}/scripts/setup.ts --install-launcher` writes `claude` (an `sh` shim) and `claude-account.ts` to `~/ai-foundation-data/launcher/` (or `$AF_DATA_DIR/launcher/`). Re-run it after an af-core update when the table says `differs`. Then run the check again: the herdr `worker` and `scout` templates show `differs` until `--apply` rewrites their program to the launcher's path (`hc run` does not use the shell profile's PATH).
2. PATH: the user adds this line at the end of the shell profile (`~/.bashrc`, `~/.zshrc`), so the launcher folder comes before `~/.local/bin`:
   `export PATH="$HOME/ai-foundation-data/launcher:$PATH"`
   herdr panes start a login shell from the same profile; a new shell or pane picks it up.
3. Map: the user adds the `accounts` key to `~/ai-foundation-data/config/harness.json` (the agent may not edit that file). The longest matching folder wins; a linked git worktree (herdr workers in `~/.herdr/worktrees/`) takes the rule of its main checkout first, and its own folder's rule only when the main checkout matches none; any other folder uses the stored `/login` login, and so does a matched account whose token file is missing or empty (with one stderr line):
   ```json
   "accounts": {
     "tokens": { "personal": "~/ai-foundation-data/accounts/personal.token" },
     "folders": { "~/pet": "personal" }
   }
   ```
4. Token: in a separate terminal (not with `!` here — the output would enter this session), the user runs `claude setup-token`, signs in with the personal account in the browser and copies the token it prints. Then saves it without echo and without shell history:
   `mkdir -p ~/ai-foundation-data/accounts && (umask 077; IFS= read -rs t && printf '%s\n' "$t" > ~/ai-foundation-data/accounts/personal.token; unset t)` — paste, Enter.
5. Check: run the check again; every row should be `ok`. In a mapped folder `claude auth status` shows `"authMethod": "oauth_token"`; outside it the stored login (`claude.ai`).

### Renew

A token lasts one year; the table shows the expiry counted from the day the file was written. Before it runs out: step 4 again (it overwrites the file), then start new sessions.
