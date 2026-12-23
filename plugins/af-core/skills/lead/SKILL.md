---
name: lead
description: AI Foundation lead session in herdr — brief and ledger templates, the brief, report and findings contracts, ledger states and takeover steps. The lead rules injected at session start stay short; the details live here.
when_to_use: Only in the lead session (the lead rules were injected at start) when it writes a brief, starts a worker, updates the ledger, reviews a worker's report, sends findings, or takes over from an earlier lead. Not in a worker, not in a research lead (a herdr session outside a git repository) and not outside herdr.
user-invocable: false
---

# lead

The lead plans, briefs, reviews and reports; workers in their own worktrees do the edits (ADR 0006, ADR 0008 T6/T7). Paths come from the lead rules injected at start: the **briefs** folder, the **ledger** file and the worker script. Use those; never guess the data folder.

A herdr session outside a git repository is a **research lead**: its short rules at start are complete, it only sends questions to scouts, and nothing below applies to it.

## Title theme

The session title is `lead - <theme>`, so the user tells leads apart in herdr. Write the theme yourself, 2-5 words on what the session is about, without asking: `node <scripts folder of the worker script>/lead-title.ts "<theme>"`. It shows from the user's next prompt. Set it again when the subject changes (a new piece is a good moment to check). A handoff or `/clear` keeps it; a title the user set is left alone.

## Brief (T7)

Write one brief per piece to `<briefs>/<type>-<name>.md` from `assets/brief.md`, before `worker.ts start`. Every section stays, in this order:

1. **User's request, word for word** — unedited; when the request is a reply ("yes", "do it"), quote the question it answers too.
2. **Goal** — what done looks like; what exists and what is missing.
3. **Files in scope** — paths or globs the worker may change.
4. **Out of scope** — what it must not touch; anything there means "ask the lead".
5. **Acceptance criteria** — checkable statements.
6. **Verify command** — one command whose real output proves the criteria.
7. **What the lead already knows** — findings, log lines, `path:line`, commands tried and their results, decisions, constraints. The worker starts with none of the lead's context; anything left out it must rediscover.
8. **Rules for this piece** — do not commit before the lead says "Review passed"; report with `hc send <lead id>`, where the lead id is this session's terminal (the start context names it).

Fill placeholders; delete none of the headings. An empty section says "none".

## Ledger (§8, T6)

One file per repository, the ledger path from the lead rules. One section per piece from `assets/ledger-section.md`:

```markdown
## fix/login-redirect
- worker: login-redirect (terminal <id>)
- worktree: ~/.herdr/worktrees/shop/fix-login-redirect
- brief: <briefs>/fix-login-redirect.md
- verify: npm test -- login
- state: findings round 1 — src/auth/redirect.ts:42 loses the query string on redirect
```

States: `working` → `findings round N` → `review passed` → `committed <sha>` → `merged`.

- Update the section after every event: worker started, report received, findings sent, review passed, commit reported, merge.
- `findings round N` carries the findings in one line each (`path:line` and the problem).
- Drop the section after `worker.ts remove`; delete the file when no section is left.
- A handoff points to the ledger; it never copies it.

## Report (T7)

A worker report says: what changed, files, how it was verified (command and real result), what was not done, open questions. A report missing a part is not reviewed yet: ask the worker for the part.

Then review: the review skill on the worker's tree (`--cwd <worktree>`), the brief's verify command run by you, the diff against the brief (scope, out of scope, every acceptance criterion).

## Findings

Send findings with `hc send <worker> "<findings>"`, one per item:

```text
path:line — the problem — a concrete failure scenario (input or state → wrong result)
```

No finding without a failure scenario. At most three rounds; after the third the user decides. When the review passes, send the message that starts with "Review passed" (lead rules, rule 4).

## Takeover (§8)

The start context adds a takeover note when a ledger from an earlier lead exists. Before new work:

1. Compare the ledger with `git worktree list` and `hc ls --all --json`. A piece's worker is the terminal whose `cwd` is inside the piece's worktree, whatever its parent says.
2. Tell each live worker `hc send <name> "The lead moved: report to <new id>."`
3. Read their screens with `hc read <name>`: their automatic exit notes still go to the old lead.
4. Fix the ledger: sections for worktrees that are gone are dropped, states match what the screens and `git log` show.
5. Continue each piece from its state; tell the user in one line which pieces were taken over.
