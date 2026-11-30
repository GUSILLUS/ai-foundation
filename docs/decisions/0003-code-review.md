# 0003 — Code review

- **Status:** Proposed (for approval; implementation — stage 3, together with the workflow chain and worktrees)
- **Date:** 2026-11-21
- **Related:** vision ("Verification and quality", "Roles"), ADR 0002 (metrics), principles 6, 7, 9

## Context

The workflow chain has no separate review step: verify checks whether what was asked was done, but not the quality of the changes. Research (sources below) shows that the value of AI review is determined by noise, not by the number of findings: developers fix ~60% of human comments and only 1–19% of AI tool comments, and a tool with over 30% false positives stops being read. The largest precision gain comes from a separate step that tries to refute the findings.

## Decision

### 1. What we review

Any diff against the base branch: the agent's changes, my changes and others' PRs. Someone else's PR is checked out into a separate worktree (`claude --worktree "#123"`, excluded via `.git/info/exclude`) and reviewed read-only: comments are drafts, I publish them.

### 2. Change levels

| Level | What goes here | My review |
| --- | --- | --- |
| 0 | Formatting, comments, docs, typos, renames confirmed by the linter and `tsc` | Not needed — a line in the report |
| 1 | No behavior change: new tests, logging, refactoring under green tests | Summary |
| 2 | Behavior change: conditions, calculations, data transformations, UI behavior | These places |
| 3 | Auth and access, money, migrations and schemas, public APIs and contracts, dependencies, CI and infrastructure, data deletion, secrets, **removing or weakening tests** | Fully + `/security-review` |

- Deterministic rules (paths, file types, diff features) set the minimum level; the model can only raise it. The project's sensitive paths come from the init context.
- A level 3 change over ~400 lines — a proposal to split it, not to review it: beyond that, bugs are caught poorly.

### 3. Pipeline

1. **Levels 0–1 — no model:** linter, types, tests. No tokens spent.
2. **Levels 2–3 — find:** in the main session, file by file for these levels, with narrow context: the hunk, the enclosing function, the flow of changed variables, the intent from the plan or ticket. Not the whole repository and not other repositories.
3. **Verify:** a separate short `claude -p` call with a `--max-budget-usd` limit and an explicit `--model` different from the authoring session's (usually cheaper): the same model repeats the same blind spots. It sees only the diff and the findings, can only delete, and tries to refute each one; on failure it deletes nothing (principle 6).
4. **Check against intent (agent changes):** the diff is restated as a task list and compared with the approved plan; only risky changes that were not asked for are flagged (the Silent expansion class in verify).
5. **Level 3:** additionally `/security-review`.

**Rounds.** The "review → fixes" loop has at most three rounds. From the second round the reviewer sees only the changes since the previous round and the comments already given. After the third, I decide: beyond that tokens go without convergence.

There are no subagents in our part. The built-in `/code-review` itself runs as a background subagent; whether to use it at a low thoroughness level or override it with our own `code-review` skill in the main session is decided by measurement (`claude plugin eval`: precision and cost). We do not use `ultrareview` — $5–25 per review.

### 4. What it looks at

Correctness, security, contracts, data. It does not look at formatting and style, which the linter and CI catch. No praise, no retelling of the diff, no generic advice.

### 5. Report

- Grouped by level: level 3 on top, level 0 collapsed.
- Each finding: `file:line`, severity (`Important` / `Nit` / `Pre-existing`), a code fragment, evidence, a concrete suggestion.
- At most 5 `Nit`s; what was already discussed in a previous review of this branch is not repeated.
- At the end — an effort label for my review (minimal / low / medium / high). The reviewer approves nothing.

### 6. Project rules

We start with 2–3 rules per project; each is an invariant, a safe path and a safe counterexample. They are stored in the project context in `~/ai-foundation-data/projects/<client>/<project>/`, not in the client repository.

### 7. Metrics

- Share of fixed comments — whether the flagged line changed — by category and rule (counted by `af-metrics`).
- My disagreements with the level and "false" marks — to refine the level rules.
- Review cost.
- Rules with low precision and rare acceptance are removed (principle 7).

## Consequences

- Most changes (levels 0–1) cost no tokens; the model works only where behavior changes.
- Precision matters more than recall: we will miss something, but the report will be read.
- A review history outside the client repository is needed — for deduplication and metrics.

## Open

1. Built-in `/code-review` or our own skill — by eval results.
2. Format and location of the review history in `~/ai-foundation-data/`.
3. A set of eval cases: known bugs, safe counterexamples, changes of every level.

## Sources

- Claude Code: [/code-review locally](https://code.claude.com/docs/en/code-review-local), [Code Review](https://code.claude.com/docs/en/code-review)
- [BitsAI-CR (ByteDance)](https://arxiv.org/pdf/2501.15134) — generation + filter, precision 57% → 75%
- [OpenCodeReview (Alibaba)](https://huggingface.co/papers/2608.09290.md) — an asymmetric verifier, 5–15 times fewer tokens
- [Code Critique: Intent, Drift, Spotlight (Meta)](https://arxiv.org/pdf/2607.29516) — checking agent changes against intent
- [Does AI Code Review Lead to Code Changes?](https://arxiv.org/html/2508.18771v2) and [Which comments developers resolve (Atlassian)](https://arxiv.org/html/2510.05450v1) — what actually gets fixed
- [Risk-based code review](https://dev.to/pyor/risk-based-code-review-tier-rigor-by-blast-radius-352j), [Cortex](https://www.cortex.io/post/risk-based-code-review) — risk levels
- [Augment: AI code review accuracy](https://www.augmentcode.com/guides/ai-code-review-accuracy), [Atlassian: PR context](https://www.atlassian.com/blog/development/improving-code-reviewer-with-pr-context) — noise and context
