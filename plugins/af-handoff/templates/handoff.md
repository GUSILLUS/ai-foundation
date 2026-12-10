<!--
Manual handoff template (af-handoff). Lives in the project's handoff folder in ~/ai-foundation-data, never in a repository.
At most ~6,000 characters (it is injected at the next session start). Only what a new session cannot recover from the code and the knowledge base.
Must hold: the goal and the user's constraints; decisions and why; state — files touched, done, verified; open problems and exact next steps;
commands, paths and ids needed; the user's open requests word for word; background work still running, with ids; for a lead — the ledger path
and each piece in one line. References to specs, ADRs, commits instead of copies. No secrets.
-->
# Handoff — <date> — <task in one line>

## State

<What is done and what works; links to commits, branch, PR.>

## Decisions

- <decision> — <why; source>

## Open questions

- <question> — <whom to ask or what to check>

## Next step

<One concrete step to start the new session with.>

## Already studied

- Files: `<path>` — <what follows from it>
- Knowledge records: `<branch/record>`

## Running in the background

<Agents, tasks, workers still running: id — what they were asked. Or "none".>

## User's open requests

<Word for word.>

## Knowledge candidates

<Unapproved candidates from _inbox, or "none".>

## Suggested skills

<Skills the next session should invoke, and why.>
