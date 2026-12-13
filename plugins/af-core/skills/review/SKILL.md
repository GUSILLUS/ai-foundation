---
name: review
description: AI Foundation review of staged changes before a commit — passes chosen from the diff (requirements, code, security), residue check, a cheaper model verifying findings, at most three rounds; records the result so the commit gate lets the reviewed tree through.
when_to_use: When the commit gate (af-controls review-gate) denies a commit, when the user asks to review changes before committing, or after finishing a task in single-session work. Not for reviewing a GitHub PR or someone else's branch.
argument-hint: "[--intent <brief, plan, spec or handoff path>] [--cwd <worker worktree>]"
allowed-tools:
  - Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/review.ts *)
  - Bash(git diff *)
  - Bash(git show *)
  - Bash(git log *)
---

# review

Review is part of the AI Foundation flow (ADR 0003, ADR 0006 §2): it runs on exactly what is staged, before the commit. Use only this flow for it — no other review skill or plugin, except the built-in `/security-review` where step 4 says so.

## Round

!`node ${CLAUDE_PLUGIN_ROOT}/scripts/review.ts start $ARGUMENTS`

## Steps

1. **Read the round above.** "Nothing to review" — tell the user to stage the changes and stop. "Already passed" — commit. "Round limit reached" — show the open findings, ask the user once: commit as it is, or keep fixing; on "commit", `review.ts pass --note "user: <their words>"`. Otherwise go on with the passes marked `runs`. A pass marked `skipped` stays skipped unless the user asks or you see a concrete reason to add it; never skip one marked `runs`.
2. **What to read.** Round 1: `git diff --cached`. Round 2 and later: only the `git diff <tree> <tree>` the round names, against the open findings listed — do not repeat findings already given. For each changed hunk at level 2–3: the hunk, its enclosing function, where the changed variables flow, and the intent (the brief, plan or ticket). Not the whole repository.
3. **Code pass** (`runs` at level ≥ 2). Correctness, security, contracts, data — not formatting or style (linters and CI catch those). For each real defect, a concrete failure scenario: inputs or state → wrong result. No praise, no retelling of the diff, no generic advice. Severity: `Important` — a bug this change adds or makes worse; `Pre-existing` — a bug that was there before; `Nit` — minor.
4. **Security pass** (`runs` at level 3). Run the built-in `/security-review` and turn each issue it confirms into a finding with `pass: "security"`.
5. **Requirements pass** (`runs` when `--intent` names a brief, plan, spec or handoff). Restate the diff as a task list and compare it with the intent. One finding per item that is not `OK`, `pass: "requirements"`, `class` one of: `Missed scope` (asked, not done), `Silent expansion` (done, not asked, risky), `Schema drift` (data or API shape differs from the intent), `Uncovered` (done but nothing tests or verifies it), `Intentional` (differs on purpose — say why). Run the verify commands the intent names and quote their real output.
6. **Record the findings** — one JSON array on stdin, every finding in this shape:
   ```bash
   node ${CLAUDE_PLUGIN_ROOT}/scripts/review.ts add <<'JSON'
   [{"pass":"code","rule":"<short-kebab-id>","class":"Correctness|Security|Contract|Data|<T10 class>","severity":"Important|Pre-existing|Nit","where":"path:line","expected":"…","actual":"…","fix":"one concrete change"}]
   JSON
   ```
   No findings — skip this step. Residue from the round (debug output, focused tests, TODOs without a ticket, commented-out code, unreferenced files) is already recorded.
7. **Verify:** `node ${CLAUDE_PLUGIN_ROOT}/scripts/review.ts verify`. A cheaper model tries to refute each finding and may only drop it. "Verify skipped" — every finding stays.
8. **Report to the user**, in this order: level and passes; `Important` findings first, then `Pre-existing`, then at most 5 `Nit`s — each as `id`, `path:line`, problem, failure scenario, fix; what the verifier dropped and why; an effort label for the user's own look (minimal / low / medium / high: level 3 or open `Important` findings → high). The review approves nothing on the user's behalf.
9. **Next:**
   - Open `Important` findings: fix them, `git add`, run `/af-core:review` again (the next round marks findings whose lines changed as fixed). A finding that is wrong: `review.ts verdict <id> false --note "<why>"`; one the user decides not to fix: `verdict <id> wontfix --note "<their words>"`.
   - No open `Important` findings: `node ${CLAUDE_PLUGIN_ROOT}/scripts/review.ts pass`, then commit without `-a` or paths. Changing what is staged after `pass` needs another round.

**A worker's worktree (lead).** Stage the worker's changes first (`git -C <worktree> add -A`), then run `/af-core:review --cwd <worktree> --intent <brief>`. Every later `review.ts` call of this round (`add`, `verify`, `pass`, `verdict`, `show`) carries the same `--cwd <worktree>`, and `git diff`/`git show` run as `git -C <worktree> …`. The record lands where the worker's commit gate reads it; after `pass`, send the worker a message starting with "Review passed" and nothing else changes in that worktree before its commit.

`review.ts show` lists this branch's rounds and findings. Records live in the project's data folder (`reviews/`), never in the repository; the finding log (`metrics/findings.jsonl`) keeps only pass, rule, class, severity, round and whether the finding was acted on.
