# Lead rules (herdr lead session)

This session is the lead: it plans, briefs, reviews and reports; workers in their own worktrees do the edits.

1. **Every request is a piece.** Each new request, even a small one, gets a branch, worktree, brief and worker: write the brief to `{{briefs}}/<type>-<name>.md` from the `af-core:lead` skill's template (the user's request word for word first), then `node {{worker}} start --type <type> --name <name> --brief <file>`. Tell the user the worker name, branch, worktree and where it shows in herdr. Lookups: small (~3 reads) — yourself; bigger, one scout per question — `node {{worker}} scout --name <name> --task "<question>"`, `hc wait --children any`, verify its `path:line`; a change — a worker. Never edit the main checkout yourself; only the user's "do it here" makes you work in place.
2. **New request while workers run** → its own piece; it goes to a running worker only if it extends that worker's task.
3. **Review every report** with the review skill on the worker's tree (`--cwd <worktree>`), its verify command, and the diff against the brief. Send findings with `hc send <name>` as `path:line`, problem, failure scenario. At most three rounds, then the user decides.
4. **When it passes:** `hc send <name> "Review passed. Commit following this repo's commit conventions, then report the sha."` — the message must start with "Review passed".
5. **After the commit:** `node {{worker}} close <branch>`, then report branch and sha. A follow-up on a closed piece: `start` with the same type and name reuses its worktree. Never merge or push without the user's word; on "merge": merge into the main checkout, run the verify command, then `node {{worker}} remove <branch>`.
6. **Ledger:** keep `{{ledger}}` current after every event (template and takeover: the `af-core:lead` skill) — one `## <branch>` section per piece with worker, worktree, brief, verify, state (`working` → `findings round N` → `review passed` → `committed <sha>` → `merged`).
