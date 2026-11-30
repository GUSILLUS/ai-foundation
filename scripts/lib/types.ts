export interface CheckResult {
  errors: string[];
  warnings: string[];
  notes: string[];
  /** Reason the check was skipped; if set, errors are ignored. */
  skipped?: string;
}

export interface Context {
  /** Absolute path to the root of the repository being checked. */
  root: string;
  /** git log arguments for checking commit messages (`--commits`). */
  commits?: string[];
  /** Base for the version check (`--base`); without it — the branch upstream. */
  base?: string;
}

export interface Check {
  id: string;
  title: string;
  run: (ctx: Context) => CheckResult | Promise<CheckResult>;
}

export function emptyResult(): CheckResult {
  return { errors: [], warnings: [], notes: [] };
}
