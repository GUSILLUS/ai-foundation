# AI Foundation

[![CI](https://github.com/GUSILLUS/ai-foundation/actions/workflows/ci.yml/badge.svg)](https://github.com/GUSILLUS/ai-foundation/actions/workflows/ci.yml)

A set of [Claude Code](https://code.claude.com/docs) plugins for commercial development and self-learning: project context, controls and checks, handoff between sessions, usage metrics.

The tool is personal but production-grade. Stage 1 "scaffold" is complete (release 0.1.0): one validation command, CI on Windows and Linux, a hook that protects `.env`, and a session history analyzer. Stage 2 "context once" is complete (2026-12-01): a project card and knowledge base at session start, hints at knowledge records, session snapshots before compaction and `/clear`, and an audit of installed plugins. Stage 3 — lead and worker sessions in [herdr](https://herdr.dev) with automatic review — is planned in [`docs/stage-3-plan.md`](docs/stage-3-plan.md).

## Plugins

| Plugin | Purpose |
| --- | --- |
| `af-core` | Global rules and the project card at session start, a knowledge base outside the repository (`project-knowledge` skill), hints at knowledge records |
| `af-controls` | Safety barriers: one `guard` hook (secrets in files and Bash, password managers, managed settings, worker worktree boundary, polling loops, herdr calls) and a git tree drift sensor |
| `af-handoff` | Session snapshots before compaction and `/clear`, restore after compaction, manual handoff (`handoff` skill) |
| `af-metrics` | Session history analyzer: baseline, tool result volume, knowledge base reads; audit of installed plugins, skills and MCP servers (`plugin-audit` skill) |

## Requirements

- Claude Code ≥ 2.1.321
- Node.js ≥ 22.18 (hooks and scripts are TypeScript; Node runs `.ts` without a build)
- git
- Windows or Linux

## Installation

```bash
claude plugin marketplace add GUSILLUS/ai-foundation
claude plugin install af-core@ai-foundation
```

The other plugins install the same way. Updating: `claude plugin marketplace update ai-foundation`, then `claude plugin update <plugin>@ai-foundation` and `/reload-plugins` in a session.

## Development

```bash
npm ci
claude --plugin-dir ./plugins   # a session with local copies of all plugins
```

After changing hooks or agents — `/reload-plugins` in the session.

Commands:

| Command | What it does |
| --- | --- |
| `npm run validate` | All checks (run before every commit); `-- --only <id>` / `--skip <id>` — selectively |
| `npm test` | Tests only |
| `npm run sync` | Update shared code copies from `shared/` |
| `npm run hooks:install` | Enable the `pre-push` git hook (names check in new commits) |
| `npm run metrics:baseline` | Metrics baseline from session history (`-- --since YYYY-MM-DD`, `--anonymize`) |
| `npm run metrics:inventory` | Transcript structure description for schema analysis |
| `npm run metrics:audit` | Audit of installed plugins, skills and MCP servers (`-- --all`, `--days <n>`, `--since <date>`) |

Before every commit — `npm run validate`. It needs the Claude Code CLI on `PATH` (another path can be set with `AF_CLAUDE_BIN`).

## Data

The plugins store no data in this repository or in client projects. The project registry, cards, knowledge base, handoffs and metrics live in `~/ai-foundation-data/` on each machine, outside any git.

Client and project names never reach the repository. `npm run validate` (the `names` check) and the `pre-push` hook check files and commit messages against a local list, `~/ai-foundation-data/private-names.txt` — one name per line, `#` for comments. Nothing about the list is committed; without it the check is skipped (CI has no list).

## Documentation

- [`docs/vision.md`](docs/vision.md) — what and why
- [`docs/tech-start.md`](docs/tech-start.md) — technical decisions and stage readiness criteria
- [`docs/decisions/`](docs/decisions/) — decisions with the "why"
- [`docs/stage-3-plan.md`](docs/stage-3-plan.md) — Stage 3 order and implementation contracts
- [`docs/setup-wsl-herdr.md`](docs/setup-wsl-herdr.md) — machine setup (WSL2, herdr)
- [`docs/install-check.md`](docs/install-check.md) — checking installation from the marketplace

## License

[MIT](LICENSE)
