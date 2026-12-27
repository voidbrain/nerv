import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { limitResetOf } from '../src/agent-limits.ts';
import { createAgentRunner, parseAgentOutput } from '../src/coding-agents.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { classifyRunFailure } from '../src/queue-health.ts';
import { ModelBudget, ModelBusyError } from '../src/model-budget.ts';
import { NEEDS_ATTENTION, sessionLimitNotice } from '../src/session-limit-resume.ts';
import { Store } from '../src/store.ts';
import { toolDirs } from '../src/tool-path.ts';

// F-090-T14: a local coding job's lease on its model across the process boundary, and the session-limit hand-off.
// Neutral invented repositories, models and sessions; no real agent or model runs.
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sample = () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-job-budget-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  return { root, repo, store };
};

describe('F-090-T14 local model lease', () => {
  it('a slot held by a coding job is taken from chat; all slots held tells chat at once instead of waiting', async () => {
    const budget = new ModelBudget({ default: 2, perModel: {} });
    const one = await budget.acquire('qwen3-coder:30b', undefined, 1);
    // The job holds one of the two slots: a second chat call waits for the first.
    let second = false;
    const waiting = budget.acquire('qwen3-coder:30b', undefined, 1).then((l) => ((second = true), l));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(second, false);
    one.release();
    (await waiting).release();
    await assert.rejects(budget.acquire('qwen3-coder:30b', undefined, 2), ModelBusyError);
    const other = await budget.acquire('gemma4:12b', undefined, 0);
    other.release();
  });

  it('an OpenCode job holds a lease on its model for its whole run and frees it when it ends', async () => {
    const { repo, store } = sample();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async () => {
        await gate;
        return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
      },
      notify: () => {},
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const job = store.codingJobs.start(
      { repoId: 'sample', agent: 'opencode', model: 'qwen3-coder:30b', prompt: 'p' },
      sortie,
    );
    assert.deepEqual(store.codingJobs.modelLeases(), { 'qwen3-coder:30b': 1 });
    release();
    await store.codingJobs.settled(job.jobId);
    assert.deepEqual(store.codingJobs.modelLeases(), {});
  });
});

