#!/usr/bin/env node
/** drift hook entry point (Stop, UserPromptSubmit). Logic — lib/drift.ts. */
import { makeDriftHandler } from '../lib/drift.ts';
import { runHook } from '../lib/shared/hook-runtime.ts';

await runHook('af-controls/drift', makeDriftHandler());
