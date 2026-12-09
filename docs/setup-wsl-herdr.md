# Setup — WSL2 and herdr (ADR 0008, T16 and T15)

A step-by-step checklist for moving daily work into WSL2 and setting up herdr as the worker runtime. Written so an agent can follow it with me: run each step, show the real output, tick it, and stop at the first failure. Results go into the "Results" section at the end; findings that change a decision go into ADR 0008.

Order matters: the backup exists **before** client data moves, and herdr is checked on a throwaway repo before a real project.

## 0. Before starting

- [ ] Windows 11 (or Windows 10 22H2+) with virtualization enabled; `wsl --version` in PowerShell shows WSL 2.
- [ ] Note the current state on Windows: Claude Code version (`claude --version`), installed plugins (`claude plugin list`), Node version, where `~/ai-foundation-data/` and the secrets folder (`%APPDATA%\ai-foundation\secrets\`) live.
- [ ] One last `npm run metrics:baseline` on Windows — transcripts in the Windows `~/.claude/` are not visible from WSL; the report in `~/ai-foundation-data/metrics/` moves with the data.

## 1. WSL2 and the distribution

- [ ] Install a distribution: `wsl --install -d Ubuntu-24.04` (admin PowerShell); create the Linux user.
- [ ] `%UserProfile%\.wslconfig` — resources for several parallel sessions, for example:

  ```ini
  [wsl2]
  memory=16GB
  processors=8
  networkingMode=mirrored
  ```

  `networkingMode=mirrored` lets Windows and WSL share `localhost` (dev servers, Playwright). Adjust memory to the machine.
- [ ] `/etc/wsl.conf` inside WSL:

  ```ini
  [boot]
  systemd=true

  [interop]
  appendWindowsPath=false
  ```

  `appendWindowsPath=false` keeps Windows `node`, `claude` and `git` off the Linux `PATH`, so the Linux tools are always the ones that run. Then `wsl --shutdown` in PowerShell and reopen.
- [ ] Check: `cat /proc/version` mentions WSL2; `systemctl --user status` works; `which node claude git` shows nothing from `/mnt/c`.
- [ ] Windows Terminal: the Ubuntu profile starts in `~` (`//wsl$/Ubuntu-24.04/home/<user>`), not in `/mnt/c/...`.

## 2. Base tools

- [ ] `sudo apt update && sudo apt install -y git build-essential curl unzip python3 jq`
- [ ] Node ≥ 22.18 through a version manager (nvm or fnm); `node -v`.
- [ ] git identity copied from Windows (`git config --global user.name` / `user.email`), `git config --global core.autocrlf input`.
- [ ] Git credentials without tokens in files — the Windows Git Credential Manager from WSL:

  ```bash
  git config --global credential.helper "/mnt/c/Program\ Files/Git/mingw64/bin/git-credential-manager.exe"
  ```

  Check: `git ls-remote` on a private repo asks once through the Windows dialog and then works without asking. (Alternative: SSH keys inside WSL with `chmod 600`.)

## 3. Data, secrets and backup

- [ ] **Backup first.** Pick a tool that encrypts and deduplicates (for example `restic`), a repository on a path the Windows backup already covers (for example a folder on `D:` reached as `/mnt/d/...`) or an external disk; a systemd user timer runs it daily. Secrets are **not** in the backup.
- [ ] Copy the data: `cp -a /mnt/c/Users/<me>/ai-foundation-data ~/` — then fix permissions, because files from `/mnt/c` arrive as `777`: `chmod -R u=rwX,go= ~/ai-foundation-data`.
- [ ] First backup run and a test restore of one file into a temp folder.
- [ ] Secrets: try the system keychain (`secret-tool` with `gnome-keyring` under systemd). If it does not work reliably in WSL, use the fallback folder: copy `%APPDATA%\ai-foundation\secrets\` to `~/.config/ai-foundation/secrets/`, then `chmod 700` on folders and `600` on files. Record which one was chosen.
- [ ] `~/ai-foundation-data/private-names.txt` is present — the `names` check and the `pre-push` hook depend on it.
- [ ] The Windows copy stays read-only until step 7 is done; then it is archived, not kept in sync (one copy only — T16).

## 4. Repositories

- [ ] Fresh clones into the WSL filesystem, for example `~/work/<client>/<project>` and `~/pet/<project>` — not copies from `/mnt/c` (permissions and line endings).
- [ ] `projects.json`: entries matched by git remote work as is; entries registered by path are re-registered with the `project-knowledge` skill.
- [ ] The ai-foundation repo: clone, `npm ci`, `npm run hooks:install`, `npm run validate` — all green, `names` not skipped.
- [ ] **Decide the worktree location** (open item 7 in ADR 0008): herdr's `~/.herdr/worktrees/<repo>/<type>-<name>` (outside the repo, nothing to exclude) or the built-in `.claude/worktrees/` excluded via `.git/info/exclude` (vision, item 8). The guard (T3) and the lead rules (T8) use one location.

## 5. Claude Code inside WSL

- [ ] Install Claude Code inside WSL with the official installer from the Claude Code docs (read the script before running it); `claude --version` matches `config.claudeCodeVersion` in `package.json` or newer.
- [ ] Sign in (`claude`, then the login flow).
- [ ] Plugins: `claude plugin marketplace add GUSILLUS/ai-foundation`, then `claude plugin install af-core@ai-foundation` (and `af-controls`, `af-handoff`, `af-metrics`).
- [ ] Run the `setup` skill (`/af-core:setup`) and apply after checking: auto-compact window, transcript retention.
- [ ] Third-party plugins: only what the lean profile keeps (T13) — `figma` for UI work, the TypeScript LSP plugin with its server binary on `PATH` (G2), `superpowers` until our brainstorm skill. A fresh `plugin-audit` decides the rest later.
- [ ] Check in a sandbox repo: the start context appears (global rules + card), `env-guard` denies reading a test `.env`, `docs/install-check.md` passes.

## 6. Browser checks

- [ ] `npx playwright install --with-deps chromium` inside a project.
- [ ] Headless run of one existing Playwright test; a headed run shows a window on the Windows desktop through WSLg.
- [ ] Playwright MCP (if used) starts inside WSL; a page on `localhost` from a WSL dev server opens.
- [ ] Per-client browser profile for the Figma page (ADR 0007, G1) — created in WSL, signed in once, stored under `~/ai-foundation-data/` (never in a repo).

## 7. herdr setup and check (T15)

- [ ] Read herdr's agent guide (`https://herdr.dev/agent-guide.md`) before configuring anything — how agents are expected to drive herdr.
- [ ] Read herdr's install instructions on herdr.dev and the install script; install a **pinned** version; record the version and its release URL. License (Apache-2.0) confirmed for that release.
- [ ] `herdr --version`, `hc --version`; herdr config: `onboarding = false`, `session.resume_agents_on_restore = true`, the worktree directory from step 4.
- [ ] `herdr integration install claude`, then `herdr integration status` shows Claude as `current`; `python3` is on `PATH` (the state script needs it).
- [ ] Start herdr in Windows Terminal; open a pane in a **throwaway repo**; start `claude` there — the state shows in herdr's sidebar.

T15 checks (throwaway repo first):

1. [ ] **Worker round trip.** From the lead pane: create a worktree, `hc run --bg --rm --outlive-parent --name t1 --cwd <worktree> --label herdr.space=<space> --label herdr.tab=<tab> claude "say hi, then report with hc send <lead terminal>"`; `hc wait --children any` returns; the report arrives; `hc read --lines 50 t1` shows the worker's screen; the worker is visible in its own space and tab.
2. [ ] **Message.** `hc send t1 "<text>"` arrives as a chat message in the worker.
3. [ ] **Restart path (T11).** A new terminal with the same labels starts with a file loaded, then the old one is closed with `hc keep --off`, `hc kill`, `hc rm`; nothing is left in `hc ls --all`.
4. [ ] **Our hooks in panes.** `af-core` start context, `env-guard` denial, `af-handoff` snapshot on `/compact` — the same as outside herdr.
5. [ ] **Latency.** Time each of our hooks with a sample input inside WSL (input for T5); note the medians.
6. [ ] **Restore.** Close and reopen herdr; sessions and their state come back.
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
| WSL / distribution version | | |
| Claude Code version in WSL | | |
| herdr version (pinned) | | |
| Secrets mechanism | keychain / folder | |
| Backup tool and target | | |
| Worktree location | | |
| Hook latency medians (ms) | | |
| T15 checks 1–7 | | |
| Friction from the half-day | | |
