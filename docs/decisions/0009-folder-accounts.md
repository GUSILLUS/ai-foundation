# 0009 — Claude account by folder

- **Status:** Accepted (2026-12-18)
- **Date:** 2026-12-18
- **Related:** ADR 0001 (Claude Code facts), ADR 0006 (Stage 3), ADR 0008 (workers, relay, guard); principles 2, 6, 8, 9, 10

## Context

The user works under two Claude subscriptions: a work account (stored `/login`) and a personal one for pet projects. Switching today means `/login` every time. Wanted: the account is chosen by the folder a session starts in, on every route (own shell, herdr pane, `worker.ts` worker, af-handoff relay restart). Only the login and its usage limits differ; history, settings, plugins and metrics stay shared in one `~/.claude`.

Facts (checked 2026-12-17/18, Claude Code 2.1.352; code.claude.com/docs/en/authentication, /cli-reference):

- Authentication precedence: `CLAUDE_CODE_OAUTH_TOKEN` (5) is used before the `/login` subscription login (7). Cloud provider vars, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `apiKeyHelper` rank above it.
- `claude setup-token` makes a one-year OAuth token (Pro, Max, Ultra, Team, Enterprise) and saves it nowhere.
- Live test: with the token set, `claude auth status` → `authMethod: oauth_token` (no email shown), a `-p` request succeeds, `/usage` shows the personal plan; without it the stored work login is unchanged (`claude.ai`, work email).
- A token session cannot fetch claude.ai connectors or use Remote Control; local MCP servers work. `--bare` ignores the token.
- An account cannot change inside a running session; a hook cannot switch it.
- `claude` is `~/.local/bin/claude`, a symlink the auto-updater moves to `~/.local/share/claude/versions/<v>`.

## Decision

1. **A `claude` launcher picks the account from the folder at start.** A small Node script (source `plugins/af-core/scripts/claude-account.ts`) resolves the session's cwd against a folder map, sets or clears `CLAUDE_CODE_OAUTH_TOKEN`, then execs the real `claude` with the same arguments, stdin and exit code.
2. **Map in the harness config.** `~/ai-foundation-data/config/harness.json`, key `accounts`: named accounts with a token file path, and folder rules; the longest matching folder prefix wins. No match → the stored `/login` login.
   ```json
   "accounts": {
     "tokens": { "personal": "~/ai-foundation-data/accounts/personal.token" },
     "folders": { "~/pet": "personal" }
   }
   ```
   The work account stays on the stored login, so its claude.ai connectors keep working.
3. **Isolation: an unmatched folder clears an inherited token.** A session started from a personal session in a work folder (a worker, a relay restart, a nested shell) must not keep the personal token.
4. **Installed by `af-core:setup`, not shipped as `bin/`.** Setup writes a shim in a folder placed before `~/.local/bin` on PATH (shell profile), and records nothing in the plugin root. The shim finds the real `claude` by skipping its own folder on PATH, never by a fixed version path.
   As built: `setup.ts --install-launcher` writes `<data>/launcher/claude` (a POSIX `sh` shim marked as ours) and `<data>/launcher/claude-account.ts`, a copy of the self-contained script, so a plugin update never moves the path the shim runs (a changed copy shows `differs` in the check). The shim runs `node` from PATH, else the one setup ran with; without node it runs the real `claude` unchanged. The script replaces itself with the real `claude` through `process.execve` (Node 22.15+; a child process elsewhere), `argv[0]` `claude`, so the process keeps its pid, signals and exit code and its cmdline reads `claude …`. The PATH line is shown to the user, never written.
5. **Every route uses the launcher.** Verified per route: interactive shell, herdr panes, `worker.ts` (`worker.command`), relay (`lib/relay.ts` program part). A route that bypasses PATH is pointed at the launcher explicitly.
6. **Token exception to "never read secrets".** Only the launcher reads a token file, and only to put it into the child's environment. It never logs, prints or copies the value; errors name the file, not the content. Agents stay blocked: the af-controls guard denies reads of the token files and Bash commands that would print the session's environment token.
7. **Degradation.** A missing or unreadable map → start `claude` unchanged; a missing or unreadable token file of a matched account → clear an inherited token and start on the stored login; either way a one-line stderr note naming the account and the file; never block starting a session.

