# af-controls

Safety barriers and a hook library for AI Foundation.

Controls and checks: hooks that protect against dangerous actions and reading secrets. Every hook degrades safely: if it cannot run its check, it says so and does not block work. The plugin depends on nothing.

The plugin is part of the [AI Foundation](../../README.md) marketplace. Installation:

```bash
claude plugin marketplace add GUSILLUS/ai-foundation
claude plugin install af-controls@ai-foundation
```

## Hooks

| Hook | Event | What it does |
| --- | --- | --- |
| `guard` | `PreToolUse` (Read, Bash, Edit, Write, MultiEdit, NotebookEdit, Agent) | One entry point for every barrier; the first rule that matches denies, and the reason starts with its id. Replaces `env-guard` (0.2.x). Rules below |
| `turn` — drift | `Stop`, `UserPromptSubmit` | At the end of a turn stores the repo state (top, HEAD, `git status`) for the session. At the next prompt, if the tree changed in between — another session, a merge, an editor — tells the agent to re-read files before editing, with `HEAD moved: a → b` and up to 20 changed paths (gone ones marked `(reverted)`). In a herdr worker worktree with uncommitted changes, one line for the user per session. Outside a repo it does nothing |
| `turn` — review trigger | `Stop`, `UserPromptSubmit` | At each prompt stores the working tree id (`git add -A` in a copy of the index). When a turn ends having changed the tree, and the changes since HEAD are ADR 0003 level ≥ 2 and that tree has not passed `/af-core:review`, blocks the stop once and asks to stage the task's files and run the review (or to say in one line that the task is not finished or the changes are not the agent's). Once per tree per session; level 0–1 changes on top of an asked tree do not ask again. Off with `review.gate: false`; outside a repo, before the first commit or on any git error it does nothing |

### Guard rules

