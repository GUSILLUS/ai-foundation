# 0005 — Third-party plugins after the first audit

- **Status:** Accepted (2026-12-01)
- **Date:** 2026-12-01
- **Related:** ADR 0002 (metrics), ADR 0004 (start budget), `af-metrics` `plugin-audit`; principles 4, 7, 9

## Context

The first `plugin-audit --all` on the main machine (2026-12-01): 81 days, 60 sessions, 16 items — 5 remove, 3 review, 8 keep. `/context` in the same session: skills 9.8k tokens, MCP server instructions 3.8k, 43.5k at start in total (1M window).

The audit missed one class of components: `typescript-lsp` showed as "no components found". It is a `strict: false` plugin — its `lspServers` live only in the marketplace entry, and the server binary (`typescript-language-server`) was not on PATH, so the plugin never worked. Fixed in `af-metrics` 0.4.1: LSP servers are read from `.lsp.json`, `plugin.json` and the marketplace entry, the binary is resolved, `LSP` tool calls are counted.

## Decision

| Item | Audit | Decision | Why |
| --- | --- | --- | --- |
| `frontend-design` (plugin), `web-design-guidelines`, `next-best-practices`, `next-cache-components`, `next-upgrade` (personal skills) | remove — 0 uses in 81 days | removed | unused (principle 7) |
| `chrome-devtools-mcp` | review — 20 calls, 25% errors, ~2,000 chars at start | removed | `playwright` covers it (2,852 calls, 7% errors) |
| `typescript-lsp` | review → remove after 0.4.1 — server binary missing, 0 `LSP` calls | removed | did nothing |
| `superpowers` | review — 7 uses (5 of 15 skills), SessionStart hook ~2,700 chars next to `af-core`, subagent mentions | **kept for now** | brainstorming, plans and debugging are in use; removed once our own brainstorm skill (based on it) replaces them |
| `figma` | keep — 41 uses, ~15.7k chars at start | kept | used often; the largest start cost — revisit if usage drops |
| others (`playwright`, `feature-dev`, `clickup` MCP, our `af-*`) | keep | kept | |

## Consequences

1. Re-run the audit after Stage 3 brings our own brainstorm skill; `superpowers` is then removed with its SessionStart hook.
2. Known blind spot: skills synced from claude.ai (`~/.claude/skills/synced/<id>/<skill>/`) are not inventoried, so their listing cost is not in the report.
3. Compare `/context` in a fresh session with the numbers above; the removals only show after a restart.
