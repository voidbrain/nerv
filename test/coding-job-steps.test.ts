import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { CodingJobSteps, runCodingJobSteps } from '../src/coding-job-steps.ts';
import type { CodingJobAgentRunner } from '../src/coding-job.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args]);

const makeRepo = () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-coding-steps-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'AGENTS.md'), '# Rules\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  return { root, repo, allowlist: [{ id: 'sample', localPath: repo, defaultBranch: 'main' }] };
};

const openStore = (root: string) => {
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  return store;
};

/** A runner that records each session's prompt and answers with a handoff naming the step it saw. */
const recording =
  (prompts: string[]): CodingJobAgentRunner =>
  async (_worktree, prompt) => {
    prompts.push(prompt);
    const step = /Step (\d+):/.exec(prompt.split('\n\n').at(-2) ?? '')?.[1];
    return { testPassed: true, testSummary: `step ${step} wrote notes.md`, tokens: 10, costUsd: 0 };
  };

describe('F-128-T02 coding jobs as steps with a persisted handoff', () => {
  it('runs step 2 in a fresh session whose prompt holds step 1 handoff and the full instruction load', async () => {
    const { root, allowlist } = makeRepo();
    const store = openStore(root);
    const prompts: string[] = [];
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => allowlist,
      runnerFor: () => recording(prompts),
      notify: () => {},
    });
    const sortie = store.ledger.openSortie('owner', 'Two-step job', 'trusted');
    const job = jobs.start(
      { repoId: 'sample', agent: 'claude', prompt: 'Add notes.', steps: ['Write notes.md', 'Review notes.md'] },
      sortie,
    );
    const res = await jobs.settled(job.jobId);
    assert.equal(res?.status, 'completed');
    assert.equal(prompts.length, 2, 'one session per step');
    assert.match(prompts[0]!, /^Add notes\./);
    assert.doesNotMatch(prompts[0]!, /Handoff from step/);
    assert.match(prompts[1]!, /^Add notes\./, 'the whole job prompt again');
    assert.match(prompts[1]!, /AGENTS\.md, CLAUDE\.md, docs\/agents\/session-start\.md/, 'the instruction files');
    assert.match(prompts[1]!, /Handoff from step 1:\nstep 1 wrote notes\.md/);
    assert.match(prompts[1]!, /Step 2: Review notes\.md/);
    assert.deepEqual(
      new CodingJobSteps(store.db).steps(job.jobId).map((s) => s.state),
      ['done', 'done'],
    );
  });

  it('keeps the handoff across a NERV restart between steps, and never runs a step twice', async () => {
    const { root, allowlist } = makeRepo();
    // Before the restart: the plan was made and step 1 ended with its handoff.
    const before = openStore(root);
    const planned = new CodingJobSteps(before.db);
    planned.plan(
      { jobId: 'job-1', repoId: 'sample', agent: 'claude', model: null, stepId: null, prompt: 'Add notes.' },
      ['Write notes.md', 'Review notes.md'],
    );
    assert.equal(planned.claim('job-1', 0), true);
    planned.end('job-1', 0, 'done', 'step 1 wrote notes.md');
    before.close();
    stores.splice(stores.indexOf(before), 1);

    const after = openStore(root);
    const prompts: string[] = [];
    const jobs = new CodingJobs({
      db: after.db,
      allowlist: () => allowlist,
      runnerFor: () => recording(prompts),
      notify: () => {},
    });
    const sortie = after.ledger.openSortie('owner', 'Resume', 'trusted');
    const resumed = jobs.resume('job-1', sortie);
    assert.equal((await jobs.settled(resumed.runId))?.status, 'completed');
    assert.equal(prompts.length, 1, 'step 1 does not run again');
    assert.match(prompts[0]!, /Handoff from step 1:\nstep 1 wrote notes\.md/);
    assert.match(prompts[0]!, /Step 2: Review notes\.md/);
    assert.throws(() => jobs.resume('job-1', sortie), /no step left/);
  });

  it('marks a step still running at restart interrupted, without running it again', async () => {
    const { root, allowlist } = makeRepo();
    const store = openStore(root);
    const steps = new CodingJobSteps(store.db);
    steps.plan({ jobId: 'job-2', repoId: 'sample', agent: 'claude', model: null, stepId: null, prompt: 'p' }, [
      'one',
      'two',
    ]);
    steps.claim('job-2', 0);
    const prompts: string[] = [];
    await assert.rejects(runCodingJobSteps(steps, 'job-2', allowlist, recording(prompts)), /not run again/);
    assert.deepEqual(prompts, []);
    assert.deepEqual(
      steps.steps('job-2').map((s) => s.state),
      ['interrupted', 'pending'],
    );
    await assert.rejects(runCodingJobSteps(steps, 'job-2', allowlist, recording(prompts)), /interrupted/);
    assert.deepEqual(prompts, []);
  });

  it('admits each step with its own prompt: a handoff that outgrows the route stops the job before step 2', async () => {
    const { root, allowlist } = makeRepo();
    const store = openStore(root);
    const steps = new CodingJobSteps(store.db);
    steps.plan({ jobId: 'job-3', repoId: 'sample', agent: 'claude', model: null, stepId: null, prompt: 'p' }, [
      'one',
      'two',
    ]);
    const prompts: string[] = [];
    const big: CodingJobAgentRunner = async (_w, prompt) => {
      prompts.push(prompt);
      return { testPassed: true, testSummary: 'x'.repeat(4_000), tokens: 1, costUsd: 0 };
    };
    // Four tokens per character: step 1 fits a 33,000-token window; step 2 with a 4,000-character handoff does not.
    const route = { contextTokens: 33_000, countTokens: (t: string) => t.length * 4 };
    await assert.rejects(runCodingJobSteps(steps, 'job-3', allowlist, big, { route }), /Coding route refused/);
    assert.equal(prompts.length, 1);
    assert.deepEqual(
      steps.steps('job-3').map((s) => s.state),
      ['done', 'failed'],
    );
  });

  it('coding.start_job takes steps as a list of strings only', async () => {
    const { root, allowlist } = makeRepo();
    const store = openStore(root);
    const prompts: string[] = [];
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => allowlist,
      runnerFor: () => recording(prompts),
      notify: () => {},
    });
    const card = (steps: unknown) =>
      store.runAction(store.ledger.openSortie('owner', 'Start', 'trusted'), {
        tool: 'coding.start_job',
        stage: 'production',
        args: { repoId: 'sample', agent: 'claude', prompt: 'p', steps },
      });
    for (const bad of ['one', [1]]) {
      assert.match(String(store.decide(card(bad).approvalId!, 'approve', 'owner').error), /steps must be a list/);
    }
    const decided = store.decide(card(['one', 'two']).approvalId!, 'approve', 'owner');
    const job = decided.result as { jobId: string };
    await store.codingJobs.settled(job.jobId);
    assert.equal(prompts.length, 2);
  });

  it('refuses a plan with an empty or over-long step list', () => {
    const { root, allowlist } = makeRepo();
    const store = openStore(root);
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => allowlist,
      runnerFor: () => recording([]),
      notify: () => {},
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    assert.throws(() => jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p', steps: [] }, sortie), /steps/);
    assert.throws(() => jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p', steps: [' '] }, sortie), /steps/);
    assert.throws(
      () => jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p', steps: Array(21).fill('s') }, sortie),
      /steps/,
    );
  });
});