| Rule | Denies | Allows |
| --- | --- | --- |
| `secrets-file` | Read/Edit/Write/MultiEdit/NotebookEdit of `.env`, `.env.*`, `*.env`, `.envrc`, private SSH keys (`.ssh/id_*`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, age `keys.txt`, `.netrc`, `.pgpass`, `.git-credentials`, `/proc/*/environ`; token files in the home folder (`~/.aws/credentials`, `~/.claude/.credentials.json`, `~/.config/gh/hosts.yml`, `~/.docker/config.json`, `~/.kube/config`, `~/.npmrc`, `~/.pypirc`, gcloud, Azure, Terraform); `~/.gnupg/`, `~/.password-store/`; anything under `~/.config/ai-foundation/secrets/` | `.env.example`, `.sample`, `.template`, `.dist`, `.defaults`; `*.pub`; a project's own `.npmrc` |
| `secrets-bash` | a Bash command whose words name such a file (`cat .env`, `source ./.env`, `< .env`, `bash -c "cat .env"`, RTK-rewritten commands) | heredoc bodies, `jq` filters, values of `--exclude`, `--include`, `-name`, … (patterns, not paths), text with spaces that mentions such a file (messages, titles, patterns, inline scripts). A path with spaces is checked when a file-reading program or a redirection gets it, or when it begins like a path (`/`, `~/`, `./`, `$HOME/`, `C:/`) |
| `secret-command` | commands that print secrets, from `guard.secretCommands` in `~/ai-foundation-data/config/harness.json` — defaults cover `pass`/`gopass` (any entry), 1Password, Bitwarden, libsecret, macOS keychain, `gpg`/`age`/`sops` decryption, Ansible Vault, HashiCorp Vault, AWS/GCP/Azure secret and token reads, `kubectl get secret`, Doppler, Infisical, Heroku, Railway, `gh auth token`, `git credential fill`. Flags in a prefix match anywhere (`gpg -d`), the other words as a run of positional words (`aws --profile p secretsmanager get-secret-value`). A list in the config extends the defaults | `guard.secretCommandsAllow` (defaults: `pass`/`gopass` `ls`, `find`, `git`, `init`, …; bare `pass`), other subcommands (`op whoami`, `gpg --list-keys`) |
| `secret-env` | environment dumps — bare `env`, `printenv` (all, or a variable named like a token), `export -p`, `declare -x`, bare `set` — and `echo`/`printf` of a `$…TOKEN`/`SECRET`/`PASSWORD`/`API_KEY`… variable | `env VAR=1 cmd`, `printenv PATH`, `export FOO=1`, using a token variable in a command (`curl -H "…$TOKEN"`) |
| `managed-config` | changes by Edit/Write/MultiEdit — the edit is replayed on the file and the result compared — to what a Claude Code settings file (user `settings.json` / `settings.local.json`, any project `.claude/settings*.json`) grants: `hooks`, `disableAllHooks`, `permissions.allow` / `defaultMode` / `additionalDirectories`, removing a `permissions.deny` or `ask` entry, `enabledPlugins`, `extraKnownMarketplaces`, MCP approval keys, helper commands (`apiKeyHelper`, …), and the keys `/af-core:setup` manages; MCP servers in `~/.claude.json` or a project `.mcp.json`; any edit under `~/.claude/hooks/`, `~/.claude/plugins/cache/` or of `~/ai-foundation-data/config/harness.json`. Bash writes to those files (`>`, `tee`, `mv`, `sed -i`, the destination of `cp`) are denied whatever they change | other settings keys (`model`, `statusLine`, other `env` keys); adding a deny rule; reading or copying the files out |
| `worktree-scope` | in a herdr terminal whose `cwd` is inside `<worktreeDir>/<repo>/<name>`: edits outside that worktree | the worktree, `/tmp`, `$TMPDIR`, `~/.claude/projects`, handoff folders in `~/ai-foundation-data` (not the registry, config or knowledge) |
| `sleep-poll` | a foreground `while`/`until`/`for` loop with `sleep`, also inside `bash -c` | the same with `run_in_background`; loops in a heredoc |
| `hc-run` | `hc run` of `claude` (also after `env A=1`) or a role template without `--rm`, with `--no-parent` or `--on`; for any program: `herdr.space` without `herdr.tab`, a space from a shell expansion, or a space that is neither `wt-…` nor this terminal's own. Options parsed as in `hc` 0.1.23 (`--timeout`, `--parent` take a value) | correct calls; non-Claude programs without labels |
| `hc-send` | `hc send <t> /<word>` — it arrives as chat text (options `--if`, `--timeout` skipped with their values) | plain text |
| `review-gate` | `git commit` of staged changes at ADR 0003 level ≥ 2 whose tree has not passed `/af-core:review`; `git commit -a` or with paths when the unstaged changes are level ≥ 2; any commit while the index has merge conflicts (`git add x && git commit` is checked before `add` runs: commit separately). `git.exe` counts as `git`; a `cd` earlier in the same call moves the check to that repository, and where the folder cannot be read from the text the session's folder is checked too | levels 0–1; a tree that passed; `--dry-run`; `review.gate: false` in `harness.json`; any git or record error (degrades) |
| `agent-in-herdr` | the built-in Agent tool in a herdr lead session, inside a git repository or not; the denial sends the session to visible scouts, several in parallel (af-core gives it the command at start) — only with `guard.agentInHerdr: true` in `harness.json` (off by default until lead and workers exist) | outside herdr; in workers |

The shell reader drops heredoc bodies, splits on `;`, `|`, `&`, `&&`, `||`, newlines, subshells and command substitutions outside quotes, drops keywords, assignments and wrappers before the program name, and reads the scripts of `sh -c '…'` / `bash -lc` / `eval` as commands too (three levels deep). It is still not a security boundary: an obfuscated command (`base64 -d | sh`, variables built at run time) slips past; review and the built-in deny rules cover the rest. Decisions are pinned by `tests/cases.jsonl` (every deny has an allow twin; herdr calls use a stub `hc`; the sandbox lives outside `/tmp`, which the guard allows).

If a hook cannot run its check (broken input, internal error, herdr unreachable), it does not block the action and shows a "check skipped" warning.

Every denial and every skipped check is also written as one line to `~/ai-foundation-data/metrics/events.jsonl` (rule, plugin, hook, tool, project label — never the file path or tool input); see `docs/stage-3-plan.md` §4.

Version 0.3.1. Every change comes with a test and an entry in the root `CHANGELOG.md`.
