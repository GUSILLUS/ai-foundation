# af-handoff

Context handoff between sessions for AI Foundation.

Handoff: saving and restoring the state of work between sessions so a new session continues where the previous one stopped. Data is stored in ~/ai-foundation-data/, outside any git.

The plugin is part of the [AI Foundation](../../README.md) marketplace. Installation:

```bash
claude plugin marketplace add GUSILLUS/ai-foundation
claude plugin install af-handoff@ai-foundation
```

## What it does (0.4.0)

**Automatic handoff** — no command needed:

| Event | What happens |
| --- | --- |
| `UserPromptSubmit`, `PostToolUse` | context size from the transcript: a note at `handoff.warnTokens` (150k), "stop now and write the handoff" at `handoff.strongTokens` (230k), a note at `handoff.toolOutputTokens` |
| `Stop` | over `warnTokens` and no handoff yet → the turn is blocked with the instructions and the exact path; once written, the owning Claude process is registered and you are told to run `/clear` |
| `SessionStart` (`clear` or a plain start) | the handoff is claimed (renamed to `.md.done`, so only one session gets it) and injected: after `/clear` the one this process wrote, else the one of the session just cleared (named by its `-clear-<session8>` snapshot, skipped if a live process owns it — e.g. the session was resumed in a new process); on a plain start the newest unclaimed one under 12 h old whose session is gone |

Handoffs live in `handoff/handoffs/<title-slug>-<session8>.md` in the project's data folder; thresholds in `~/ai-foundation-data/config/harness.json` (`handoff`). Removed after 30 days.

**Relay** — with `handoff.restart: true` (default `false`), once the Stop gate sees the handoff written, a detached process continues without `/clear`: in herdr a new terminal (same folder, labels and parent, named `<name>-r<N>` because herdr names are unique among live terminals) runs `env AF_HANDOFF_FILE=<file> claude "<continue prompt>" <kept flags>`; once its Claude is up the old terminal is closed and a parent lead gets one line with the new name. A worker whose lead is gone attaches to the live lead of the same repository, else runs as a parentless worker. In tmux or kitty `/clear` and the continue prompt are typed into the same pane; anywhere else one line asks you to start a fresh session in the same folder. Kept flags are an allow-list (`--model`, `--settings`, `--setting-sources`, `--plugin-dir`, `--permission-mode` except `bypassPermissions`, `--add-dir`, `--mcp-config`, `--agent`, `--effort`, `--append-system-prompt`, `--allowedTools`, `--disallowedTools`, `--fallback-model`, `--verbose`, `--strict-mcp-config`); never `--dangerously-skip-permissions`. Any relay failure is logged as degraded and the handoff stays on disk.

**Automatic snapshots** — from the transcript, no model and no file contents:

| Event | What happens |
| --- | --- |
| `PreCompact` | snapshot: recent requests, tasks, changed and read files, knowledge records, candidates, the last reply (up to 4,000 characters) |
| `SessionEnd` (`clear`) | the same before `/clear` |
| `SessionStart` (`compact`) | this session's snapshot returns into the context — complements the compaction summary |
| `SessionStart` (`clear`) | only a pointer to a fresh (up to 2 h) snapshot: the agent reads it if you continue the same work |
| `SessionStart` (fresh start) | a pointer to the project's manual handoff from the last week |

Snapshots live in `~/ai-foundation-data/projects/<client>/<project>/handoff/` (the project — by the `projects.json` registry, as in `af-core`); unregistered folders — separately, in `~/ai-foundation-data/unregistered/`. A linked git worktree uses the main checkout's folder; a lead and its workers share it but each continues only from its own handoff (after `/clear` — the session just cleared; on a plain start — one written in the same checkout). The last 20 automatic snapshots are kept; manual ones are never deleted.

**`handoff` skill** (`/af-handoff:handoff`) — a handoff you ask for before the budget, written to the same per-session path (so `/clear` restores it), from the template `templates/handoff.md`: state, decisions with reasons, open questions, one next step, what was already studied, knowledge candidates. Session facts come from `scripts/handoff.ts snapshot`. Before writing it shows the next step and open questions and asks "Save / Change / Do not save" — this is the user's decision. `/af-handoff:handoff fork <focus>` writes a separate `fork-<focus>-<session8>-<time>.md` and starts a second session from it (a new herdr terminal, tmux window or kitty tab); this session keeps running.

The plugin depends on nothing: project identification is a shared copy, `lib/shared/project-registry.ts`. Every change comes with a test and an entry in the root `CHANGELOG.md`.
