import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { CLAIM_WINDOW_MS, GC_DAYS, HANDOFF_NOTICES, RESTORED_MIN_WORK_TOKENS, check, claim, forkPath, gc, handoffAt, handoffPath, isForkFile, ownerPid, places, readUsage, register, restoreHandoff, stop, titleSlug, type StartRelay } from '../lib/auto.ts';
import type { Job } from '../lib/relay.ts';
import { restore, saveSnapshot } from '../lib/snapshot.ts';
import type { HookInput, HookOutcome } from '../lib/shared/hook-runtime.ts';
import type { Notice } from '../lib/shared/notify.ts';

// Synthetic data only.
let tmp: string;
let repo: string;
let env: NodeJS.ProcessEnv;
let transcript: string;
const SESSION = 'abcdef12-3456';

const asst = (tokens: number, sidechain = false) =>
  JSON.stringify({ type: 'assistant', isSidechain: sidechain, message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, cache_read_input_tokens: tokens - 10, cache_creation_input_tokens: 0 } } });
const toolResult = (chars: number) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(chars) }] } });
const title = (t: string) => JSON.stringify({ type: 'ai-title', aiTitle: t });

function input(event: string, extra: Partial<HookInput> = {}): HookInput {
  return { hook_event_name: event, session_id: SESSION, transcript_path: transcript, cwd: repo, ...extra } as HookInput;
}
const text = (o: HookOutcome | undefined) => (o && o.kind === 'context' ? `${o.text}|${o.notice ?? ''}` : o && o.kind === 'block' ? o.reason : '');

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'af-handoff-auto-'));
  repo = path.join(tmp, 'repo');
  mkdirSync(path.join(repo, '.git'), { recursive: true });
  writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  env = { AF_DATA_DIR: path.join(tmp, 'data'), CLAUDE_PLUGIN_DATA: path.join(tmp, 'plugin-data') };
  transcript = path.join(tmp, 'session.jsonl');
  writeFileSync(transcript, `${title('Fix the checkout flow')}\n${asst(20_000)}\n`);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('transcript usage', () => {
  test('context from the last main-chain assistant entry, tool output / 4, read incrementally', () => {
    let u = readUsage(transcript, undefined);
    assert.equal(u.context, 20_000);
    assert.equal(u.title, 'Fix the checkout flow');
    appendFileSync(transcript, `${toolResult(4_000)}\n${asst(50_000)}\n${asst(90_000, true)}\n`);
    u = readUsage(transcript, u);
    assert.equal(u.context, 50_000, 'a sidechain (subagent) entry does not count');
    assert.equal(u.tools, 1_000);
    appendFileSync(transcript, toolResult(400)); // no newline yet: not consumed
    const before = u.offset;
    u = readUsage(transcript, u);
    assert.equal(u.offset, before);
    assert.equal(u.tools, 1_000);
  });

  test('a rewritten (shorter) transcript starts over', () => {
    appendFileSync(transcript, `${asst(70_000)}\n`);
    const u = readUsage(transcript, undefined);
    writeFileSync(transcript, `${asst(5_000)}\n`);
    assert.equal(readUsage(transcript, u).context, 5_000);
  });

  test('handoff path: title slug + session, an existing file keeps its name', () => {
    const p = places(repo, env);
    assert.equal(titleSlug('Fix: the Checkout — flow!'), 'fix-the-checkout-flow');
    assert.equal(path.basename(handoffPath(p, SESSION, { offset: 0, context: 0, tools: 0, title: 'Fix it' })), 'fix-it-abcdef12.md');
    mkdirSync(p.handoffs, { recursive: true });
    writeFileSync(path.join(p.handoffs, 'older-name-abcdef12.md'), 'x');
    assert.equal(path.basename(handoffPath(p, SESSION, { offset: 0, context: 0, tools: 0, title: 'New title' })), 'older-name-abcdef12.md');
  });
});