## Not doing

- A second Claude home (`CLAUDE_CONFIG_DIR`): splits history, settings and metrics, which the user does not want.
- direnv or per-repo `.envrc`: misses non-interactive routes and puts files in client repositories.
- Switching inside a running session.
- Storing tokens in the repo or in `harness.json` itself.

## Consequences

- Personal sessions have no claude.ai connectors and no Remote Control.
- Tokens expire after one year; setup shows the expiry it knows (`loginExpiresAt` is not given for env tokens — the date the token was made is recorded instead) and how to renew.
- af-metrics counts all sessions together; telling accounts apart in metrics is not in scope.
- Later: the same map can give a client its own account (principle 8).

## Open for the builder — answered (2026-12-18)

- **herdr and `hc run`.** A pane opened by hand runs interactive bash, which reads `~/.bashrc`, so the PATH line covers it (checked: `$-` = `himBHs`, PATH from the profile). `hc run <program>` does not: the program gets the herdr server's PATH (`~/.local/bin` first, no profile) and not the caller's environment. Checked with a fake map and fake token in a temp data dir: `hc run … claude auth status` in a mapped folder → `authMethod: claude.ai`; the launcher's path → `oauth_token`; outside the folder both `claude.ai`. So the routes through `hc run` name the launcher explicitly: `setup` writes its path into the herdr `worker` and `scout` templates when it is installed (`worker.command` starting with a bare `claude`), which covers `worker.ts start` and `scout`; the af-handoff relay replaces a bare `claude` in the restart command with it (`<data>/launcher/claude` when executable). A Claude started through the launcher shows `claude --model haiku` as its cmdline and the real binary as its exe (checked), so the relay always sees a bare `claude`. The interactive shell route works through PATH (checked: `oauth_token` in the mapped folder, `claude.ai` outside).
- **Tool subprocesses.** Claude Code 2.1.352 passes its environment, `CLAUDE_CODE_OAUTH_TOKEN` included, to Bash, hooks and MCP servers unless `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` is set (its own help text: it "strips Anthropic and cloud provider credentials from subprocess environments and forces permission mode to `default`"); the scrub is not used because of that permission mode. The guard therefore blocks: Read and Bash on the `accounts` folder of the data dir and on every file `accounts.tokens` names (`secrets-file`, `secrets-bash`); `env`, `printenv`, `echo $…TOKEN` and `/proc/<pid>/environ` (already denied in any session by `secret-env` and `secrets-bash`); and, while the token is set, a new rule `account-token`: a shell expansion or a script's environment accessor of the variable, its name handed to an interpreter or `declare -p`, a whole-environment dump in a script (`process.env`, `os.environ`), `ps` with BSD `e`. `[ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]`, `env -u`, `unset` and text that only names it (a commit message) pass.
- **Degradation as built.** A missing or invalid map leaves the environment unchanged. A mapped folder whose account has no `accounts.tokens` entry, or whose token file is missing, unreadable, empty or not one line, removes an inherited token (it may belong to another account, item 3) and starts `claude` on the stored login; either way one stderr line names the account and the file. The real `claude` not found → exit 127 with a note. (Lead review 2026-12-18: an inherited token kept here would run the session on the wrong account.)
- **Linked worktrees.** `worker.ts` starts workers in `<worktreeDir>/<repo>/<branch>` (`~/.herdr/worktrees/…`), outside the folder the repository is mapped by. The launcher walks up from the start folder to the first `.git`; if it is a file `gitdir: <main>/.git/worktrees/<name>` (a linked worktree; a relative gitdir resolves from that folder), the main checkout `<main>` is matched first, and only when it matches no rule is the start folder's own match used. Main checkout first, so a broad rule such as `~` cannot give a worker of a narrower-mapped repository the wrong account (0.12.1). Only the file is read, git is not run, so the script stays self-contained. A `.git` folder (a main checkout) or a `.git` file pointing elsewhere (a submodule) adds nothing. Checked through `hc run` with a fake map, token and worktree. (Lead review 2026-12-18.)
- **Platforms.** Linux, macOS and WSL. Native Windows has no `sh` shim; not built.