describe('F-090-T14 session-limit hand-off', () => {
  it('reads a Claude usage limit and its reset time from the JSON result', () => {
    const limited = parseAgentOutput(
      'claude',
      JSON.stringify({ is_error: true, result: 'Claude AI usage limit reached|1733212800', session_id: 'sess-abc123' }),
    );
    assert.equal(limited.limitResetAt, 1733212800_000);
    assert.equal(limited.sessionId, 'sess-abc123');
    const other = parseAgentOutput(
      'claude',
      JSON.stringify({ is_error: true, result: 'tool failed', session_id: 's-1x' }),
    );
    assert.equal(other.limitResetAt, undefined);
  });

  it('F-272-T13: a weekly limit is the quota, with no guessed reset of five hours', () => {
    const weekly = parseAgentOutput(
      'claude',
      JSON.stringify({ is_error: true, result: 'You have reached your weekly limit.', session_id: 'sess-week1' }),
    );
    assert.equal(weekly.ok, false);
    assert.equal(weekly.limitResetAt, undefined);
    assert.equal(classifyRunFailure('claude', weekly.text).cause, 'quota');
    assert.equal(classifyRunFailure('codex', 'Error: weekly limit reached, try later').cause, 'quota');
    const stuck = classifyRunFailure('claude', 'You have reached your weekly limit.');
    assert.equal(stuck.resetAt, null);
    assert.match(stuck.en.fix, /does not know when it resets/, 'nothing resumes by itself');
    const done = parseAgentOutput(
      'claude',
      JSON.stringify({ is_error: false, result: 'Notes about the weekly limit of the plan.', session_id: 's-2x' }),
    );
    assert.equal(done.ok, true);
    assert.equal(done.limitResetAt, undefined);
  });

  it('F-272-T13: five hours is a guess for a usage or session limit only; a time in the text is taken for each', () => {
    for (const words of [
      "You've reached your Fable limit for this week",
      'You have reached your weekly usage limit.',
      "You've hit your limit",
    ])
      assert.equal(limitResetOf(words), undefined, words);
    assert.ok(limitResetOf("You've hit your session limit")! > Date.now());
    assert.equal(limitResetOf('Claude AI weekly limit reached|1999999999'), 1_999_999_999_000);
  });

  it(
    'F-272-T13: a job that ends at its weekly limit ends failed with the cause quota, and no resume is recorded',
    { skip: process.platform === 'win32' },
    async () => {
      const { root, repo, store } = sample();
      const bin = join(root, '.local', 'bin');
      mkdirSync(bin, { recursive: true });
      const ends: { state: string; cause: string | undefined; resetAt: string | undefined }[] = [];
      const jobs = new CodingJobs({
        db: store.db,
        allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
        runnerFor: (agent) =>
          createAgentRunner(agent as 'claude' | 'codex', {
            timeoutMs: 20_000,
            env: { PATH: '/usr/bin:/bin', HOME: root },
            toolDirs: toolDirs(root).filter((d) => d.startsWith(root)),
          }),
        notify: () => {},
        sessionLimits: store.sessionLimits,
        onJobEnd: (_id, state, _reason, end) => ends.push({ state, cause: end?.cause, resetAt: end?.resetAt }),
      });
      store.codingJobs = jobs;
      const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
      const run = async (agent: 'claude' | 'codex', stdout: string, code: number, stderr = '') => {
        const file = join(bin, agent);
        writeFileSync(file, `#!/bin/sh\ncat <<'X'\n${stdout}\nX\necho "${stderr}" >&2\nexit ${code}\n`);
        chmodSync(file, 0o755);
        const job = jobs.start({ repoId: 'sample', agent, prompt: 'p' }, sortie);
        const result = await jobs.settled(job.jobId);
        return { end: ends.at(-1)!, tokens: result?.spend.tokens };
      };
      const result = (text: string, is_error = true) =>
        JSON.stringify({
          ...{ type: 'result', is_error, result: text, session_id: 'sess-week1', total_cost_usd: 0.1 },
          usage: { input_tokens: 2, output_tokens: 3 },
        });
      const quota = { state: 'failed', cause: 'quota', resetAt: undefined };
      const hit = "You've hit your weekly limit";
      assert.deepEqual(await run('claude', result(hit), 1), { end: quota, tokens: 5 });
      assert.deepEqual(await run('claude', result(hit), 0), { end: quota, tokens: 5 });
      assert.deepEqual((await run('claude', '', 1, 'You have hit your weekly limit')).end, quota);
      assert.deepEqual(
        (await run('codex', JSON.stringify({ type: 'error', message: 'You have hit your weekly limit.' }), 1)).end,
        quota,
      );
      // Killed in the middle of a line: the agent's own text, or a file it was reading, says nothing of the run's limit.
      const half = '{"type":"assistant","message":{"content":[{"type":"text","text":"I now write the weekly limit ca';
      const crashed = { state: 'ended', cause: undefined, resetAt: undefined };
      assert.deepEqual((await run('claude', half, 1)).end, crashed);
      assert.deepEqual((await run('claude', half, 1, 'Killed')).end, crashed);
      assert.deepEqual((await run('claude', half, 1, 'You have hit your weekly limit')).end, quota);
      const about = await run('claude', result('The weekly limit card is done.', false), 0);
      assert.deepEqual(about.end, { state: 'ended', cause: undefined, resetAt: undefined });
      assert.equal(store.sessionLimits.list().length, 0);
    },
  );

  it('a limited Claude job goes to the resume path once; the same session limited again needs attention', async () => {
    const { repo, store } = sample();
    const notes: string[] = [];
    const resetAt = Date.now() + 3_600_000;
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async () => ({
        testPassed: false,
        testSummary: 'usage limit',
        tokens: 5,
        costUsd: 0,
        limit: { sessionId: 'sess-abc123', resetAt },
      }),
      notify: (m) => notes.push(m),
      sessionLimits: store.sessionLimits,
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const first = store.codingJobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
    await store.codingJobs.settled(first.jobId);
    assert.equal(store.sessionLimits.list().length, 1);
    assert.match(notes.at(-1)!, /resumes once after its limit resets/);
    const second = store.codingJobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
    await store.codingJobs.settled(second.jobId);
    assert.equal(store.sessionLimits.list().length, 1, 'never a second resume: no loop');
    assert.match(notes.at(-1)!, new RegExp(`^${NEEDS_ATTENTION}`));
  });

  it('F-221-T01: a job’s end carries its cause: a self-resuming limit, a limit again, a stop, a runner error', async () => {
    const { repo, store } = sample();
    const ends: { reason: string; end: { cause?: string; resetAt?: string } }[] = [];
    const resetAt = Date.now() + 3_600_000;
    let behave: 'limit' | 'stop' | 'missing' | 'crash' = 'limit';
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async (_wt, _prompt, signal) => {
        if (behave === 'missing') throw new Error('setup: claude is not installed or not on PATH (claude)');
        if (behave === 'crash') throw new Error('claude exit 1: invented crash');
        if (behave === 'stop')
          await new Promise((resolve) => signal?.addEventListener('abort', resolve, { once: true }));
        return {
          testPassed: false,
          testSummary: 'tests fail ENOENT fixture',
          tokens: 1,
          costUsd: 0,
          ...(behave === 'limit' ? { limit: { sessionId: 'sess-def456', resetAt } } : {}),
        };
      },
      notify: () => {},
      sessionLimits: store.sessionLimits,
      onJobEnd: (_id, _state, reason, end) => ends.push({ reason, end: end ?? {} }),
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const run = async (b: typeof behave) => {
      behave = b;
      const job = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
      if (b === 'stop') setTimeout(() => store.codingJobs!.stop(job.jobId), 50);
      await store.codingJobs!.settled(job.jobId);
      return ends.at(-1)!.end;
    };
    assert.deepEqual(await run('limit'), { cause: 'session-resume', resetAt: new Date(resetAt).toISOString() });
    assert.deepEqual(await run('limit'), { cause: 'quota', resetAt: new Date(resetAt).toISOString() });
    assert.equal((await run('stop')).cause, 'cancelled');
    assert.equal((await run('missing')).cause, 'runner-missing');
    assert.equal((await run('crash')).cause, 'crash');
  });

  it('a resumed session that hits the limit again is reported as needing attention', () => {
    const intent = {
      id: 'i1',
      targetId: 'sess-abc123',
      status: 'resumed',
      outcome: { output: 'Claude AI usage limit reached|1733212800' },
    };
    assert.match(sessionLimitNotice(intent as never, undefined), new RegExp(`^${NEEDS_ATTENTION}`));
  });
});