describe('handoff name of a lead', () => {
  test('the "lead" prefix of our session title does not reach the file name', () => {
    const p = places(repo, env);
    const name = (u: { title?: string; customTitle?: string }) => path.basename(handoffPath(p, SESSION, { offset: 0, context: 0, tools: 0, ...u }));
    assert.equal(name({ customTitle: 'lead - upload retries' }), 'upload-retries-abcdef12.md');
    assert.equal(name({ customTitle: 'lead t7q', title: 'Fix it' }), 'fix-it-abcdef12.md');
    assert.equal(name({ customTitle: 'lead t7q' }), 'session-abcdef12.md');
    assert.equal(name({ customTitle: 'lead time report' }), 'lead-time-report-abcdef12.md');
  });
});

describe('check', () => {
  test('below the budget: nothing', () => {
    assert.equal(check(input('UserPromptSubmit'), env).kind, 'pass');
  });

  test('warn once; strong on every prompt and once after tools; tool output once', () => {
    appendFileSync(transcript, `${asst(160_000)}\n`);
    assert.match(text(check(input('PostToolUse'), env)), /Context budget reached: 160k/);
    assert.equal(check(input('PostToolUse'), env).kind, 'pass');
    appendFileSync(transcript, `${asst(240_000)}\n`);
    assert.match(text(check(input('PostToolUse'), env)), /CONTEXT LIMIT.*\n.*handoffs[\\/]fix-the-checkout-flow-abcdef12\.md/);
    assert.equal(check(input('PostToolUse'), env).kind, 'pass');
    assert.match(text(check(input('UserPromptSubmit'), env)), /CONTEXT LIMIT/);
    assert.match(text(check(input('UserPromptSubmit'), env)), /CONTEXT LIMIT/);
    appendFileSync(transcript, `${toolResult(1_500_000)}\n`);
    assert.match(text(check(input('PostToolUse'), env)), /Tool output in this session is about 375k/);
  });

  test('no transcript: pass, never an error', () => {
    assert.equal(check(input('PostToolUse', { transcript_path: path.join(tmp, 'missing.jsonl') }), env).kind, 'pass');
  });
});

describe('stop gate', () => {
  test('under the budget: stops freely', () => {
    assert.equal(stop(input('Stop'), env).kind, 'pass');
  });

  test('over the budget without a handoff: block with the exact path; on the retry let it stop once with a degradation', () => {
    appendFileSync(transcript, `${asst(155_000)}\n`);
    const o = stop(input('Stop'), { ...env, CLAUDE_PLUGIN_ROOT: '/plugins/af-handoff' });
    assert.equal(o.kind, 'block');
    assert.match(text(o), /handoffs[\\/]fix-the-checkout-flow-abcdef12\.md/);
    assert.match(text(o), /No secrets/);
    // The hook joins with node:path, which on Windows also turns the separators of the plugin root into backslashes.
    assert.ok(text(o).includes(`template (${path.join('/plugins/af-handoff', 'templates', 'handoff.md')})`), text(o));
    assert.equal(stop(input('Stop', { stop_hook_active: true }), env).kind, 'degrade');
    assert.equal(stop(input('Stop', { stop_hook_active: true }), env).kind, 'pass');
  });

  test('once written: the owner is registered and the user is told once to /clear', () => {
    appendFileSync(transcript, `${asst(155_000)}\n`);
    const p = places(repo, env);
    const file = handoffPath(p, SESSION, readUsage(transcript, undefined));
    mkdirSync(p.handoffs, { recursive: true });
    writeFileSync(file, '# Handoff\n');
    assert.match(text(stop(input('Stop'), env)), /\|handoff saved \(fix-the-checkout-flow-abcdef12\.md\)\. Run \/clear/);
    assert.equal(stop(input('Stop'), env).kind, 'pass');
    assert.equal(readFileSync(path.join(p.owners, String(ownerPid())), 'utf8'), file);
  });
});

