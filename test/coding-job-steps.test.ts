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

// B-598-T03: invented values; in parts, so that no scanner takes one for a real token.
const TOKEN = 'ghp_' + 'inventedINVENTED0123456789ABCD';
const BARE = 'gufo 5521 nido';

/** The tables that hold the token or the bare secret, whole or in part. */
const holding = (store: Store): string[] =>
  (store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
    .map((t) => t.name)
    .filter((name) => /ghp_inv|gufo 5521/.test(JSON.stringify(store.db.prepare(`SELECT * FROM "${name}"`).all())));

const jobsOn = (
  store: Store,
  allowlist: ReturnType<typeof makeRepo>['allowlist'],
  runner: CodingJobAgentRunner,
  told: unknown[] = [],
) =>
  new CodingJobs({
    db: store.db,
    allowlist: () => allowlist,
    runnerFor: () => runner,
    notify: (...said) => void told.push(said),
    onJobEnd: (...said) => void told.push(said),
    onEnded: (said) => void told.push(said),
    hider: (sortieId) => store.ledger.hider(sortieId),
  });

describe('B-598-T03 a plan with a secret', () => {
  const task = { repoId: 'sample', agent: 'claude' as const, prompt: `Read the list with ${TOKEN}.` };

  it('is in no table while the job runs or after its end, and each step gets the real text', async () => {
    const { root, allowlist } = makeRepo();
    const store = openStore(root);
    const prompts: string[] = [];
    const held: string[][] = [];
    const jobs = jobsOn(store, allowlist, async (_worktree, prompt) => {
      prompts.push(prompt);
      held.push(holding(store));
      // What is kept of a handoff is cut at 8000 characters, which here is within the token.
      return { testPassed: true, testSummary: `${'x'.repeat(7_990)} ${TOKEN}`, tokens: 1, costUsd: 0 };
    });
    // The owner gave the bare one in answer to a question of this request.
    const sortie = store.ledger.openSortie('misato', 'Read the list', 'trusted');
    store.ledger.note(sortie, 'misato.request', { text: 'Read the list', conversation: 'cli' });
    store.ledger.ask(sortie, 'Which password?', 'cli');
    store.ledger.answer('cli', store.ledger.question('cli')!.sequence, BARE);
    const job = jobs.start({ ...task, steps: [`Open it with ${BARE}`, 'Sort it'] }, sortie);
    store.ledger.close(sortie, 'done');
    assert.equal((await jobs.settled(job.jobId))?.status, 'completed');
    assert.equal(prompts.length, 2);
    for (const prompt of prompts) assert.ok(prompt.startsWith(task.prompt) && !prompt.includes('[redacted]'), prompt);
    assert.match(prompts[0]!, new RegExp(`Step 1: Open it with ${BARE}`));
    assert.match(prompts[1]!, /Handoff from step 1:\nx+ ghp_/);
    assert.deepEqual([...held, holding(store)], [[], [], []]);
  });

  it('does not go on after a restart, and says which step is next', async () => {
    const { root, allowlist } = makeRepo();
    const before = openStore(root);
    const planned = new CodingJobSteps(before.db);
    const plan = { jobId: 'job-1', repoId: 'sample', agent: 'claude', model: null, stepId: null, prompt: 'Add notes.' };
    planned.plan({ ...plan, prompt: task.prompt }, ['one', 'two']);
    planned.claim('job-1', 0);
    planned.end('job-1', 0, 'done', 'step 1 is done');
    // Here only what the first step left holds one.
    planned.plan({ ...plan, jobId: 'job-2' }, ['one', 'two']);
    planned.claim('job-2', 0);
    planned.end('job-2', 0, 'done', `the list opens with ${TOKEN}`);
    // A task that only names the mark is a task like any other.
    planned.plan({ ...plan, jobId: 'job-3', prompt: 'Write [redacted] in notes.md.' }, ['one']);
    before.close();
    stores.splice(stores.indexOf(before), 1);

    const after = openStore(root);
    const prompts: string[] = [];
    const jobs = jobsOn(after, allowlist, recording(prompts));
    const sortie = after.ledger.openSortie('owner', 'Resume', 'trusted');
    for (const id of ['job-1', 'job-2'])
      assert.throws(() => jobs.resume(id, sortie), /Step 2 of coding job job-\d is next.*secret.*start.*again/s);
    await assert.rejects(
      runCodingJobSteps(new CodingJobSteps(after.db), 'job-1', allowlist, recording(prompts)),
      /secret/,
    );
    assert.deepEqual(prompts, []);
    assert.deepEqual(holding(after), []);
    assert.equal((await jobs.settled(jobs.resume('job-3', sortie).runId))?.status, 'completed');
    assert.match(prompts[0]!, /^Write \[redacted\] in notes\.md/);
  });

  it('is let go of when the job ends, also one that did not start, and Try again does not offer the mark', async () => {
    const { root, allowlist } = makeRepo();
    const store = openStore(root);
    const failing: CodingJobAgentRunner = async () => {
      throw new Error('No.');
    };
    const jobs = jobsOn(store, allowlist, failing);
    const sortie = store.ledger.openSortie('owner', 'Read the list', 'trusted');
    const steps = [`Open it with ${TOKEN}`, 'Sort it'];
    const job = jobs.start({ ...task, prompt: 'Read the list.', steps }, sortie);
    await jobs.settled(job.jobId);
    assert.equal(jobs.startedWith(job.jobId), undefined);
    assert.throws(() => jobs.resume(job.jobId, sortie), /secret/);
    assert.deepEqual(holding(store), []);
  });

  // The agent says both again: as it works, in its last words, in an error of its own and in one of its command line.
  const SAID = `it opens with ${BARE} and ${TOKEN}`;
  const works = `Reading: ${SAID}\n`;
  const ends: Record<string, CodingJobAgentRunner> = {
    'its last words': async (_worktree, _prompt, _signal, onOutput) => {
      onOutput?.(works);
      return { testPassed: true, testSummary: SAID, tokens: 1, costUsd: 0 };
    },
    'a failure': async (_worktree, _prompt, _signal, onOutput) => {
      onOutput?.(works);
      return { testPassed: false, testSummary: SAID, tokens: 1, costUsd: 0 };
    },
    'an error with its prompt': async (_worktree, prompt, _signal, onOutput) => {
      onOutput?.(works);
      throw new Error(`Command failed: agent -p ${prompt}`);
    },
  };
  for (const [how, runner] of Object.entries(ends))
    for (const steps of [undefined, [`Open it with ${BARE}`]])
      it(`what a job of ${steps ? 'several steps' : 'one step'} says at its end is told and kept hidden: ${how}`, async () => {
        const { root, allowlist } = makeRepo();
        const store = openStore(root);
        const told: unknown[] = [];
        const jobs = jobsOn(store, allowlist, runner, told);
        const sortie = store.ledger.openSortie('misato', 'Read the list', 'trusted');
        store.ledger.note(sortie, 'misato.request', { text: 'Read the list', conversation: 'cli' });
        store.ledger.ask(sortie, 'Which password?', 'cli');
        store.ledger.answer('cli', store.ledger.question('cli')!.sequence, BARE);
        const job = jobs.start(
          { ...task, prompt: `Open the list with ${BARE} or ${TOKEN}.`, ...(steps ? { steps } : {}) },
          sortie,
        );
        store.ledger.close(sortie, 'done');
        await jobs.settled(job.jobId);
        // A change asked for later, in another request, still knows what the first one was given.
        const later = store.ledger.openSortie('owner', 'Once more', 'trusted');
        await jobs.settled(jobs.followUp({ jobId: job.jobId, prompt: 'Once more.' }, later).runId);
        assert.deepEqual(holding(store), []);
        assert.ok(told.length >= 6, 'each run tells the inbox, the queue and the lane');
        assert.doesNotMatch(JSON.stringify(told), /ghp_inv|gufo 5521/);
        const shown = jobs.output(job.jobId, 0)!.text;
        assert.match(shown, /Reading: it opens with \[redacted\]/);
        assert.doesNotMatch(shown, /ghp_inv|gufo 5521/);
      });

  it('the report that its PR gets is hidden too', async () => {
    const { root, allowlist } = makeRepo();
    const store = openStore(root);
    const told: unknown[] = [];
    const proposed: { args: { body?: string } }[] = [];
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => allowlist,
      runnerFor: () => async (worktree) => {
        writeFileSync(join(worktree, 'list.md'), 'Neutral.\n');
        git(worktree, 'add', 'list.md');
        git(worktree, 'commit', '-qm', 'Add the list');
        return { testPassed: true, testSummary: 'Done.', report: `Done: ${SAID}.`, tokens: 1, costUsd: 0 };
      },
      notify: (...said) => void told.push(said),
      onEnded: (said) => void told.push(said),
      proposePr: (proposal) => void proposed.push(proposal),
      hider: (sortieId) => store.ledger.hider(sortieId),
    });
    const sortie = store.ledger.openSortie('misato', 'Read the list', 'trusted');
    store.ledger.note(sortie, 'misato.request', { text: 'Read the list', conversation: 'cli' });
    store.ledger.ask(sortie, 'Which password?', 'cli');
    store.ledger.answer('cli', store.ledger.question('cli')!.sequence, BARE);
    await jobs.settled(jobs.start({ ...task, prompt: `Open the list with ${BARE}.` }, sortie).jobId);
    assert.equal(proposed.length, 1, JSON.stringify(told));
    assert.match(proposed[0]!.args.body!, /Done: it opens with \[redacted\]/);
    assert.doesNotMatch(JSON.stringify([proposed, told]), /ghp_inv|gufo 5521/);
  });

  it('a job that was in a step when NERV stopped says so, and is told once at the start', async () => {
    const { root, allowlist } = makeRepo();
    const before = openStore(root);
    const planned = new CodingJobSteps(before.db);
    const plan = { repoId: 'sample', agent: 'claude', model: null, stepId: null, prompt: 'Add notes.' };
    // In its first step; in its second, with a secret; between two, with a secret; between two, without; done; never begun
    // (a job that was refused, which said so then).
    for (const [jobId, prompt] of [
      ['job-1', plan.prompt],
      ['job-2', task.prompt],
      ['job-3', task.prompt],
      ['job-4', plan.prompt],
      ['job-5', task.prompt],
      ['job-6', task.prompt],
    ] as const)
      planned.plan({ ...plan, jobId, prompt }, jobId === 'job-5' ? ['one'] : ['one', 'two']);
    planned.claim('job-1', 0);
    for (const jobId of ['job-2', 'job-3', 'job-4', 'job-5']) {
      planned.claim(jobId, 0);
      planned.end(jobId, 0, 'done', 'step 1 is done');
    }
    planned.claim('job-2', 1);
    before.close();
    stores.splice(stores.indexOf(before), 1);

    const after = openStore(root);
    const told: unknown[] = [];
    const jobs = jobsOn(after, allowlist, recording([]), told);
    const sortie = after.ledger.openSortie('owner', 'Resume', 'trusted');
    assert.throws(() => jobs.resume('job-2', sortie), /Step 2 of coding job job-2 was running when NERV stopped/);
    assert.deepEqual(
      new CodingJobSteps(after.db).steps('job-2').map((s) => s.state),
      ['done', 'interrupted'],
      'it does not stay running',
    );
    after.db.exec("UPDATE coding_job_steps SET state = 'running' WHERE job_id = 'job-2' AND idx = 1");
    jobs.tellCutOff();
    const lines = told.map((said) => (said as string[])[0]!);
    assert.equal(lines.length, 3, JSON.stringify(told));
    assert.match(lines[0]!, /job-1 .*step 1 of 2.*start the job again/is);
    assert.doesNotMatch(lines[0]!, /secret/);
    assert.match(lines[1]!, /job-2 .*step 2 of 2.*start the job again with the secret/is);
    assert.match(lines[2]!, /job-3 .*step 2 of 2.*start the job again with the secret/is);
    jobs.tellCutOff();
    assert.equal(told.length, 3, 'once');
    assert.equal((await jobs.settled(jobs.resume('job-4', sortie).runId))?.status, 'completed');
  });

  it('the service tells it in the inbox as it starts, once', () => {
    const { root } = makeRepo();
    const store = new Store(join(root, 'nerv.db'), undefined, { home: root });
    stores.push(store);
    const planned = new CodingJobSteps(store.db);
    planned.plan(
      { jobId: 'job-1', repoId: 'sample', agent: 'claude', model: null, stepId: null, prompt: task.prompt },
      ['one'],
    );
    planned.claim('job-1', 0);
    store.recoverQueues();
    store.recoverQueues();
    const lines = store.db.prepare("SELECT message FROM deliveries WHERE kind = 'coding_job'").all();
    assert.equal(lines.length, 1);
    assert.match(JSON.stringify(lines), /job-1 stopped with NERV at step 1 of 1/);
  });

  it('a plan that could not be kept leaves nothing in memory', () => {
    const { root } = makeRepo();
    const planned = new CodingJobSteps(openStore(root).db);
    const plan = { jobId: 'job-1', repoId: 'sample', agent: 'claude', model: null, stepId: null, prompt: 'Add notes.' };
    planned.plan(plan, ['one']);
    assert.throws(() => planned.plan({ ...plan, prompt: 'Another.' }, ['one']), /UNIQUE/);
    assert.equal(planned.toRun('job-1')?.plan.prompt, 'Add notes.');
  });

  it('a database from before keeps its plans', () => {
    const { root } = makeRepo();
    const store = openStore(root);
    store.db.exec('DROP TABLE coding_job_steps; DROP TABLE coding_job_plans');
    store.db.exec(`CREATE TABLE coding_job_plans(job_id TEXT PRIMARY KEY, repo_id TEXT NOT NULL, agent TEXT NOT NULL,
      model TEXT, step_id TEXT, prompt TEXT NOT NULL, created TEXT NOT NULL);
      INSERT INTO coding_job_plans VALUES('job-1', 'sample', 'claude', NULL, NULL, 'Add notes.', '2026-12-01')`);
    assert.equal(new CodingJobSteps(store.db).find('job-1')?.prompt, 'Add notes.');
    assert.equal(
      new CodingJobSteps(store.db).find('job-1')?.prompt,
      'Add notes.',
      'and a second start changes nothing',
    );
  });
});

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
