# Setup — WSL2 and herdr (ADR 0008, T16 and T15)

A step-by-step checklist for moving daily work into WSL2 and setting up herdr as the worker runtime. Written so an agent can follow it with me: run each step, show the real output, tick it, and stop at the first failure. Results go into the "Results" section at the end; findings that change a decision go into ADR 0008.

Order matters: the backup exists **before** client data moves, and herdr is checked on a throwaway repo before a real project.

**Status 2026-12-09:** steps 0–5 done (results below); next — step 6 (browser checks) and step 7 (herdr). What gets built on herdr afterwards — `docs/stage-3-plan.md`.

## 0. Before starting

- [x] Windows 11 (or Windows 10 22H2+) with virtualization enabled; `wsl --version` in PowerShell shows WSL 2.
- [x] Note the current state on Windows: Claude Code version (`claude --version`), installed plugins (`claude plugin list`), Node version, where `~/ai-foundation-data/` and the secrets folder (`%APPDATA%\ai-foundation\secrets\`) live.
- [x] One last `npm run metrics:baseline` on Windows — transcripts in the Windows `~/.claude/` are not visible from WSL; the report in `~/ai-foundation-data/metrics/` moves with the data.

## 1. WSL2 and the distribution

- [x] Install a distribution: `wsl --install -d Ubuntu-24.04` (admin PowerShell); create the Linux user.
- [x] `%UserProfile%\.wslconfig` — resources for several parallel sessions, for example:

  ```ini
  [wsl2]
  memory=16GB
  processors=8
  networkingMode=mirrored
  ```

  `networkingMode=mirrored` lets Windows and WSL share `localhost` (dev servers, Playwright). Adjust memory to the machine.
- [x] `/etc/wsl.conf` inside WSL:

  ```ini
  [boot]
  systemd=true

  [interop]
  appendWindowsPath=false
  ```

  `appendWindowsPath=false` keeps Windows `node`, `claude` and `git` off the Linux `PATH`, so the Linux tools are always the ones that run. Then `wsl --shutdown` in PowerShell and reopen.
- [x] Check: `cat /proc/version` mentions WSL2; `systemctl --user status` works; `which node claude git` shows nothing from `/mnt/c`.
- [ ] Windows Terminal: the Ubuntu profile starts in `~` (`//wsl$/Ubuntu-24.04/home/<user>`), not in `/mnt/c/...`.

## 2. Base tools

- [x] `sudo apt update && sudo apt install -y git build-essential curl unzip python3 jq`
- [x] Node ≥ 22.18 through a version manager (nvm or fnm); `node -v`.
- [x] git identity copied from Windows (`git config --global user.name` / `user.email`), `git config --global core.autocrlf input`.
- [x] Git credentials without tokens in files — the Windows Git Credential Manager from WSL:

  ```bash
  git config --global credential.helper "/mnt/c/Program\ Files/Git/mingw64/bin/git-credential-manager.exe"
  ```

  Check: `git ls-remote` on a private repo asks once through the Windows dialog and then works without asking. (Alternative: SSH keys inside WSL with `chmod 600`.)

## 3. Data, secrets and backup

- [x] **Backup first.** Pick a tool that encrypts and deduplicates (for example `restic`), a repository on a path the Windows backup already covers (for example a folder on `D:` reached as `/mnt/d/...`) or an external disk; a systemd user timer runs it daily. Secrets are **not** in the backup.
- [x] Copy the data: `cp -a /mnt/c/Users/<me>/ai-foundation-data ~/` — then fix permissions, because files from `/mnt/c` arrive as `777`: `chmod -R u=rwX,go= ~/ai-foundation-data`.
- [x] First backup run and a test restore of one file into a temp folder.
- [x] Secrets: try the system keychain (`secret-tool` with `gnome-keyring` under systemd). If it does not work reliably in WSL, use the fallback folder: copy `%APPDATA%\ai-foundation\secrets\` to `~/.config/ai-foundation/secrets/`, then `chmod 700` on folders and `600` on files. Record which one was chosen.
- [x] `~/ai-foundation-data/private-names.txt` is present — the `names` check and the `pre-push` hook depend on it.
- [ ] The Windows copy stays read-only until step 7 is done; then it is archived, not kept in sync (one copy only — T16).

## 4. Repositories

- [x] Fresh clones into the WSL filesystem, for example `~/work/<client>/<project>` and `~/pet/<project>` — not copies from `/mnt/c` (permissions and line endings).
- [x] `projects.json`: entries matched by git remote work as is; entries registered by path are re-registered with the `project-knowledge` skill.
- [x] The ai-foundation repo: clone, `npm ci`, `npm run hooks:install`, `npm run validate` — all green, `names` not skipped.
- [x] **Decide the worktree location** (open item 7 in ADR 0008): herdr's `~/.herdr/worktrees/<repo>/<type>-<name>` (outside the repo, nothing to exclude) or the built-in `.claude/worktrees/` excluded via `.git/info/exclude` (vision, item 8). The guard (T3) and the lead rules (T8) use one location.

## 5. Claude Code inside WSL

- [x] Install Claude Code inside WSL with the official installer from the Claude Code docs (read the script before running it); `claude --version` matches `config.claudeCodeVersion` in `package.json` or newer.
- [x] Sign in (`claude`, then the login flow).
- [x] Plugins: `claude plugin marketplace add GUSILLUS/ai-foundation`, then `claude plugin install af-core@ai-foundation` (and `af-controls`, `af-handoff`, `af-metrics`).
- [x] Run the `setup` skill (`/af-core:setup`) and apply after checking: auto-compact window, transcript retention.
- [x] Third-party plugins: only what the lean profile keeps (T13) — `figma` for UI work, the TypeScript LSP plugin with its server binary on `PATH` (G2), `superpowers` until our brainstorm skill. A fresh `plugin-audit` decides the rest later.
- [x] Check in a sandbox repo: the start context appears (global rules + card), `env-guard` denies reading a test `.env` (since `af-controls` 0.3.0 — the `guard` hook), `docs/install-check.md` passes.

## 6. Browser checks

- [ ] `npx playwright install --with-deps chromium` inside a project.
- [ ] Headless run of one existing Playwright test; a headed run shows a window on the Windows desktop through WSLg.
- [ ] Playwright MCP (if used) starts inside WSL; a page on `localhost` from a WSL dev server opens.
- [ ] Per-client browser profile for the Figma page (ADR 0007, G1) — created in WSL, signed in once, stored under `~/ai-foundation-data/` (never in a repo).

## 7. herdr setup and check (T15)

- [ ] Read herdr's agent guide (`https://herdr.dev/agent-guide.md`) before configuring anything — how agents are expected to drive herdr.
- [ ] Read herdr's install instructions on herdr.dev and the install script; install a **pinned** version; record the version and its release URL. License (Apache-2.0) confirmed for that release.
- [ ] `herdr --version`, `hc --version`; herdr config: `onboarding = false`, `session.resume_agents_on_restore = true`, the worktree directory from step 4.
- [x] `herdr integration install claude`, then `herdr integration status` shows Claude as `current`; `python3` is on `PATH` (the state script needs it).
- [x] Start herdr in Windows Terminal; open a pane in a **throwaway repo**; start `claude` there — the state shows in herdr's sidebar.

T15 checks (throwaway repo first):

1. [x] **Worker round trip.** From the lead pane: create a worktree, `hc run --bg --rm --outlive-parent --name w1 --cwd <worktree> --label herdr.space=<space> --label herdr.tab=<tab> claude "say hi, then report with: hc send $HC_TERMINAL_ID hi"` (run it in the lead pane, so the shell puts in the lead id; herdr refuses names shaped like ids, such as `t1`); `hc wait --children any` returns; the report arrives; `hc read --lines 50 w1` shows the worker's screen; the worker is visible in its own space and tab.
2. [x] **Message.** `hc send w1 "<text>"` arrives as a chat message in the worker.
3. [x] **Restart path (T11).** A new terminal with the same labels starts with a file loaded, then the old one is closed with `hc keep --off`, `hc kill`, `hc rm`; nothing is left in `hc ls --all`. Live on 2026-12-16 with `af-handoff` 0.6.1 (add-dir trust): relay restarts t2v→t2z, t2w→t2x, t2k→t2y, t31→t32, each new terminal named `<name>-r2`, the old one closed; `af-core` 0.10.3 then lets `worker.ts close` accept a worker restarted this way.
4. [x] **Our hooks in panes.** `af-core` start context, a `guard` denial (`cat .env` in a test repo), `af-handoff` snapshot on `/compact` — the same as outside herdr. The drift note: change a file from another pane between two prompts; the next prompt gets "The git tree changed outside this session…".
4a. [x] **herdr shape for the guard.** Record what `hc get $HC_TERMINAL_ID` prints (JSON by default or only with `--json`; where `parent` and the labels are). The guard's `hc-run` (own-space helper) and `agent-in-herdr` rules read it; if the shape differs from `lib/guard/herdr.ts`, they degrade instead of deciding — fix the parser and add a case. Then, with `guard.agentInHerdr: true` in `~/ai-foundation-data/config/harness.json`, in a lead pane ask Claude to use the Agent tool: denied with the `hc run` instructions; in a worker: allowed. Turn it off again until step 3.
5. [x] **Latency.** In the WSL clone: `npm run validate -- --only latency`; note the node start-up and the slowest hook (budget 50 ms hot / 200 ms other).
6. [x] **Restore.** Close and reopen herdr; sessions and their state come back.
7. [ ] **Real work.** Half a day on one real project in herdr; note every friction point.

Cleanup after the checks: remove the throwaway worktrees and branches (`git worktree remove`, `git branch -d`) and their terminals.

## Done when

- every box above is ticked, or a failure is recorded with its fix or workaround;
- `npm run validate` is green inside WSL with the `names` check active;
- the backup ran at least twice and one restore was tested;
- results are recorded below, ADR 0008 open item 4 is answered, and `docs/tech-start.md` names the chosen secrets mechanism and worktree location.

## Results

| Item | Result | Date |
| --- | --- | --- |
| WSL / distribution version | WSL 2.6.3, kernel 6.6.87.2-1, Ubuntu 24.04; `.wslconfig` 16 GB / 8 CPU / mirrored; fnm 1.39.0, Node 22.24.0 | 2026-12-09 |
| Windows state before the move | Claude Code 2.1.340, Node 22.22.2; enabled plugins: `af-*`, `superpowers`, `figma`, `playwright`, `feature-dev`, `slack`; last Windows baseline: `metrics/baseline-2026-12-09` | 2026-12-09 |
| Claude Code version in WSL | 2.1.340 (native installer, `~/.local/bin/claude`; pinned minimum 2.1.321) | 2026-12-09 |
| herdr version (pinned) | TUI `herdr` 0.9.5; herdr-core `hc` 0.1.23 (`HC_VERSION=0.1.23` with `https://releases.herdr.dev/core/install.sh`, sha256 from the release manifest; `~/.local/bin/herdr-core`, `hc` link). The first `hc` run turned on systemd linger for the user, so the core outlives logins | 2026-12-09 |
| Secrets mechanism | folder (`~/.config/ai-foundation/secrets/`, `700`); keychain not tried — no keychain code yet and no Windows secrets to move | 2026-12-09 |
| Backup tool and target | restic 0.16.4 → `D:\backups\ai-foundation` (`/mnt/d/...`), `af-backup.timer` daily, keep 7 daily / 4 weekly / 6 monthly; first run 1.87 GiB → 267 MiB stored, restore of one file tested | 2026-12-09 |
| Worktree location | herdr's `~/.herdr/worktrees/<repo>/<type>-<name>` (ADR 0008, open item 7 closed) | 2026-12-09 |
| Repositories | `~/pet/ai-foundation` cloned, `npm ci`, hooks installed; `validate` 12/12 green with `names` active (after step 5); plugins from the marketplace: `af-core` 0.6.1, `af-controls` 0.2.0, `af-handoff` 0.3.0, `af-metrics` 0.5.0; `projects.json` matched by remotes only, nothing to re-register | 2026-12-09 |
| Claude Code in WSL, step 5 | `setup`: auto-compact 300000, `cleanupPeriodDays` 365; third-party: `superpowers`, `figma`, `playwright`, `typescript-lsp` (+ `typescript-language-server` 6.1.0), `feature-dev` and `slack` left out; install check ✔; live sessions: rules ✔, card ✔ in both registered projects (cloned to `~/work/<client>/<project>`), `env-guard` deny ✔ | 2026-12-09 |
| Hook latency medians (ms) | `npm run validate -- --only latency` in the WSL clone: node start-up 16, slowest hook 80; over the 50 ms hot budget (a warning only): `guard.ts` 78, `turn.ts` 77, `check.ts` 74 / 73, `prompt-hints` 59, `tool-hints` 56 | 2026-12-16 |
| T15 checks 1–7 | 4a: piped `hc get <id>` prints JSON (plain text only on a TTY; `--json` forces it) — top-level `parent` (string or `null`), `labels` object, `state`, `cwd`, `template`, `rm`, `die_with_parent`; errors are `{"error":{kind,message}}` with exit 3. Matches `lib/guard/herdr.ts`; the parser now also rejects error objects. Inside a terminal: `HC_TERMINAL_ID` (`t1`), `HC_SCOPE` | 2026-12-09 |
| T15 checks, 2026-12-11 | Integration `claude: current (v11)`, sidebar ✔. 1 ✔ (a worker named `w1` — `t1` is refused as id-shaped — reported with `hc send` to the lead), 2 ✔, 4 ✔ with `--plugin-dir` (guard `secrets-bash` on `cat .env`, 8 start rules, drift note with the path; plain `claude` loads the installed 0.2.0 plugins, whose guard does not check Bash), 4a ✔ (hc lead `t7` denied the Agent tool, worker `t8` with parent `t7` allowed; a pane opened in the herdr TUI has `HERDR_*` but no `HC_TERMINAL_ID`; first treated as a lead by the guard, reverted once leads moved to herdr-app terminals), spaces and tabs ✔. A new worktree stops Claude at the trust prompt. 6 ✔ after adding `[session] resume_agents_on_restore = true` (`herdr config check` ok; window close and `herdr server stop` both restore panes and Claude); 3, 5, 7 with step 3 | 2026-12-11 |
| T15 checks, 2026-12-16 | 3: live relay test in a scratch repo (`AF_DATA_DIR` data folder, `handoff.restart: true`, `warnTokens: 1000`) — the Stop gate blocked on the 2nd turn, the handoff was written, the relay started `<name>-r2` with the same parent and the prompt before the kept flags; the new session stopped at Claude's per-session add-dir trust prompt ("Adding a new directory: … Yes, add it", once per `--add-dir` directory), nobody answered, after 60 s `relay-not-live` and the old terminal kept. A positional prompt after `--add-dir` was carried as one more directory. Fix in `af-handoff` 0.6.1 (branch `fix/relay-add-dir-trust`): the relay answers the prompt only for its own kept `--add-dir` directories and keeps only existing directories; re-test ✔ the same day with the fix: t2v→t2z, t2w→t2x, t2k→t2y, t31→t32, new terminals `<name>-r2`, old ones closed; `af-core` 0.10.3 (close after restart) then lets `worker.ts close` accept a worker restarted this way. 5 ✔ — see "Hook latency medians" | 2026-12-16 |
| herdr desktop app (lead) | herdr-app 0.1.21 (`curl -fsSL https://releases.herdr.dev/app/install.sh \| sh`, script read first; `~/.local/share/herdr-app`, `~/.local/bin/herdr-app`, runs through WSLg); `hc` 0.1.23 alongside — the app updates `hc` itself, so record versions on each check. A herdr-app terminal has `HC_TERMINAL_ID` set, so the lead is Claude started there (the `lead` alias is dropped). A herdr-app terminal has no `HERDR_*` variables; panes and the sidebar work in the app (user, 2026-12-11); restore (check 6) checked in the TUI only | 2026-12-11 |
| Claude account by folder (ADR 0009) | `setup.ts --install-launcher` wrote `~/ai-foundation-data/launcher/claude` (sh shim) and `claude-account.ts`; `setup.ts --apply` rewrote the herdr `worker` and `scout` templates to the launcher path; `~/.bashrc` got `export PATH="$HOME/ai-foundation-data/launcher:$PATH"` at the end (no `~/.zshrc`); `accounts` added to `harness.json` by the user: `tokens.personal` → `~/ai-foundation-data/accounts/personal.token`, `folders` `~/pet` → `personal`. Setup check: every row `ok`; real claude `~/.local/bin/claude`; token mode 600, expires about 2027-12-18. Live: `claude auth status` in a folder under `~/pet` → `"authMethod": "oauth_token"`, in `/tmp` → `"claude.ai"`; a new herdr pane confirmed. Sessions started before the install keep their login until restarted | 2026-12-18 |
| Friction from the half-day | | |
