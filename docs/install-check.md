# Checking installation from the marketplace

Stage 1 item: "Plugins install from the marketplace on another machine or in a clean profile". Repeat after changes to manifests, plugin structure or shared code — and before every release.

A clean profile is a temporary `CLAUDE_CONFIG_DIR`: Claude Code does not see your settings, installed plugins or login. `plugin marketplace add/install/list/details` need no login. We do not start a session in the clean profile — it would ask to log in again; the hook is checked by running the installed copy directly.

## Windows (PowerShell)

```powershell
$env:CLAUDE_CONFIG_DIR = "$env:TEMP\af-clean-profile"
claude plugin marketplace add GUSILLUS/ai-foundation
foreach ($p in 'af-core', 'af-controls', 'af-handoff', 'af-metrics') { claude plugin install "$p@ai-foundation" }
claude plugin list
claude plugin details af-controls@ai-foundation

# The hook from the installed copy (cache), input — a synthetic fixture from the repository
$hook = (Get-ChildItem "$env:CLAUDE_CONFIG_DIR\plugins\cache\ai-foundation\af-controls\*\hooks\env-guard.ts" | Select-Object -Last 1).FullName
Get-Content "D:\Pet Projects\ai-foundations\plugins\af-controls\tests\fixtures\read-env.json" | node $hook
Get-Content "D:\Pet Projects\ai-foundations\plugins\af-controls\tests\fixtures\read-normal.json" | node $hook

# Clean up
Remove-Item -Recurse -Force $env:CLAUDE_CONFIG_DIR
Remove-Item Env:CLAUDE_CONFIG_DIR
```

## Linux (bash)

```bash
export CLAUDE_CONFIG_DIR="$(mktemp -d)/.claude"
claude plugin marketplace add GUSILLUS/ai-foundation
for p in af-core af-controls af-handoff af-metrics; do claude plugin install "$p@ai-foundation"; done
claude plugin list
claude plugin details af-controls@ai-foundation

hook="$(ls -d "$CLAUDE_CONFIG_DIR"/plugins/cache/ai-foundation/af-controls/*/hooks/env-guard.ts | tail -1)"
node "$hook" < plugins/af-controls/tests/fixtures/read-env.json
node "$hook" < plugins/af-controls/tests/fixtures/read-normal.json

rm -rf "$(dirname "$CLAUDE_CONFIG_DIR")"; unset CLAUDE_CONFIG_DIR
```

Without a GitHub SSH key, add `CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1` so Claude Code clones over HTTPS right away.

## Expected result

- `marketplace add` — `Successfully added marketplace: ai-foundation`.
- Each `install` — `Successfully installed plugin: <plugin>@ai-foundation (scope: user)`.
- `plugin list` — four plugins with versions from their `plugin.json`, `Status: ✔ enabled`.
- `plugin details af-controls@ai-foundation` — `Hooks (1) PreToolUse`; `af-core` — `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `Stop`; `af-handoff` — `PreCompact`, `SessionEnd`, `SessionStart`.
- The hook on `read-env.json` — JSON with `"permissionDecision":"deny"`; on `read-normal.json` — empty output. Both with exit code 0.

## Check log

| Date | OS | Claude Code | Commit | Result |
| --- | --- | --- | --- | --- |
| 2026-11-20 | Linux (Ubuntu, Node 22.23) | 2.1.321 | `b740d2b` | ✔ everything as expected; hook from the cache: deny on `.env`, silence on a normal file, degradation on broken JSON |
| 2026-11-20 | Windows (PowerShell) | 2.1.321 | `b740d2b` | ✔ four plugins `0.1.0 enabled`, `Hooks (1) PreToolUse`; hook from the cache: deny on `.env`, silence on a normal file |
| 2026-12-09 | WSL2 (Ubuntu 24.04, Node 22.24) | 2.1.340 | `5a66b67` | ✔ four plugins enabled (`af-core` 0.6.1, `af-controls` 0.2.0, `af-handoff` 0.3.0, `af-metrics` 0.5.0), hook lists as expected; hook from the cache: deny on `.env`, silence on a normal file |