describe('relay at the stop gate (handoff.restart)', () => {
  let jobs: Job[];
  const start: StartRelay = (job) => (jobs.push(job), true);
  const writeHandoff = () => {
    appendFileSync(transcript, `${asst(155_000)}\n`);
    const p = places(repo, env);
    const file = handoffPath(p, SESSION, readUsage(transcript, undefined));
    mkdirSync(p.handoffs, { recursive: true });
    writeFileSync(file, '# Handoff\n');
    return file;
  };
  const restartOn = (e: NodeJS.ProcessEnv) => {
    mkdirSync(path.join(e.AF_DATA_DIR!, 'config'), { recursive: true });
    writeFileSync(path.join(e.AF_DATA_DIR!, 'config', 'harness.json'), JSON.stringify({ handoff: { restart: true } }));
  };
  beforeEach(() => {
    jobs = [];
  });

  test('restart off (default): identical to before — /clear notice, no relay, even in herdr', () => {
    writeHandoff();
    assert.match(text(stop(input('Stop'), { ...env, HC_TERMINAL_ID: 't5' }, () => 'sent', start)), /Run \/clear/);
    assert.equal(jobs.length, 0);
  });

  test('restart on in herdr: one detached relay with the file, terminal and owner; the notice says a terminal takes over', () => {
    restartOn(env);
    const file = writeHandoff();
    const e = { ...env, HC_TERMINAL_ID: 't5' };
    assert.match(text(stop(input('Stop'), e, () => 'sent', start)), /fresh herdr terminal takes over/);
    assert.equal(stop(input('Stop'), e, () => 'sent', start).kind, 'pass', 'once per session');
    assert.equal(jobs.length, 1);
    assert.deepEqual(jobs[0], { mode: 'restart', place: 'herdr', file, cwd: repo, session: SESSION, owner: ownerPid(), terminal: 't5' });
  });

  test('restart on in tmux: relay into the pane', () => {
    restartOn(env);
    writeHandoff();
    assert.match(text(stop(input('Stop'), { ...env, TMUX: '/tmp/t', TMUX_PANE: '%2' }, () => 'sent', start)), /typed into this tmux pane/);
    assert.equal(jobs[0]?.place, 'tmux');
  });

  test('restart on anywhere else: one line asking for a fresh session in the same folder, no relay', () => {
    restartOn(env);
    writeHandoff();
    const o = text(stop(input('Stop'), env, () => 'sent', start));
    assert.ok(o.includes(`fresh Claude session in ${repo}`));
    assert.equal(jobs.length, 0);
  });

  test('a relayed session over warnTokens after two turns of re-reading does not relay again (the 2026-12-17 loop)', () => {
    // The user's config then: warn 80k, restart on. A relayed session starts at ~47k and is at ~91k two minutes later.
    mkdirSync(path.join(env.AF_DATA_DIR!, 'config'), { recursive: true });
    writeFileSync(path.join(env.AF_DATA_DIR!, 'config', 'harness.json'), JSON.stringify({ handoff: { restart: true, warnTokens: 80_000 } }));
    const p = places(repo, env);
    mkdirSync(p.handoffs, { recursive: true });
    const pinned = path.join(p.handoffs, 'old-work-99999999.md');
    writeFileSync(pinned, '# Handoff\n');
    const next = { session_id: 'fedcba98-7654', transcript_path: path.join(tmp, 'relayed.jsonl') };
    const e = { ...env, HC_TERMINAL_ID: 't6', AF_HANDOFF_FILE: pinned };
    assert.match(text(restoreHandoff(input('SessionStart', { source: 'startup', ...next }), e)), /Continuing from a handoff/);
    writeFileSync(next.transcript_path, `${asst(47_000)}\n${asst(61_000)}\n${asst(91_000)}\n`);
    assert.equal(check(input('PostToolUse', next), e, () => 'sent').kind, 'pass', 'no handoff note yet');
    assert.equal(stop(input('Stop', next), e, () => 'sent', start).kind, 'pass', 'the gate lets the fresh session stop');
    assert.equal(jobs.length, 0, 'no relay');

    // After real work (start + RESTORED_MIN_WORK_TOKENS) the gate asks for the handoff as usual.
    appendFileSync(next.transcript_path, `${asst(47_000 + RESTORED_MIN_WORK_TOKENS)}\n`);
    const o = stop(input('Stop', next), e, () => 'sent', start);
    assert.equal(o.kind, 'block');
    assert.match(text(o), /107k context tokens \(handoff at 107k\)/);
  });

  test('handoffAt: warnTokens unless restored; restored waits for real work, capped at strongTokens', () => {
    const cfg = { warnTokens: 150_000, strongTokens: 230_000 };
    assert.equal(handoffAt(cfg, { offset: 0, context: 0, tools: 0, start: 47_000 }), 150_000);
    assert.equal(handoffAt(cfg, { offset: 0, context: 0, tools: 0, start: 47_000, restored: true }), 150_000, 'the default leaves enough room');
    assert.equal(handoffAt({ ...cfg, warnTokens: 80_000 }, { offset: 0, context: 0, tools: 0, start: 47_000, restored: true }), 107_000);
    assert.equal(handoffAt(cfg, { offset: 0, context: 0, tools: 0, start: 200_000, restored: true }), 230_000);
    assert.equal(handoffAt({ ...cfg, warnTokens: 80_000 }, { offset: 0, context: 0, tools: 0, restored: true }), 80_000, 'no measurement yet');
  });

  test('a relay that cannot start degrades, never blocks', () => {
    restartOn(env);
    writeHandoff();
    const o = stop(input('Stop'), { ...env, HC_TERMINAL_ID: 't5' }, () => 'sent', () => false);
    assert.equal(o.kind, 'degrade');
    assert.equal(o.kind === 'degrade' && o.rule, 'relay-spawn');
  });
});

