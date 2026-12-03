import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { parseAgentOutput } from '../src/coding-agents.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { ModelBudget, ModelBusyError } from '../src/model-budget.ts';
import { NEEDS_ATTENTION, sessionLimitNotice } from '../src/session-limit-resume.ts';
import { Store } from '../src/store.ts';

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
    await assert.rejects(budget.acquire('qwen3-coder:30b', undefined, 1).then(() => 'free'), (e) => {
      assert.fail(`unexpected ${String(e)}`);
    }).catch(() => {});
    one.release();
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
    const job = store.codingJobs.start({ repoId: 'sample', agent: 'opencode', model: 'qwen3-coder:30b', prompt: 'p' }, sortie);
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
    const other = parseAgentOutput('claude', JSON.stringify({ is_error: true, result: 'tool failed', session_id: 's-1x' }));
    assert.equal(other.limitResetAt, undefined);
  });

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
      sessionLimits: store.sessionLimitResumes(),
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const first = store.codingJobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
    await store.codingJobs.settled(first.jobId);
    assert.equal(store.sessionLimitResumes().list().length, 1);
    assert.match(notes.at(-1)!, /resumes once after its limit resets/);
    const second = store.codingJobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
    await store.codingJobs.settled(second.jobId);
    assert.equal(store.sessionLimitResumes().list().length, 1, 'never a second resume: no loop');
    assert.match(notes.at(-1)!, new RegExp(`^${NEEDS_ATTENTION}`));
  });

  it('a resumed session that hits the limit again is reported as needing attention', () => {
    const intent = { id: 'i1', targetId: 'sess-abc123', status: 'resumed', outcome: { output: 'Claude AI usage limit reached|1733212800' } };
    assert.match(sessionLimitNotice(intent as never, undefined), new RegExp(`^${NEEDS_ATTENTION}`));
  });
});
