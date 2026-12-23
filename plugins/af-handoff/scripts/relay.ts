#!/usr/bin/env node
/**
 * Detached handoff relay (lib/relay.ts): started by the Stop hook (restart) or `handoff.ts fork`, after which the
 * caller returns at once. Argument: the job as JSON. Always exit 0; a failure is logged as degraded and, when
 * desktop notifications are on, shown once. The handoff file stays on disk either way, so /clear or a fresh
 * session still continues from it.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { failureBody, relay, readCmdline, type Job } from '../lib/relay.ts';
import { logEvent, runTool, shortSession } from '../lib/shared/hook-runtime.ts';
import { notify } from '../lib/shared/notify.ts';

try {
  const job = JSON.parse(process.argv[2] ?? '') as Job;
  const result = await relay(job, {
    run: (cmd, args, opts) => runTool(cmd, args, opts),
    sleep: (ms) => sleep(ms).then(() => undefined),
    now: () => Date.now(),
    env: process.env,
    cmdline: readCmdline,
  });
  if (!result.ok) {
    logEvent({ session: shortSession(job.session ?? ''), plugin: 'af-handoff', hook: 'relay', kind: 'degraded', rule: result.rule, ...(result.tool ? { tool: result.tool } : {}) }, job.cwd);
    notify({ group: 'handoff', event: 'handoff relay failed', body: failureBody(result, job), session: job.session, cwd: job.cwd });
  } else if (result.warn) {
    logEvent({ session: shortSession(job.session ?? ''), plugin: 'af-handoff', hook: 'relay', kind: 'degraded', rule: result.warn }, job.cwd);
  }
} catch {
  logEvent({ plugin: 'af-handoff', hook: 'relay', kind: 'degraded', rule: 'relay-internal-error' }, undefined);
}
process.exit(0);
