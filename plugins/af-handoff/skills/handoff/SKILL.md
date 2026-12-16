---
name: handoff
description: Capture the state of work for the next session — what is done, decisions, open questions, the next step, what was already studied. Writes a handoff outside the repository; after /clear the next session continues from it automatically. `fork <focus>` writes a separate handoff and starts a second session from it while this one keeps running.
when_to_use: When the user asks for a handoff, "capture the state", "save where we stopped", before a break or before /clear, or when the context is nearly full and the task is not finished. With `fork <focus>`, or when the user asks to fork or split off part of the work into a parallel session.
allowed-tools: Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/handoff.ts *)
---

# handoff

A handoff is a document a new session continues from without repeated explanations. The plugin asks for one by itself when the context reaches its budget (the Stop hook blocks until it is written) and takes snapshots before compaction and `/clear`; this skill is for a handoff the user asks for earlier.

## Current state

!`node ${CLAUDE_PLUGIN_ROOT}/scripts/handoff.ts where --session ${CLAUDE_SESSION_ID}`

## Steps

1. `node ${CLAUDE_PLUGIN_ROOT}/scripts/handoff.ts snapshot --session ${CLAUDE_SESSION_ID}` — session facts: recent requests, tasks, changed and read files, knowledge records. This is raw material, not the handoff.
2. Fill the template `${CLAUDE_PLUGIN_ROOT}/templates/handoff.md`: state, decisions with reasons, open questions, **one** next step, what was already studied (files and conclusions from them), knowledge candidates.
3. **Agree with the user before writing.** The next step and open questions are the user's decision, not yours. Show only them (the next step in one sentence, questions as a list) and ask with a choice (AskUserQuestion): "Save" / "Change the next step or questions" / "Do not save". If there are 2–3 equally good next steps — offer them as choices instead of one. Show the other sections only if the user asks.
4. After "Save" — write to the file from the "Handoff for this session" line above. After "Change" — apply the edits and ask again. To the user — one line: the path, and that after /clear the next session continues from it.

## Fork — `/af-handoff:handoff fork <focus>`

A second session takes over one focus; this session keeps running and keeps its own handoff untouched.

1. `node ${CLAUDE_PLUGIN_ROOT}/scripts/handoff.ts fork-path --session ${CLAUDE_SESSION_ID} --focus "<focus>"` — prints the fork's file.
2. Fill the template for that focus only: what the fork must do, what it must not touch (this session's files and work), how it reports back. Agree with the user as in step 3 above.
3. After "Save" — write the file, then `node ${CLAUDE_PLUGIN_ROOT}/scripts/handoff.ts fork-start --session ${CLAUDE_SESSION_ID} --file <that file> --focus "<focus>"`. In herdr it opens a new terminal (a worker of the same lead, if any), in tmux a new window, in kitty a new tab; elsewhere it prints the one line the user runs. Tell the user that line, then continue the current work.

## Rules

- Only what a new session cannot recover from the code, git and the knowledge base. No retelling of the diff.
- Decisions — with a reason and a source; mark guesses as questions.
- Without "Save" nothing is written; silence or a change of topic is not consent.
- No secrets or environment variable values. Nothing in the project repository.
- Durable knowledge about the project (how a feature works, a process) goes not into the handoff but into a knowledge base candidate.
