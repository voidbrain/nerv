// F-164-T92: a queue's state and why its agent cannot run, in plain words. Invented runners, errors and times only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  afterRunFailure,
  allowanceProvider,
  classifyRunFailure,
  describeFailure,
  queueState,
  quotaResetAt,
  runnersWithRoom,
} from '../src/queue-health.ts';
import type { AllowanceSnapshot } from '../src/usage-allowance.ts';

const NOW = Date.parse('2026-12-14T10:00:00Z');

test('B-439-T07: a full window the usage view marks stale does not keep a provider from offering room', () => {
  const codex = (observedAt: string): AllowanceSnapshot[] => [
    {
      provider: 'codex',
      observedAt,
      buckets: [{ bucket: 'session', usedPercent: 100, windowMinutes: 300, resetsAt: null }],
    },
  ];
  // Read 6 hours ago for a 5-hour window: unknown, not full. Read 1 hour ago: still full.
  assert.deepEqual(runnersWithRoom('claude', codex('2026-12-14T04:00:00Z'), NOW, false), ['codex']);
  assert.deepEqual(runnersWithRoom('claude', codex('2026-12-14T09:00:00Z'), NOW, false), []);
});

test('a runner that is not installed is runner-missing, with the fix to paste in both languages', () => {
  const f = classifyRunFailure('claude', 'setup: claude is not installed or not on PATH (claude)');
  assert.equal(f.cause, 'runner-missing');
  assert.match(f.en.reason, /claude/);
  assert.match(f.en.fix, /claude --version/);
  assert.match(f.it.fix, /claude --version/);
  assert.notEqual(f.en.reason, f.it.reason);
});

test('a signed-out runner is signed-out and names its own sign-in command', () => {
  assert.equal(classifyRunFailure('claude', 'claude exit 1: Invalid API key · Please run /login').cause, 'signed-out');
  const codex = classifyRunFailure('codex', 'codex exit 1: Not logged in. Run codex login');
  assert.equal(codex.cause, 'signed-out');
  assert.match(codex.en.fix, /codex login/);
});

test('a bad configuration is bad-config', () => {
  assert.equal(
    classifyRunFailure('opencode', 'OpenCode needs a local model, for example qwen3-coder:30b.').cause,
    'bad-config',
  );
  assert.equal(classifyRunFailure('claude', 'setup: claude could not start: EACCES').cause, 'bad-config');
});

test('B-493-T07: a refused agy sandbox self-check says so, and no agy run follows until the owner acts', () => {
  const failed = (why: string) =>
    classifyRunFailure('antigravity', `setup: agy's sandbox self-check failed, so the job did not run: ${why}`);
  // What the check names can hold the words of another cause: a saved rule, the end of an attempt.
  for (const why of [
    'agy has allow rules: command(codex login); it runs them outside its sandbox, for a job as well',
    'the attempt to signal ended ENOENT, not refused by the sandbox',
    'agy exit 1: something else',
  ]) {
    const f = failed(why);
    assert.equal(f.cause, 'sandbox-check', why);
    assert.match(f.en.reason, /sandbox/);
    assert.match(f.en.fix, /Pause, then Resume/);
    assert.match(f.it.fix, /Metti in pausa e poi Riprendi/);
  }
  assert.deepEqual(afterRunFailure({ cause: 'sandbox-check', resetAt: null }, 1, '', NOW), {
    do: 'stuck',
    stepBack: true,
    notify: true,
    logTail: null,
  });
  // The queue says which rule is in the way and the line that moves it, and any other reason as it is.
  const shared =
    'agy has saved rules that also apply to a job: command(gh). Move them with: node ~/x/tools/agy-shared-rules.mjs';
  const words = describeFailure(
    'sandbox-check',
    'antigravity',
    null,
    `setup: agy's sandbox self-check failed, so the job did not run: ${shared}`,
  );
  assert.match(words.en.reason, /command\(gh\)/);
  assert.match(words.en.fix, /node ~\/x\/tools\/agy-shared-rules\.mjs.*Pause, then Resume/);
  assert.match(words.it.reason, /command\(gh\)/);
  assert.match(words.it.fix, /node ~\/x\/tools\/agy-shared-rules\.mjs.*Metti in pausa e poi Riprendi/);
  assert.match(failed('agy did not run the canary: no call').en.reason, /agy did not run the canary: no call/);
  // agy itself could not answer: its own cause. An agy that updated itself is tried once more.
  assert.equal(failed('agy exit 1: 429 Too Many Requests').cause, 'rate-limit');
  assert.equal(failed('agy exit 1: not logged in').cause, 'signed-out');
  assert.equal(failed('agy updated itself from 1.6.2 to 1.6.3 during the check; start the job again').cause, 'crash');
});

