#!/usr/bin/env node
/** digest hook entry point (SessionStart). Logic — lib/friction.ts. */
import { makeDigestHandler } from '../lib/friction.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-metrics/digest', makeDigestHandler());
