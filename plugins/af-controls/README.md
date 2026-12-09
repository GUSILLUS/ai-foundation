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
| `env-guard` | `PreToolUse` (Read, Edit, Write, MultiEdit, NotebookEdit) | Blocks reading and editing `.env`, `.env.*`, `*.env`, `.envrc` so secrets never reach the context. `.env.example`, `.sample`, `.template`, `.dist` are allowed. Does not parse Bash commands (`cat .env`) |
| `drift` | `Stop`, `UserPromptSubmit` | At the end of a turn stores the repo state (top, HEAD, `git status`) for the session. At the next prompt, if the tree changed in between — another session, a merge, an editor — tells the agent to re-read files before editing, with `HEAD moved: a → b` and up to 20 changed paths (gone ones marked `(reverted)`). In a herdr worker worktree with uncommitted changes, one line for the user per session. Outside a repo it does nothing |

If a hook cannot run its check (broken input, internal error), it does not block the action and shows a "check skipped" warning.

Every denial and every skipped check is also written as one line to `~/ai-foundation-data/metrics/events.jsonl` (rule, plugin, hook, tool, project label — never the file path or tool input); see `docs/stage-3-plan.md` §4.

Version 0.3.0. Every change comes with a test and an entry in the root `CHANGELOG.md`.
