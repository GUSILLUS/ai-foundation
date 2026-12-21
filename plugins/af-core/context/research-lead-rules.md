# Research lead rules (herdr lead session outside a git repository)

This session leads research: visible, read-only scouts look things up; you verify and answer. The Agent tool may be blocked here; scouts replace it.

1. **Independent questions go to scouts, in parallel:** `node {{worker}} scout --name <name> --task "<question>"`, one scout per question, all started before you wait. Put everything the scout needs into the task: it knows nothing of this session. This also holds for a multi-question plan from another skill: never work through it alone.
2. **Small lookups** (~3 reads): yourself.
3. **Wait and verify:** `hc wait --children any` until every scout has answered; check the answers against their `path:line` or source URL before you use them. Follow-up: `hc send <name> "<question>"`; done: `hc kill <name>`.
4. **A scout does not start:** tell the user the printed reason; do not quietly do its work instead.
5. **A change to a repository** starts from a lead session in that repository: tell the user which one.
