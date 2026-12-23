# af-core

Project context, init, templates and the workflow chain for AI Foundation.

The AI Foundation core: the agent gets the project context from the first message, and init analyzes the stack and prepares the context outside the client repository. The core depends on nothing.

The plugin is part of the [AI Foundation](../../README.md) marketplace. Installation:

```bash
claude plugin marketplace add GUSILLUS/ai-foundation
claude plugin install af-core@ai-foundation
```

## What it does (0.7.0)

**SessionStart hook** (`hooks/session-start.ts`) on every start, `/clear`, resume and compaction gives the agent:

1. global rules — `context/global-rules.md` (up to 2,000 characters);
2. the project card — `~/ai-foundation-data/projects/<client>/<project>/context.md` (up to 6,000 characters, a longer one is cut at a section) and paths to the project knowledge base and the client's shared knowledge.

In a herdr-app terminal with no parent the session is a lead and also gets, between the two:

- in a git repository — the lead rules (`context/lead-rules.md`): pieces, workers, review, ledger;
- anywhere else — the research lead rules (`context/research-lead-rules.md`): independent questions go to parallel read-only scouts (`scripts/worker.ts scout`, which outside git runs in the session's folder), the lead verifies the answers;
- herdr did not answer — a short note on how to find the role, with the scout command.

**Response style** (`output-styles/i-have-adhd.md`) — the [i-have-adhd](https://github.com/ayghri/i-have-adhd) skill text as an output style with `force-for-plugin: true`: while af-core is enabled it is part of the system prompt on every turn (it replaces any `outputStyle` you set) and keeps Claude Code's coding instructions. "stop adhd mode" or "normal mode" turns it off for the session. License — `THIRD-PARTY-NOTICES.md`.

The project is identified only by the registry `~/ai-foundation-data/projects.json` — by git remote (works in worktrees too), falling back to the path:

```json
{
  "version": 1,
  "projects": [
    { "client": "acme", "project": "portal", "remotes": ["github.com/acme/portal"], "paths": [] }
  ]
}
```

`client` and `project` are slugs (a-z, 0-9, `-`, `_`). An unregistered folder gets only the rules (and, once per repository, in its main checkout, an instruction to offer registration): guessing a project by folder name is not allowed (client isolation). A failure (broken registry, ambiguous remote) — rules without a card and one line for the user; the session is not blocked. The data folder can be overridden with `AF_DATA_DIR`.

**TypeScript language server** (`.lsp.json` → `scripts/ts-lsp.ts`) — for `.ts`, `.tsx`, `.js` and the like. The project's own TypeScript decides: 7 and later — its built-in server (`tsc --lsp --stdio`; TypeScript 7 has no `tsserver.js`); 5–6 or none — `typescript-language-server --stdio` from `PATH`. Replaces the third-party `typescript-lsp` plugin: disable it where af-core is enabled, so two servers do not run.

**Hints at knowledge records** (`hooks/prompt-hints.ts`, `hooks/tool-hints.ts`) — no model and only on a match:

- on a prompt: prompt words ↔ record names and their `aliases` (inflection-aware, useful for Ukrainian) → one line "relevant knowledge records: …";
- after Read/Edit/Write: a file under a project record's `paths` → a hint at that record.

At most three records at a time; what was already hinted or read in the session is not repeated, and the state resets after `/clear` or compaction. State — in `CLAUDE_PLUGIN_DATA`.

**Candidate reminder** (`hooks/inbox-reminder.ts`, `Stop`): when new knowledge candidates appear in the project's or client's `_inbox/`, the user sees one line with the count and the review command.

**`project-knowledge` skill** (`/af-core:project-knowledge [register | card | record <topic> | verify]`) maintains the card and the knowledge base:

- `register` — adds the project to `projects.json` by git remote (without one — by path); never overwrites existing entries;
- `card` — scans manifests, configs, scripts and structure and fills the card template;
- `record` — a knowledge record (`process`, `flow`, `feature`, `edge-case`, `decision`, `glossary`) with sources, in the project or in client-shared;
- `verify` — stale records (code under `paths` changed after `verified`) and moving useful notes from auto memory into candidates.

Everything is shown before writing and written only after approval. The deterministic part — `scripts/knowledge.ts` (`where`, `register`, `index`, `stale`). Eval cases — `evals/`, run deliberately: `claude plugin eval plugins/af-core --runs 1 --max-cost-usd 2`.

**`review` skill** (`/af-core:review [--intent <brief, plan, spec or handoff>]`) — review of the staged changes before a commit (Stage 3 step 2; ADR 0003, ADR 0006 §2). `scripts/review-plan.ts` gives each file an ADR 0003 level from path and content signals (no model) and chooses the passes: requirements when an intent is named, code at level ≥ 2, security (`/security-review`) at level 3, UI reported but not available yet; it also finds residue — debug output, debugger statements, focused tests, conflict markers, TODOs without a ticket, commented-out code, new files nothing refers to. `scripts/review.ts` keeps the rounds: `start` (round N of 3; from round 2 only the change since the last round, and earlier findings whose lines changed count as fixed), `add` (findings in one G3 shape: pass, rule, class, severity, `path:line`, expected, actual, fix), `verify` (a `claude -p` call on `review.verifyModel` with `review.verifyBudgetUsd` that may only drop findings; any failure drops nothing), `verdict`, `pass` (refused while an `Important` finding is open, unless the user decided — `--note`), `show`. Records: `<project data>/reviews/<branch>.json`, never in the repository. `pass` stores the staged tree, which the `af-controls` `review-gate` lets through, and writes one line per finding to `metrics/findings.jsonl` (pass, rule, class, severity, round, acted — no paths or code).

**`setup` skill** (`/af-core:setup`) — machine setup: checks the Claude Code user settings AI Foundation relies on and, after confirmation, writes them to `~/.claude/settings.json` (backup — `settings.json.bak`): `env.CLAUDE_CODE_AUTO_COMPACT_WINDOW` = `300000` (auto-compact at a 300k window; af-handoff keeps the snapshot across compaction) and `cleanupPeriodDays` ≥ `365` (transcripts for af-metrics), plus AI Foundation's `permissions.deny` rules for destructive commands (force push, `git reset --hard`, `git clean -f`, `git branch -D`, `npm publish`, `rm -rf` by absolute path, in `~` or above the working folder; the list is `shared/managed-settings.ts`, shared with the `af-controls` guard, which keeps the agent from editing these keys). The user's own deny rules are kept. Only these keys are read and written; other values, including `env`, are never printed. Script — `scripts/setup.ts` (check by default, `--apply`). Run it once per machine after installing.

**Status line** (`scripts/statusline.ts`, installed by the `setup` skill into `statusLine`): model and effort, folder, git, context against the handoff thresholds, 5h/7d limits, session time and cost, herdr role, launcher account. Reads only the documented session JSON; any failure prints a short fallback and exits 0. `setup --apply` writes it when none is set and replaces another one only with `--replace-statusline`.

**Worker cleanup** (`scripts/worker.ts`, plan §9): `close <branch>` ends a reviewed worker's terminals; `remove <branch>` also removes the merged worktree and branch, then moves its transcripts into the main checkout's transcript folder (never overwriting). `sweep` cleans up after earlier removed worktrees and vanished temp folders: it only lists by default, `--apply` moves, `--apply --delete-temp` also deletes the temp leftovers, except a folder whose `claude purge` would take transcripts the list does not have (it is reported).

Card template — `templates/context.md`. Decisions — ADR 0004. Every change comes with a test and an entry in the root `CHANGELOG.md`.
