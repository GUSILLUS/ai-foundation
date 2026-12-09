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
| `drift` | `Stop`, `UserPromptSubmit` | At the end of a turn stores the repo state (top, HEAD, `git status`) for the session. At the next prompt, if the tree changed in between — another session, a merge, an editor — tells the agent to re-read files before editing, with `HEAD moved: a → b` and up to 20 changed paths (gone ones marked `(reverted)`). In a herdr worker worktree with uncommitted changes, one line for the user per session. Outside a repo it does nothing |

### Guard rules

| Rule | Denies | Allows |
| --- | --- | --- |
| `secrets-file` | Read/Edit/Write/MultiEdit/NotebookEdit of `.env`, `.env.*`, `*.env`, `.envrc`, private SSH keys (`.ssh/id_*`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, age `keys.txt`, anything under `~/.config/ai-foundation/secrets/` | `.env.example`, `.sample`, `.template`, `.dist`, `.defaults`; `*.pub` |
| `secrets-bash` | a Bash command whose words name such a file (`cat .env`, `source ./.env`, `< .env`, RTK-rewritten commands) | heredoc bodies, `jq` filters, values of `--exclude`, `--include`, `-name`, … (patterns, not paths), words with spaces (messages) |
| `secret-command` | password-manager reads from `guard.secretCommands` in `~/ai-foundation-data/config/harness.json` (defaults: `pass`/`gopass show`, `op read`, `op item get`, `bw get`/`unlock`/`export`), also inside `$(…)` and after `sudo`/`env`/`timeout` | other subcommands (`pass ls`, `op whoami`) |
| `managed-config` | edits of `~/.claude/settings.json` that change what `/af-core:setup` manages (auto-compact window, retention, its deny rules); any edit under `~/.claude/plugins/cache/` | other settings keys |
| `worktree-scope` | in a herdr terminal whose `cwd` is inside `<worktreeDir>/<repo>/<name>`: edits outside that worktree | the worktree, `/tmp`, `$TMPDIR`, `~/.claude/projects`, `~/ai-foundation-data` |
| `sleep-poll` | a foreground `while`/`until` loop with `sleep` | the same with `run_in_background`; loops in a heredoc |
| `hc-run` | `hc run` of `claude` or a role template without `--rm`, with `--no-parent` or `--on`, with `herdr.space` but no `herdr.tab`, a space from a shell expansion, or a space that is neither `wt-…` nor this terminal's own | correct calls; non-Claude programs |
| `hc-send` | `hc send <t> /<word>` — it arrives as chat text | plain text |
| `agent-in-herdr` | the built-in Agent tool in a herdr lead session — only with `guard.agentInHerdr: true` in `harness.json` (off by default until lead and workers exist) | outside herdr; in workers |

The shell reader drops heredoc bodies, splits on `;`, `|`, `&`, `&&`, `||`, newlines, subshells and command substitutions outside quotes, and drops keywords, assignments and wrappers before the program name. It is not a security boundary: `sh -c '…'` or an obfuscated command slips past; review and the built-in deny rules cover the rest. Decisions are pinned by `tests/cases.jsonl` (every deny has an allow twin; herdr calls use a stub `hc`).

If a hook cannot run its check (broken input, internal error, herdr unreachable), it does not block the action and shows a "check skipped" warning.

Every denial and every skipped check is also written as one line to `~/ai-foundation-data/metrics/events.jsonl` (rule, plugin, hook, tool, project label — never the file path or tool input); see `docs/stage-3-plan.md` §4.

Version 0.3.0. Every change comes with a test and an entry in the root `CHANGELOG.md`.
