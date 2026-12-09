#!/usr/bin/env node
/** friction hook entry point (PostToolUseFailure, PermissionDenied). Logic — lib/friction.ts. */
import { makeFrictionHandler } from '../lib/friction.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-metrics/friction', makeFrictionHandler());