test('a usage limit with its reset is quota and keeps the reset time', () => {
  const at = NOW + 3_600_000;
  const f = classifyRunFailure('claude', 'Claude AI usage limit reached', at);
  assert.equal(f.cause, 'quota');
  assert.equal(f.resetAt, new Date(at).toISOString());
});

test('a rate limit is rate-limit; a timeout is timeout; anything else is a crash', () => {
  assert.equal(classifyRunFailure('codex', 'codex exit 1: 429 Too Many Requests').cause, 'rate-limit');
  assert.equal(classifyRunFailure('claude', 'claude timed out after 1800000 ms').cause, 'timeout');
  assert.equal(classifyRunFailure('claude', 'claude exit 137: segmentation fault').cause, 'crash');
});

test('F-239-T02: a job that met the Git settings question is no crash: it starts again after the answer, however often', () => {
  for (const attempt of [1, 2, 5])
    assert.deepEqual(afterRunFailure({ cause: 'git-settings', resetAt: null }, attempt, '', NOW), {
      do: 'retry',
      freshSession: true,
    });
  // What an agent prints never makes it that.
  assert.equal(classifyRunFailure('claude', 'Keep the settings of now, git-settings').cause, 'crash');
});

test('cannot start: the queue is stuck, the step goes back to Ready and the owner gets one message', () => {
  for (const cause of ['runner-missing', 'signed-out', 'bad-config'] as const) {
    assert.deepEqual(afterRunFailure({ cause, resetAt: null }, 1, '', NOW), {
      do: 'stuck',
      stepBack: true,
      notify: true,
      logTail: null,
    });
  }
});

test('a quota or rate limit waits until the reset, then resumes on its own, telling no one', () => {
  const resetAt = '2026-12-14T11:00:00.000Z';
  assert.deepEqual(afterRunFailure({ cause: 'quota', resetAt }, 1, '', NOW), { do: 'wait', until: resetAt });
  assert.deepEqual(afterRunFailure({ cause: 'rate-limit', resetAt }, 3, '', NOW), { do: 'wait', until: resetAt });
});

test('a limit with no reset, or a reset already past, is stuck rather than retried in a loop', () => {
  assert.equal(afterRunFailure({ cause: 'quota', resetAt: null }, 1, '', NOW).do, 'stuck');
  assert.equal(afterRunFailure({ cause: 'rate-limit', resetAt: '2026-12-14T09:00:00.000Z' }, 1, '', NOW).do, 'stuck');
});

test('a crash or timeout is retried once in a fresh session; the second makes the queue stuck with the log tail', () => {
  assert.deepEqual(afterRunFailure({ cause: 'crash', resetAt: null }, 1, 'x', NOW), {
    do: 'retry',
    freshSession: true,
  });
  assert.deepEqual(afterRunFailure({ cause: 'timeout', resetAt: null }, 1, 'x', NOW), {
    do: 'retry',
    freshSession: true,
  });
  const log = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
  const second = afterRunFailure({ cause: 'crash', resetAt: null }, 2, log, NOW);
  assert.equal(second.do, 'stuck');
  assert.ok(second.do === 'stuck' && second.notify && !second.stepBack);
  assert.equal(second.do === 'stuck' && second.logTail, log.split('\n').slice(-10).join('\n'));
});

test("quotaResetAt reads the provider's full window's reset from the usage data, the latest when several are full", () => {
  const snap = (provider: string, buckets: AllowanceSnapshot['buckets']): AllowanceSnapshot => ({
    provider,
    observedAt: '2026-12-14T09:55:00Z',
    buckets,
  });
  const snaps = [
    snap('claude', [
      { bucket: 'session', usedPercent: 100, windowMinutes: 300, resetsAt: '2026-12-14T12:00:00Z' },
      { bucket: 'week', usedPercent: 100, windowMinutes: 10080, resetsAt: '2026-12-16T00:00:00Z' },
      { bucket: 'month', usedPercent: 40, windowMinutes: null, resetsAt: '2026-12-31T00:00:00Z' },
    ]),
    snap('codex', [{ bucket: 'session', usedPercent: 60, windowMinutes: 300, resetsAt: '2026-12-14T11:00:00Z' }]),
  ];
  assert.equal(quotaResetAt('claude', snaps, NOW), '2026-12-16T00:00:00.000Z');
  assert.equal(quotaResetAt('codex', snaps, NOW), null);
  assert.equal(quotaResetAt('opencode', snaps, NOW), null);
  const past = [
    snap('claude', [{ bucket: 's', usedPercent: 100, windowMinutes: 300, resetsAt: '2026-12-14T09:00:00Z' }]),
  ];
  assert.equal(quotaResetAt('claude', past, NOW), null);
});

