# Handoff — 2026-12-09 — Stage 3 step 0 code done; next: opt-in Agent block, then herdr

## State

- Branch `feat/hook-runtime`, 7 commits ahead of `origin/main`, **not pushed** (the Windows VM could not reach GitHub). Working tree clean.
  - `fb04f7c` step 0.2 — hook runtime: `block`, event log, `once`, herdr helpers, `harness-config.ts`
  - `17b7c75` step 0.3 — `af-metrics` 0.6.0: friction log (`PostToolUseFailure`, `PermissionDenied`), daily digest, `analyze-history.ts --events`
  - `0702637` step 0.4 — `af-controls` 0.3.0: drift sensor (`Stop` + `UserPromptSubmit`)
  - `1b492a6` step 0.5 — `latency` check in `validate` (warning only)
  - `f1606a4` step 0.6 — `af-controls` guard (9 rules, one shell parser) replaces `env-guard`; `tests/cases.jsonl` (75 cases) + `scripts/lib/hook-cases.ts`; `af-core` 0.7.0 `setup` writes 19 `permissions.deny` rules from shared `managed-settings.ts`
  - `79688e5`, `5c5ec50` — docs: plan statuses, setup-wsl-herdr checks 4/4a/5, install-check uses the guard, vision backlog ticked
- Versions on the branch: `af-controls` 0.3.0, `af-core` 0.7.0, `af-handoff` 0.3.1, `af-metrics` 0.6.0.
- Checked on the VM: `npm run validate -- --skip claude` green, `versions --base origin/main` green, 354 tests (352 pass, 2 skipped). **Not checked:** `claude plugin validate --strict` (no CLI on the VM — confirms the new events `PostToolUseFailure` / `PermissionDenied` are accepted) and `names` (no list on the VM).
- The marketplace installs from `main`, so nothing from today is installed anywhere yet.

## Decisions

- Agent block becomes opt-in before herdr use — the `agent-in-herdr` rule denies the built-in Agent tool in any parentless herdr pane, but the lead/worker flow it points to is step 3 and not built; until then it would remove subagents with no replacement. Add `guard.agentInHerdr` (default `false`) to `harness-config.ts`, honour it in `lib/guard/rules.ts`, add cases for on/off. Source: this session, user chose it.
- The friend approved using everything from his harness; the banner condition and the `sdd` plugin question are closed. Docs still say "ask the author before release" (ADR 0008 License section, vision "A multi-session harness" paragraph) — update them in the same commit.
- Repos stay on the Linux file system in WSL — on a mounted Windows drive `git status` costs ~0.8 s and the drift hook ~1 s per prompt; on Linux every hook is within budget (slowest 51 ms vs 50 for `af-core` hints, node start 14 ms). Source: latency check, stage-3-plan §6.
- `hc get` is called without `--json` first, then with it — the real CLI shape is unknown until herdr is installed.

## Open questions

- Real `hc get $HC_TERMINAL_ID` output — record it in setup-wsl-herdr check 4a; if `parent` / labels sit elsewhere than `lib/guard/herdr.ts` (`parseTerminal`) expects, fix the parser and add a case. Until then `hc-run` (own-space helper) and `agent-in-herdr` degrade instead of deciding.
- Guard strictness on `.env` — `cp .env.example .env` and `docker compose --env-file .env` are denied by `secrets-bash` (they "touch" a `.env`). Keep, or allow commands that only reference the file? Decide after a few days of real use (watch the digest).
- 0.7 LSP measurement — two weeks of sessions with `typescript-lsp` from 2026-12-09; count type errors that still reach review.

## Next step

In the WSL clone (`~/pet/ai-foundation`, branch `feat/hook-runtime`): add the opt-in `guard.agentInHerdr` with cases and a CHANGELOG line, fix the "ask the author" docs, run `npm ci && npm run validate` (full, with `claude` and `names`), merge to `main`, push, `claude plugin marketplace update ai-foundation` + update the four plugins, `/af-core:setup` to add the deny rules — then start `docs/setup-wsl-herdr.md` step 7.

## Already studied

- Files: `docs/stage-3-plan.md` — contracts for every step; §1 has statuses (0.1 herdr and 0.7 LSP open).
- Files: `docs/setup-wsl-herdr.md` — steps 0–5 done; step 7 checks 1–7 plus 4a (guard ↔ `hc get` shape).
- Files: `plugins/af-controls/lib/guard/` — `shell.ts` (parser), `paths.ts`, `herdr.ts`, `rules.ts` (rule order = `RULES`), `index.ts`.
- Files: `plugins/af-controls/tests/cases.jsonl` — every deny has an allow twin (`rule` on allow cases names the twin); herdr cases use a stub `hc` (POSIX only).
- Files: `docs/install-check.md` — now feeds inline JSON to `hooks/guard.ts` (the old fixture files are gone).
- Claude Code docs checked: Bash permission rules (`*` anywhere, trailing ` *` matches the bare command, deny matches any subcommand of a compound command, not a security boundary); `PostToolUseFailure` and `PermissionDenied` are hook events.
- Knowledge records: none.

## Knowledge candidates

none