describe('fork files', () => {
  test('a separate file that the session handoff, Stop gate and /clear never mistake for their own', () => {
    const p = places(repo, env);
    const f = forkPath(p, SESSION, 'Payment retries', new Date('2026-12-16T10:20:30Z'));
    assert.equal(path.basename(f), 'fork-payment-retries-abcdef12-20261216102030.md');
    mkdirSync(p.handoffs, { recursive: true });
    assert.equal(isForkFile(p, f), false, 'not written yet');
    writeFileSync(f, '# Fork\n');
    assert.equal(isForkFile(p, f), true);
    assert.equal(path.basename(handoffPath(p, SESSION, { offset: 0, context: 0, tools: 0, title: 'Fix it' })), 'fix-it-abcdef12.md');
    assert.equal(isForkFile(p, path.join(tmp, path.basename(f))), false, 'outside the project folder');
  });

  test('a relay-pinned fork file is restored by the new session', () => {
    const p = places(repo, env);
    const f = forkPath(p, SESSION, 'retries');
    mkdirSync(p.handoffs, { recursive: true });
    writeFileSync(f, '# Fork\n\n## Next step\n\nDo it.\n');
    assert.match(text(restoreHandoff(input('SessionStart', { source: 'startup' }), { ...env, AF_HANDOFF_FILE: f })), /Continuing from a handoff/);
    assert.ok(existsSync(`${f}.done`));
  });
});

