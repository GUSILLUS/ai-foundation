# Brief — <type>/<name>

## User's request, word for word

"<the user's words, unedited; quote the earlier message too when the request is a reply like "yes">"

## Goal

<what done looks like, in one paragraph; what already exists and what is missing>

## Files in scope

- <path or glob the worker may change>

## Out of scope

- <what the worker must not touch; "ask the lead" when unsure>

## Acceptance criteria

- <a checkable statement: a test, a limit, a file that exists>

## Verify command

`<one command whose output proves the criteria, e.g. npm test -- <area>>`

## What the lead already knows

- <findings, log lines, paths with lines, commands tried and their results, decisions, constraints — the worker starts with none of the lead's context>

## Rules for this piece

Do not commit before the lead sends a message starting with "Review passed". Report with `hc send <lead id> "<report>"`: what changed, files, how it was verified (command and real result), what was not done, open questions.
