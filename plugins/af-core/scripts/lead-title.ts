#!/usr/bin/env node
/** `node lead-title.ts "<theme>"`: the lead session writes what it is about; the next prompt puts it in the title. */
import { writeTheme } from '../lib/lead-title.ts';

const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
const raw = process.argv.slice(2).join(' ');
try {
  if (!sessionId) throw new Error('CLAUDE_CODE_SESSION_ID is not set: run this from a Claude Code session');
  const theme = writeTheme(sessionId, raw);
  if (!theme) throw new Error('usage: lead-title.ts "<theme, 2-5 words>"');
  console.log(`Lead title from the next prompt: lead - ${theme}`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
