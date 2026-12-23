#!/usr/bin/env node
/** SessionStart hook entry point: global rules + lead or research lead rules (herdr lead only) + project card (ADR 0004). Logic — lib/session-context.ts, lib/lead.ts. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { resetState } from '../lib/hints.ts';
import { housekeeping, leadContext, leadPaths, renderLeadRules, researchContext, sessionRole, unknownRoleContext } from '../lib/lead.ts';
import { commandPath, startLeadTitle } from '../lib/lead-title.ts';
import { buildSessionContext } from '../lib/session-context.ts';
import { loadHarnessConfig } from '../lib/shared/harness-config.ts';
import { herdrTerminal, runHook, runTool } from '../lib/shared/hook-runtime.ts';

const contextDir = path.join(import.meta.dirname, '..', 'context');
const workerScript = commandPath(path.join(import.meta.dirname, '..'), 'worker.ts');

await runHook('af-core/session-start', (input) => {
  // After /clear or compaction the agent no longer remembers hinted records — hints are useful again.
  if (typeof input.session_id === 'string' && (input.source === 'clear' || input.source === 'compact')) resetState(input.session_id);
  const rules = readFileSync(path.join(contextDir, 'global-rules.md'), 'utf8');
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
  let lead: string | undefined;
  let leadNotice: string | undefined;
  let sessionTitle: string | undefined;
  if (cwd) {
    const terminal = herdrTerminal();
    const role = sessionRole(cwd, terminal, runTool);
    if (role.kind === 'unknown') {
      leadNotice = `${role.reason} — lead rules not added`;
      if (terminal) lead = unknownRoleContext(terminal, workerScript);
    }
    if (role.kind === 'research-lead') {
      lead = researchContext(readFileSync(path.join(contextDir, 'research-lead-rules.md'), 'utf8'), role, workerScript);
      sessionTitle = startLeadTitle(input, role.terminal, ''); // no ledger: the title comes from the handoff or the first prompt
    }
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