describe('desktop notifications', () => {
  let sent: Notice[];
  const send = (n: Notice) => (sent.push(n), 'sent');
  const events = () => sent.map((n) => n.event);
  beforeEach(() => {
    sent = [];
  });

  test('warn once, strong once per session (the note itself repeats), fixed text, project folder in cwd', () => {
    check(input('PostToolUse'), env, send);
    assert.deepEqual(sent, []);
    appendFileSync(transcript, `${asst(160_000)}\n`);
    check(input('PostToolUse'), env, send);
    check(input('PostToolUse'), env, send);
    assert.deepEqual(events(), [HANDOFF_NOTICES.warn.event]);
    assert.deepEqual(sent[0], { group: 'handoff', ...HANDOFF_NOTICES.warn, session: SESSION, cwd: repo });
    appendFileSync(transcript, `${asst(240_000)}\n`);
    check(input('UserPromptSubmit'), env, send);
    check(input('UserPromptSubmit'), env, send);
    check(input('PostToolUse'), env, send);
    assert.deepEqual(events(), [HANDOFF_NOTICES.warn.event, HANDOFF_NOTICES.strong.event]);
  });

  test('missed once on the retry; saved once after the handoff is written', () => {
    appendFileSync(transcript, `${asst(155_000)}\n`);
    stop(input('Stop'), env, send);
    assert.deepEqual(sent, [], 'the block itself does not notify: the session keeps working');
    stop(input('Stop', { stop_hook_active: true }), env, send);
    stop(input('Stop', { stop_hook_active: true }), env, send);
    assert.deepEqual(events(), [HANDOFF_NOTICES.missed.event]);
    const p = places(repo, env);
    mkdirSync(p.handoffs, { recursive: true });
    writeFileSync(handoffPath(p, SESSION, readUsage(transcript, undefined)), '# Handoff\n');
    stop(input('Stop'), env, send);
    stop(input('Stop'), env, send);
    assert.deepEqual(events(), [HANDOFF_NOTICES.missed.event, HANDOFF_NOTICES.saved.event]);
  });

  test('a notifier that failed is logged as degraded and does not change the outcome', () => {
    appendFileSync(transcript, `${asst(160_000)}\n`);
    const o = check(input('PostToolUse'), env, () => 'failed');
    assert.match(text(o), /Context budget reached/);
    const log = readFileSync(path.join(env.AF_DATA_DIR!, 'metrics', 'events.jsonl'), 'utf8');
    assert.match(log, /"plugin":"af-handoff","hook":"notify","kind":"degraded","rule":"notify-failed"/);
  });

  test('with no send given, the real notifier reads config: disabled by default, nothing spawned', () => {
    appendFileSync(transcript, `${asst(160_000)}\n`);
    assert.match(text(check(input('PostToolUse'), env)), /Context budget reached/);
    assert.equal(existsSync(path.join(env.CLAUDE_PLUGIN_DATA!, 'state', SESSION.replace(/[^A-Za-z0-9._-]/g, '_'), 'notify-handoff-handoff soon')), false);
  });
});

