// Generated from shared/managed-settings.ts by `npm run sync`. Do not edit — make changes in shared/managed-settings.ts.
/**
 * Claude Code user settings that AI Foundation manages (af-core `setup` writes them, the af-controls
 * guard keeps the agent from editing them). One list, so the writer and the guard never disagree.
 *
 * Canonical source — shared/managed-settings.ts; copies in plugins/<plugin>/lib/shared/
 * are created by `npm run sync`. Edit only the canonical file.
 */

/** Scalar keys (dotted paths in settings.json). */
export const MANAGED_KEYS = ['env.CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'cleanupPeriodDays'] as const;

export interface DenyRule {
  rule: string;
  why: string;
}

/**
 * `permissions.deny` entries (stage-3-plan §7, "Built-in deny rules"; ADR 0007 G7 step 1).
 * Bash rules match the command text after Claude Code splits compound commands and strips wrappers;
 * a `*` in the middle covers flags written later in the command. They are not a security boundary
 * (`/usr/bin/git`, `sh -c` slip past) — the guard and review cover the rest.
 */
export const DENY_RULES: DenyRule[] = [
  { rule: 'Bash(git push --force*)', why: 'force push rewrites shared history' },
  { rule: 'Bash(git push * --force*)', why: 'force push rewrites shared history' },
  { rule: 'Bash(git push -f*)', why: 'force push rewrites shared history' },
  { rule: 'Bash(git push * -f*)', why: 'force push rewrites shared history' },
  { rule: 'Bash(git reset --hard*)', why: 'drops uncommitted work' },
  { rule: 'Bash(git reset * --hard*)', why: 'drops uncommitted work' },
  { rule: 'Bash(git clean -f*)', why: 'deletes untracked files' },
  { rule: 'Bash(git clean -d*)', why: 'deletes untracked files' },
  { rule: 'Bash(git clean -x*)', why: 'deletes untracked and ignored files' },
  { rule: 'Bash(git clean * -f*)', why: 'deletes untracked files' },
  { rule: 'Bash(git branch -D *)', why: 'deletes a branch without the merge check' },
  { rule: 'Bash(git branch * -D *)', why: 'deletes a branch without the merge check' },
  { rule: 'Bash(npm publish*)', why: 'publishing is mine to do' },
  { rule: 'Bash(rm -rf /*)', why: 'recursive delete by absolute path — outside the working tree or by mistake' },
  { rule: 'Bash(rm -rf ~*)', why: 'recursive delete in the home folder' },
  { rule: 'Bash(rm -rf ..*)', why: 'recursive delete above the working folder' },
  { rule: 'Bash(rm -fr /*)', why: 'recursive delete by absolute path — outside the working tree or by mistake' },
  { rule: 'Bash(rm -fr ~*)', why: 'recursive delete in the home folder' },
  { rule: 'Bash(rm -fr ..*)', why: 'recursive delete above the working folder' },
];
