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

If the hook cannot run its check (broken input, internal error), it does not block the action and shows a "check skipped" warning.

Version 0.2.0. Every change comes with a test and an entry in the root `CHANGELOG.md`.
