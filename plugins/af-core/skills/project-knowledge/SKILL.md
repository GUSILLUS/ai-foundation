---
name: project-knowledge
description: AI Foundation project card and knowledge base outside the repository — register a project, create or update the card, record knowledge (how deploy, review and release work in the team, a feature, edge cases, decisions), check stale records and move useful notes from auto memory.
when_to_use: When the user asks to register a project, create a card, "record/update this in the knowledge base", "check whether the knowledge is up to date", or when the session has unapproved candidates in _inbox. Not for answering questions about the project — the agent reads the card and records directly.
argument-hint: "[register | card | record <topic> | verify]"
allowed-tools: Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/knowledge.ts *)
---

# project-knowledge

Maintains the project context in `~/ai-foundation-data/` (ADR 0004): the card injected at the start of every session and the knowledge tree the agent reads on demand. Writes nothing to the project repository.

## Current state

!`node ${CLAUDE_PLUGIN_ROOT}/scripts/knowledge.ts where`

Script: `node ${CLAUDE_PLUGIN_ROOT}/scripts/knowledge.ts <command>` — `where`, `register --client <c> --project <p>`, `index`, `stale`. It never prints file contents and always exits with code 0; problems are printed as text.

## Hard rules

- **Approval before writing.** Show the card and any record to the user first and ask with a choice "Write / Change / Reject" (AskUserQuestion). Without "Write" nothing is written. Exception — a small confirmed edit, see "Candidates".
- **Sources only.** Every claim has a source: `file:line`, a command with its output, a ticket or PR, "from the user". A guess without a source is not recorded.
- **Secrets and other clients' data.** `.env`, keys, tokens, environment variable values — never read or record them; only variable names from `.env.example`. Never mention one client's data in another client's knowledge.
- **Nothing in the repository.** Card, records, candidates — only in the folders from `where`. Client and project names never reach repository files.
- **The registry is never rewritten.** Change `projects.json` only via `register`; if it is broken, tell the user instead of fixing it yourself.

## Modes

### register — register a project

1. If `where` shows "not registered", propose a client and project name (slug: a-z, 0-9, `-`, `_`) from the remote or folder name and ask for confirmation.
2. `register --client <c> --project <p>`. The script takes the git remote itself, or the path without one.
3. Then — `card` mode.

### card — create or update the card

1. Collect facts from project files only: manifests and lock files, configs (TS, linter, bundler, tests), run scripts, top-level structure, CI, README. Do not read `.env`, secrets, generated files or `node_modules`.
2. Fill the template `${CLAUDE_PLUGIN_ROOT}/templates/context.md` — see the [card guide](references/card-guide.md). Keep the `af:knowledge` markers as they are. Up to 6,000 characters; what you do not know — leave out, do not invent.
3. Show the whole card and ask "Write / Change / Reject". When updating an existing card — show only the changed sections.
4. After writing — `index`, so the card's "Knowledge" section matches the tree.

### record — add or update a knowledge record

1. Choose the branch and topic: project or client-shared (team process, deploy, glossary that are the same for all of the client's projects go to shared). Check whether a record on this topic already exists (`_index.md`) — then update it instead of creating a duplicate.
2. Write the record in the [record format](references/record-format.md): frontmatter with `summary`, `type`, `aliases`, `paths`, `sources`, `verified`; up to 150 lines; links to other records — `[[branch/record]]`.
3. Show it and ask "Write / Change / Reject".
4. After writing — `index`. Fix the errors it prints (`✘`) before the task ends.

### verify — check freshness

1. `stale` — records whose code changed after verification, and records without `paths` or a commit.
2. For each stale record: compare with the code, propose an edit with a source, and after approval update `verified` (date and short hash from `git rev-parse --short HEAD`).
3. Claude Code auto memory (path — in `where`): read `MEMORY.md` and topic files, move durable and verifiable notes into candidates (`_inbox/`). Do not change auto memory itself.
4. Review candidates — see below — and finish with `index`.

## Candidates

During normal work, when you discover something non-obvious about the project, do not interrupt the task: put a candidate into `knowledge/_inbox/` (or `_shared/knowledge/_inbox/`) as a separate file with `target` (where), `confidence` (`confirmed` / `likely`), `sources` and text.

| Case | What you do |
| --- | --- |
| A small edit of an existing record confirmed by code (`file:line`) or directly by the user — a changed path, command, name | Apply it right away; append a line to the log `knowledge/_changes.md` (date, record, before → after, source) so the edit can be reverted; at the end of the answer one line "knowledge updated: `<record>` — …" |
| A new record, a new branch, `likely`, a conflict with an existing record | As a batch at the end of the task or before handoff: "Write / Change / Reject" for each |
| A guess without a source | Not recorded |

Delete an accepted or rejected candidate from `_inbox/`; do not propose a rejected one again in this session. Candidate format — in the [record format](references/record-format.md#candidate). When new candidates appear in `_inbox/`, a hook at the end of the turn reminds the user in one line.

## Red flags — stop

- You want to write without showing the user → show first.
- You write "usually in such projects…" → that is a guess, there is no source.
- You pull everything into the card → the card is a 6,000-character orientation, details go into records.
- You create a record while a similar one is already in `_index.md` → update the existing one.