describe('restore', () => {
  function handoff(name: string, ageMs = 0): string {
    const p = places(repo, env);
    mkdirSync(p.handoffs, { recursive: true });
    const f = path.join(p.handoffs, name);
    writeFileSync(f, `# ${name}\n\n## Next step\n\nDo it.\n`);
    const t = (Date.now() - ageMs) / 1000;
    utimesSync(f, t, t);
    return f;
  }

  test('after /clear: the handoff this process registered, claimed once', () => {
    const f = handoff('a-11111111.md');
    register(places(repo, env), f);
    const o = restoreHandoff(input('SessionStart', { source: 'clear' }), env);
    assert.match(text(o), /Continuing from a handoff.*a-11111111\.md[\s\S]*Do it\.\|handoff loaded: a-11111111\.md/);
    assert.ok(existsSync(`${f}.done`) && !existsSync(f));
    assert.equal(restoreHandoff(input('SessionStart', { source: 'clear' }), env), undefined, 'the owner file is consumed');
  });

  describe('after /clear in a process that did not register the handoff (resumed after a restart)', () => {
    const snapshot = (session8: string) => {
      const p = places(repo, env);
      mkdirSync(p.root, { recursive: true });
      writeFileSync(path.join(p.root, `20261215-025658-clear-${session8}.md`), '# Session snapshot\n');
      mkdirSync(p.state, { recursive: true });
      writeFileSync(path.join(p.state, `cleared-${ownerPid()}`), session8); // SessionEnd(clear) writes both
    };

    test('the cleared session’s handoff, named by its -clear- snapshot, is claimed and announced', () => {
      const f = handoff('x-abcd1234.md', 23 * 3_600_000);
      snapshot('abcd1234');
      const o = restoreHandoff(input('SessionStart', { source: 'clear' }), env);
      assert.match(text(o), /Continuing from a handoff.*x-abcd1234\.md[\s\S]*Do it\.\|handoff loaded: x-abcd1234\.md/);
      assert.ok(existsSync(`${f}.done`) && !existsSync(f));
    });

    test('not one a live process owns', () => {
      const f = handoff('x-abcd1234.md');
      snapshot('abcd1234');
      register(places(repo, env), f, process.pid); // a live process
      assert.equal(restoreHandoff(input('SessionStart', { source: 'clear' }), env), undefined);
      assert.ok(existsSync(f));
    });

    test('a handoff this process registered still wins', () => {
      const mine = handoff('mine-11111111.md');
      const other = handoff('x-abcd1234.md');
      snapshot('abcd1234');
      register(places(repo, env), mine);
      assert.match(text(restoreHandoff(input('SessionStart', { source: 'clear' }), env)), /handoff loaded: mine-11111111\.md/);
      assert.ok(existsSync(other), 'the cleared session’s handoff is left alone');
    });

    test('a snapshot without a handoff of that session: nothing claimed', () => {
      const f = handoff('y-99990000.md');
      snapshot('abcd1234');
      assert.equal(restoreHandoff(input('SessionStart', { source: 'clear' }), env), undefined);
      assert.ok(existsSync(f));
    });
  });

  test('a pinned file (AF_HANDOFF_FILE) wins', () => {
    handoff('newer-22222222.md');
    const pinned = handoff('pinned-33333333.md', 60_000);
    assert.match(text(restoreHandoff(input('SessionStart', { source: 'startup' }), { ...env, AF_HANDOFF_FILE: pinned })), /pinned-33333333/);
  });

  test('a pinned file outside the project handoff folder is ignored and left untouched', () => {
    const outside = path.join(repo, 'notes.md');
    writeFileSync(outside, 'not a handoff');
    assert.equal(restoreHandoff(input('SessionStart', { source: 'clear' }), { ...env, AF_HANDOFF_FILE: outside }), undefined);
    assert.ok(existsSync(outside) && !existsSync(`${outside}.done`));
  });

  test('a plain start: the newest unclaimed fresh handoff whose owner is gone; not one a live process owns, not an old one', () => {
    const owned = handoff('owned-44444444.md');
    handoff('older-55555555.md', 3_600_000);
    handoff('stale-66666666.md', CLAIM_WINDOW_MS + 60_000);
    const p = places(repo, env);
    register(p, owned, process.pid); // a live process
    register(p, path.join(p.handoffs, 'x.md'), 2 ** 22 + 12_345); // a dead pid: its owner file is cleaned up
    assert.match(text(restoreHandoff(input('SessionStart', { source: 'startup' }), env)), /older-55555555/);
    assert.equal(restoreHandoff(input('SessionStart', { source: 'startup' }), env), undefined);
    assert.ok(!existsSync(path.join(p.owners, String(2 ** 22 + 12_345))));
  });

  test('resume and compact do not claim', () => {
    handoff('b-77777777.md');
    assert.equal(restoreHandoff(input('SessionStart', { source: 'resume' }), env), undefined);
    assert.equal(restoreHandoff(input('SessionStart', { source: 'compact' }), env), undefined);
  });

  test('a long handoff is cut at the start limit with a pointer to the rest', () => {
    const f = handoff('long-88888888.md');
    writeFileSync(f, 'y'.repeat(20_000));
    const t = text(restoreHandoff(input('SessionStart', { source: 'startup' }), env));
    assert.ok(t.length < 9_000);
    assert.match(t, /cut; the rest is in .*long-88888888\.md\.done/);
  });

  test('claim is exclusive; gc removes files older than 30 days', () => {
    const f = handoff('c-99999999.md');
    assert.ok(claim(f));
    assert.equal(claim(f), undefined);
    const old = handoff('old-00000000.md');
    const t = (Date.now() - (GC_DAYS + 1) * 86_400_000) / 1000;
    utimesSync(old, t, t);
    gc(places(repo, env));
    assert.ok(!existsSync(old));
  });
});

