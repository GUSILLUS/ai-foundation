<!--
Manual handoff template (af-handoff). Lives in the project's handoff folder in ~/ai-foundation-data, never in a repository.
At most ~6,000 characters (it is injected at the next session start). Only what a new session cannot recover from the code and the knowledge base.
Must hold: the goal and the user's constraints; decisions and why; state — files touched, done, verified; open problems and exact next steps;
commands, paths and ids needed; the user's open requests word for word; background work still running, with ids; for a lead — the ledger path
and each piece in one line; "Suggested skills". References to specs, ADRs, commits instead of copies. No secrets.
A fork's handoff (`fork <focus>`) holds only that focus, and what the fork must not touch.
-->
# Handoff — <date> — <task in one line>

## Goal and constraints

<The goal in one or two lines; the user's constraints word for word.>

## State

<Files touched; what is done; what is verified and how (command, result); commits, branch, PR.>

## Decisions

- <decision> — <why; source>

## Open problems and questions

- <problem or question> — <whom to ask or what to check>

## Next step

<One concrete step to start the new session with, then the exact steps after it.>

## Commands, paths and ids

- <command, path or id the next session needs — no secrets, no environment values>

## Already studied

- Files: `<path>` — <what follows from it>
- Knowledge records: `<branch/record>`

## Running in the background

<Agents, tasks, workers still running: id — what they were asked. Or "none".>

## Lead

<Only for a lead session: the ledger path and each piece in one line (branch — state). The ledger is the source; do not copy it. Otherwise delete this section.>

## User's open requests

<Word for word.>

## Knowledge candidates

<Unapproved candidates from _inbox, or "none".>

## Suggested skills

<Skills the next session should invoke, and why.>
