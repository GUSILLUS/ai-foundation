# 0006 — Stage 3 direction: lead and worker sessions, automatic review, response style

- **Status:** Accepted as direction (2026-12-01); details are refined when Stage 3 starts
- **Date:** 2026-12-01
- **Related:** ADR 0003 (code review — amended here), ADR 0004 (start budget), ADR 0005 (superpowers stays until our brainstorm skill), ADR 0008 (amends §1, §2, the cost gate and open item 2); principles 4, 5, 7, 9

## Context

Stage 3 brings the workflow chain, code review and worktrees. Three requests shape it:

1. Split a task across sessions: workers in their own worktrees, the main session plans, reviews and merges.
2. Review is part of the flow, not a command I remember to type — and it has to be useful, so not every pass runs on every change.
3. An always-on response style based on `ayghri/i-have-adhd` (MIT; `SKILL.md` 7,201 chars).

Until now the working agreement was "no subagents (expensive)", and ADR 0003 said "no subagents in our part".

## Decision

### 1. Lead and workers

- **Lead** — the main session: splits the task, writes a brief per worker (goal, files in scope, acceptance criteria, what is out of scope), reviews the result (section 2), merges. It does not rewrite a worker's code itself beyond trivial fixes; it sends findings back. At most three review rounds per task (ADR 0003).
- **Worker** — a separate session in its own worktree. It gets only the brief and our start context, ends with a short report (what changed, what was not done, open questions) and a clean diff.
- Mechanism — built-ins first: `claude --worktree` sessions or agents with worktree isolation; the choice is made by measurement in Stage 3 (cost, reliability on Windows, how review fits).
- This **replaces** the "no subagents" agreement and ADR 0003's "no subagents in our part" — for workers only. The ADR 0003 verifier stays a separate short `claude -p` call on another model.
- **Cost gate.** Cost per task is measured (`af-metrics`): split vs a single session on comparable tasks. If the split costs noticeably more without fewer review rounds or defects, it is used only for tasks that are independent and large. *Superseded 2026-12-10 for herdr lead sessions — see "Amended 2026-12-10: every request goes to a worker" below; the measurement stays, the gate does not decide.*

### 2. Automatic review — which passes run and when

Review is triggered by the flow: when a worker reports done, and before a commit in single-session work. No command. Which passes run is decided **deterministically from the diff and the task**, using the ADR 0003 levels; the model may only add a pass, never skip one.

| Pass | Runs when | Does not run when | Tool |
| --- | --- | --- | --- |
| Requirements | the task has a brief, plan, spec or ticket (always for workers) | no stated intent | diff restated as a task list vs the brief: missing items, unrequested risky changes |
| Code | level ≥ 2 (behavior changes) | levels 0–1 — linter, types, tests only, no tokens | find → verify (ADR 0003) |
| Security | level 3: auth and access, secrets, dependencies, CI and infra, migrations, input parsing, public APIs | no level 3 signals | `/security-review` |
| UI | UI files changed (components, templates, styles) and the app can run | no UI files | Playwright screenshots + a short checklist |

**Usefulness is measured, not assumed.** Every finding is logged with its pass and whether it was acted on (the flagged line changed, or I marked it false). A pass that stays below a useful acceptance rate on a project is switched off for that project (principle 7); thresholds are set from the first two weeks of Stage 3 data. ADR 0003's noise limit stands: over ~30% false positives and a report stops being read.

### 3. Response style

The `i-have-adhd` behavior becomes part of `af-core`'s global rules: condensed, with its output format and templates kept word for word, explanations and examples dropped. Before borrowing: a SkillSpector scan. The draft is shown next to the original before it lands. Expected size ~3,000–4,000 chars — an ADR 0004 amendment raises the `af-core` rules budget from 2,000 accordingly, once measured; it absorbs the overlapping part of rule 1 ("Low noise").

**Amended 2026-12-10.** The condensed draft (2,670 characters) read as less strict than the original, so the original text ships almost word for word (7,155 characters) as an `af-core` output style with `force-for-plugin: true` and `keep-coding-instructions: true`: a Claude Code built-in, in the system prompt every turn, outside the SessionStart budget, so the ADR 0004 rules budget stays at 2,000. Rule 1 "Low noise" is removed from the rules. SkillSpector 2.13.7 on the skill folder at commit `e32d020`: SAFE, no findings (the repo as a whole: DO_NOT_INSTALL, from install docs and hooks that are not taken).

**Amended 2026-12-10: every request goes to a worker** (§1, decided by me; closes ADR 0008 open item 9). In a herdr lead session the lead follows the source harness: every new request becomes a piece — worktree, brief, worker — even a small one; the lead plans, reviews and merges and never edits the main checkout. Why: one predictable path with no judgment call (the flow is automatic), the lead's context stays small (fewer handoffs), the author is never the reviewer, and every change is an isolated diff. Adjustments to the source:

1. **Read-only questions** ("why does X", "find out", "check") go to a `scout` — read-only, cheaper model, no worktree — not to a full worker.
2. **"Do it here"** from me is the only way the lead works in place (typo-sized changes included, when I say so).
3. **The cost gate becomes a measurement:** cost per task, start tokens per worker and review rounds are logged (`af-metrics`, T13); after two weeks of use the numbers are compared with single-session work. If workers cost noticeably more without fewer review rounds or defects, the rule is reopened — the gate itself no longer decides.
4. **Start cost is cut, not accepted:** a lean worker profile (T13) before heavy use.
5. **Conflicts:** the lead splits pieces by file scope in the brief; the ledger shows overlapping scopes before a worker starts.
6. **Review engine:** the lead reviews a worker's diff with the step 2 review (levels, passes, residue, verifier, finding log) — the source's lead-as-reviewer rule with our review inside it.

Outside herdr nothing changes: one session, the review gate before a commit.

## Consequences

1. ADR 0003 is amended: workers are allowed; the pass selection above is the trigger for its pipeline.
2. `af-metrics` gains: cost per task, review findings by pass with acceptance.
3. Stage 3 order: style (smallest, independent) → review passes in a single session → lead and workers on top.

## Open

1. `claude --worktree` sessions vs agents with worktree isolation — measured in Stage 3.
2. The brief and report templates.
3. Acceptance thresholds per pass — from the first two weeks of data.
4. Where review history lives in `~/ai-foundation-data/` (ADR 0003, open item 2).

## Amendments

**2026-12-09 — ADR 0008** (takeaways from a multi-session harness):

1. §1 lead and workers: a ledger per repo with a takeover protocol (T6); brief and report contracts — closes open item 2 (T7); lead rules injected only into the lead (T8); commit after "review passed", merge only when I say, safe cleanup (T9).
2. §2 review: the Requirements pass reports in fixed classes `OK`, `Missed scope`, `Silent expansion`, `Schema drift`, `Uncovered`, `Intentional`; from round 2 a reviewer sees only the new diff (T10).
3. Cost gate: plus start tokens per worker and a lean worker profile (T13).
4. Open item 1 — closed 2026-12-09: workers run in herdr (an Apache-2.0 multiplexer for agents), with daily work in WSL2 (ADR 0008, T15, T16); built-in agents with worktree isolation only as the emergency fallback.
5. Order: ADR 0008 Consequences holds one combined order for this ADR, ADR 0007 and ADR 0008 — step 0, then the three steps above.
6. Implementation plan with deliverables and contracts — `docs/stage-3-plan.md` (2026-12-09).