test('queueState: Paused, Stuck, Running, Waiting or Idle, in that order, with the reason in words', () => {
  const stuck = classifyRunFailure('claude', 'setup: claude is not installed or not on PATH (claude)');
  assert.equal(queueState({ paused: true, stuck, running: true, waits: null, openSteps: 3 }).state, 'paused');
  const s = queueState({ paused: false, stuck, running: false, waits: null, openSteps: 3 });
  assert.equal(s.state, 'stuck');
  assert.equal(s.reason?.en, stuck.en.reason);
  assert.equal(queueState({ paused: false, stuck: null, running: true, waits: null, openSteps: 3 }).state, 'running');
  const w = queueState({
    paused: false,
    stuck: null,
    running: false,
    waits: { until: '2026-12-14T11:00:00.000Z' },
    openSteps: 3,
  });
  assert.equal(w.state, 'waiting');
  assert.match(w.reason?.en ?? '', /2026-12-14T11:00/);
  const p = queueState({ paused: false, stuck: null, running: false, waits: { on: ['nerv:F-101-T01'] }, openSteps: 3 });
  assert.equal(p.state, 'waiting');
  assert.match(p.reason?.it ?? '', /nerv:F-101-T01/);
  assert.deepEqual(queueState({ paused: false, stuck: null, running: false, waits: null, openSteps: 0 }), {
    state: 'idle',
    reason: null,
  });
});

test('B-476-T01: a job sent back for committing its fix with its test is retried once, then Stuck, in both languages', () => {
  assert.deepEqual(afterRunFailure({ cause: 'test-first', resetAt: null }, 1, '', NOW), {
    do: 'retry',
    freshSession: true,
  });
  const second = afterRunFailure({ cause: 'test-first', resetAt: null }, 2, '', NOW);
  assert.equal(second.do, 'stuck');
  const words = describeFailure('test-first', 'claude', null);
  assert.match(words.en.reason, /failing test/);
  assert.match(words.it.reason, /test che fallisce/);
});

test('B-551-T01: a job sent back for its missing fix is retried once, then Stuck, in both languages', () => {
  assert.equal(afterRunFailure({ cause: 'fix-missing', resetAt: null }, 1, '', NOW).do, 'retry');
  assert.equal(afterRunFailure({ cause: 'fix-missing', resetAt: null }, 2, '', NOW).do, 'stuck');
  const words = describeFailure('fix-missing', 'claude', null);
  assert.match(words.en.reason, /only the failing test, the fix is missing/);
  assert.match(words.it.reason, /solo il test che fallisce, manca la correzione/);
});

test('B-492-T01: an Antigravity job counts against the group its model is in; any other runner against its own name', () => {
  assert.equal(allowanceProvider('antigravity', 'default'), 'antigravity');
  assert.equal(allowanceProvider('antigravity', 'gemini-4-hydrogen-medium'), 'antigravity');
  assert.equal(allowanceProvider('antigravity', 'claude-invented'), 'antigravity-others');
  assert.equal(allowanceProvider('antigravity', 'gpt-invented'), 'antigravity-others');
  assert.equal(allowanceProvider('codex', 'gpt-invented'), 'codex');
});

test('B-582: a job stopped by its use limit leaves its step out: no retry, not Stuck, in both languages', () => {
  assert.deepEqual(afterRunFailure({ cause: 'use-limit', resetAt: null }, 1, '', NOW), { do: 'skip' });
  const words = describeFailure('use-limit', 'claude', null);
  assert.equal(words.en.reason, 'Stopped: it reached its limit.');
  assert.equal(words.it.reason, 'Fermato: ha raggiunto il suo limite.');
});

// F-268-T05
test('the day’s API credit is no failure of the step: it starts again', () => {
  assert.deepEqual(afterRunFailure({ cause: 'day-credit', resetAt: null }, 3, '', NOW), {
    do: 'retry',
    freshSession: true,
  });
  const words = describeFailure('day-credit', 'claude-sdk', null);
  assert.match(words.en.reason, /day's API credit/);
  assert.match(words.it.reason, /credito API/);
});