describe('F-090-T14 the join: a running coding job lease reaches the brain through the service', () => {
  it('chat on the leased local model is told the model is busy; the lease gone, the call goes to the model', async () => {
    const { ProcessClient } = await import('../src/process-client.ts');
    const { callModelWithUsage } = await import('../src/runtime-tools.ts');
    const { repo, store, root } = sample();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async () => {
        await gate;
        return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
      },
      notify: () => {},
    });
    const home = join(root, 'home');
    execFileSync('mkdir', ['-p', home]);
    // One slot for the local model, and nothing listening at its URL: a call that reaches it fails with a route error.
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'qwen3-coder:30b' }, concurrency: { default: 1 } },
      }),
    );
    const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 8000);
    // The service's side of the join: the nervous process answers from the real store's coding jobs.
    const nervous = {
      call: async (method: string) => {
        if (method === 'usage.begin') return 'u1';
        if (method === 'usage.cloudSpend') return null;
        if (method === 'coding.modelLeases') return store.codingJobs!.modelLeases();
        return null;
      },
    } as unknown as InstanceType<typeof ProcessClient>;
    const ask = () =>
      callModelWithUsage({
        nervous,
        brain,
        method: 'model.complete',
        params: { system: 'x', prompt: 'ciao', privacy: 'local-only' },
        timeoutMs: 8000,
      }).then(
        () => 'answered',
        (e: Error) => e.message,
      );
    try {
      const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
      const job = store.codingJobs.start(
        { repoId: 'sample', agent: 'opencode', model: 'qwen3-coder:30b', prompt: 'p' },
        sortie,
      );
      assert.match(await ask(), /busy with a coding job/);
      release();
      await store.codingJobs.settled(job.jobId);
      assert.doesNotMatch(await ask(), /busy with a coding job/, 'the lease ended with the job');
    } finally {
      await brain.close();
    }
  });
});