describe('a lead and workers share one handoff folder', () => {
  let wt: string;
  beforeEach(() => {
    // A linked worktree as git lays it out: `.git` file, `gitdir` with `commondir`.
    const gitDir = path.join(repo, '.git', 'worktrees', 'fix-a');
    wt = path.join(tmp, 'wt', 'fix-a');
    mkdirSync(gitDir, { recursive: true });
    mkdirSync(wt, { recursive: true });
    writeFileSync(path.join(gitDir, 'commondir'), '../..\n');
    writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/fix/a\n');
    writeFileSync(path.join(wt, '.git'), `gitdir: ${gitDir}\n`);
  });
  const LEAD = '11111111-lead';
  const WORKER = '22222222-work';
  const NEXT = '33333333-next';
  const at = (cwd: string, session: string, event = 'SessionStart', source = 'startup') => input(event, { cwd, session_id: session, source } as Partial<HookInput>);
  /** The session runs once (its state is recorded) and writes its handoff. */
  const writes = (cwd: string, session: string) => {
    check(at(cwd, session, 'UserPromptSubmit'), env);
    const p = places(cwd, env);
    mkdirSync(p.handoffs, { recursive: true });
    const file = path.join(p.handoffs, `piece-${session.slice(0, 8)}.md`);
    writeFileSync(file, `handoff of ${session}`);
    return file;
  };

  test('a worktree shares the folder of the main checkout', () => {
    assert.equal(places(wt, env).root, places(repo, env).root);
  });
  test('after /clear each gets its own handoff, whoever cleared last', () => {
    writes(repo, LEAD);
    writes(wt, WORKER);
    const now = new Date();
    saveSnapshot(at(repo, LEAD, 'SessionEnd'), 'clear', env, now, 1001);
    saveSnapshot(at(wt, WORKER, 'SessionEnd'), 'clear', env, new Date(now.getTime() + 2000), 1002);
    assert.match(text(restoreHandoff(at(repo, NEXT, 'SessionStart', 'clear'), env, Date.now(), 1001)), /handoff of 11111111/);
    assert.match(text(restoreHandoff(at(wt, NEXT, 'SessionStart', 'clear'), env, Date.now(), 1002)), /handoff of 22222222/);
  });
  test('after /clear a process whose session left no handoff takes nobody else\'s', () => {
    writes(wt, WORKER);
    saveSnapshot(at(wt, WORKER, 'SessionEnd'), 'clear', env, new Date(), 1002);
    assert.equal(restoreHandoff(at(repo, NEXT, 'SessionStart', 'clear'), env, Date.now(), 1001), undefined);
    assert.equal(restore(at(repo, NEXT, 'SessionStart', 'clear'), env, new Date(), 1001).kind, 'pass');
  });
  test('a plain start takes only a handoff written in the same checkout', () => {
    const file = writes(repo, LEAD);
    assert.equal(restoreHandoff(at(wt, NEXT), env), undefined, 'a new worker leaves the lead\'s');
    assert.ok(existsSync(file));
    writes(wt, WORKER);
    assert.match(text(restoreHandoff(at(repo, NEXT), env)), /handoff of 11111111/);
    assert.equal(restoreHandoff(at(repo, NEXT), env), undefined, 'the lead leaves the worker\'s');
    assert.match(text(restoreHandoff(at(wt, NEXT), env)), /handoff of 22222222/);
  });
  test('a fork written by a worker stays in its checkout; a handoff with no recorded checkout belongs to the main one', () => {
    check(at(wt, WORKER, 'UserPromptSubmit'), env);
    const p = places(wt, env);
    mkdirSync(p.handoffs, { recursive: true });
    writeFileSync(forkPath(p, WORKER, 'side'), 'worker fork');
    assert.equal(restoreHandoff(at(repo, NEXT), env), undefined);
    writeFileSync(path.join(p.handoffs, 'legacy-99999999.md'), 'legacy');
    assert.match(text(restoreHandoff(at(repo, NEXT), env)), /legacy/);
  });
  test('a worker gets no pointer to a manual handoff of the shared folder', () => {
    const p = places(repo, env);
    mkdirSync(p.root, { recursive: true });
    writeFileSync(path.join(p.root, '20261213-100000-manual.md'), 'lead');
    assert.equal(restore(at(wt, NEXT), env).kind, 'pass');
    assert.equal(restore(at(repo, NEXT), env).kind, 'context');
  });
  test('a handoff written in the worktree before the folders were shared is still found there', () => {
    const old = path.join(env.AF_DATA_DIR!, 'unregistered', wt.replace(/[^a-zA-Z0-9]/g, '-').slice(-120), 'handoff');
    mkdirSync(path.join(old, 'handoffs'), { recursive: true });
    writeFileSync(path.join(old, 'handoffs', 'was-44444444.md'), 'from before');
    assert.match(text(restoreHandoff(at(wt, NEXT), env)), /from before/);
  });
});
