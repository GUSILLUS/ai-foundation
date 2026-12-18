#!/usr/bin/env node
/** SessionStart hook entry point: global rules + lead rules (herdr lead only) + project card (ADR 0004). Logic — lib/session-context.ts, lib/lead.ts. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { resetState } from '../lib/hints.ts';
import { housekeeping, leadContext, leadPaths, renderLeadRules, sessionRole } from '../lib/lead.ts';
import { startLeadTitle } from '../lib/lead-title.ts';
import { buildSessionContext } from '../lib/session-context.ts';
import { loadHarnessConfig } from '../lib/shared/harness-config.ts';
import { herdrTerminal, runHook, runTool } from '../lib/shared/hook-runtime.ts';

const contextDir = path.join(import.meta.dirname, '..', 'context');
const workerScript = path.join(import.meta.dirname, '..', 'scripts', 'worker.ts');

await runHook('af-core/session-start', (input) => {
  // After /clear or compaction the agent no longer remembers hinted records — hints are useful again.
  if (typeof input.session_id === 'string' && (input.source === 'clear' || input.source === 'compact')) resetState(input.session_id);
  const rules = readFileSync(path.join(contextDir, 'global-rules.md'), 'utf8');
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
  let lead: string | undefined;
  let leadNotice: string | undefined;
  let sessionTitle: string | undefined;
  if (cwd) {
    const role = sessionRole(cwd, herdrTerminal(), runTool);
    if (role.kind === 'unknown') leadNotice = `${role.reason} — lead rules not added`;
    if (role.kind === 'lead') {
      const paths = leadPaths(role.root, workerScript);
      const template = readFileSync(path.join(contextDir, 'lead-rules.md'), 'utf8');
      const hk = housekeeping(role.porcelain, loadHarnessConfig().worktreeDir, runTool);
      lead = leadContext(renderLeadRules(template, paths), role, paths, hk);
      sessionTitle = startLeadTitle(input, role.terminal, paths.ledger);
    }
  }
  const out = buildSessionContext(input, { rules, lead });
  if (out.kind !== 'context') return out;
  return { ...out, ...(sessionTitle ? { sessionTitle } : {}), ...(leadNotice ? { notice: out.notice ? `${out.notice}; ${leadNotice}` : leadNotice } : {}) };
});
