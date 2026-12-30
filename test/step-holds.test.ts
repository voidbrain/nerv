// B-516-T08: a finished job's step is held from the end of its job until its card, its branch or the owner ends the
// hold (docs/design/B-516-T08.md). The real store, coding jobs, repository and queue supervisor over one database; only
// the agent and the PR opener are fakes. Invented data.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { CodingJobAgentOutput } from '../src/coding-job.ts';
import { databasePath, readConfig } from '../src/config.ts';
import { EvaJobs } from '../src/eva-jobs.ts';
import { PR_WORKER_MS } from '../src/executors.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { queueTerms } from '../src/queue-setting.ts';
import type { StartStepReply } from '../src/queue-start.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { heldSteps, holdStep } from '../src/step-holds.ts';
import { readBranchPr, TakenUnread, type BranchPr } from '../src/step-taken.ts';
import { Store } from '../src/store.ts';

const STEP = 'alpha:F-001-T01';
const NEXT = 'alpha:F-001-T02';
const node = (id: string) =>
  ({
    id,
    repo: 'alpha',
    stepId: id.slice('alpha:'.length),
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'ready',
    agentReady: true,
    dependsOn: [],
    prs: [],
    claim: null,
  }) as unknown as WorkGraphNode;

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
});

const MINUTE = 60_000;
const passed: CodingJobAgentOutput = { testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0 };
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });
const commit = (worktree: string, message = 'invented work') => {
  writeFileSync(join(worktree, 'b.txt'), '2\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-qm', message);
};

/** One repository, alpha, and a queue whose batch is `steps`; the owner's own job may have done one of them before. */
type WorldOptions = { steps?: string[]; language?: 'en' | 'it' } & Pick<QueueSupervisorDeps, 'branchPr' | 'taken'>;
async function world({ steps = [STEP], language = 'en', branchPr, taken }: WorldOptions = {}) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-step-holds-'));
  const repo = join(home, 'repos', 'alpha');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const origin = join(home, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port: 4317,
      language,
      timeZone: 'Europe/Rome',
      codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
    }),
  );
  const store = new Store(join(home, 'nerv.db'), undefined, { home });
  ends.push(() => {
    store.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  let work: (worktree: string) => CodingJobAgentOutput | Promise<CodingJobAgentOutput> = (w) => (commit(w), passed);
  store.codingAgentRunner = () => async (worktree) => work(worktree);
  const ownerSortie = store.ledger.openSortie('owner', 'An invented job', 'trusted');
  /** The owner's own job on F-001-T01, up to its end. */
  const job = async (does?: typeof work) => {
    if (does) work = does;
    const { jobId } = store.codingJobs!.start(
      { repoId: 'alpha', agent: 'claude', prompt: 'Invented.', stepId: 'F-001-T01' },
      ownerSortie,
    );
    await store.codingJobs!.settled(jobId);
    return jobId;
  };
  let clock = 0;
  const now = () => new Date(Date.now() + clock);
  store.forecastSettings().save({ queues: 1 });
  store.queueNow = now;
  const queues = store.queues();
  const started: string[] = [];
  const queueSortie = store.ledger.openSortie('owner', 'Queues', 'trusted');
  let last: Parameters<Store['queueStartStep']>[0] | undefined;
  const supervisor = new QueueSupervisor({
    db: store.db,
    base: readConfig(home).base.id,
    now,
    settings: () => store.forecastSettings().get(),
    nodes: async () => steps.map(node),
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => language,
    note: () => undefined,
    approval: (id) =>
      (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(id) as
        { decision: string | null; expires: string } | undefined) ?? null,
    act: async (action) => {
      const res = store.runAction(queueSortie, { tool: action.tool, args: action.args, stage: 'production' });
      return { outcome: 'approval', reason: '', ...(res.approvalId ? { approvalId: res.approvalId } : {}) };
    },
    coverBatch: async (params) => store.queueCoverBatch(params),
    checkHolds: async () => store.checkStepHolds(now()),
    ...(branchPr ? { branchPr } : {}),
    ...(taken ? { taken } : {}),
    startStep: async (params) => {
      last = params;
      const reply = store.queueStartStep(params);
      if (reply.state === 'running') started.push(params.step);
      return reply;
    },
  });
  /** The owner saves the queue; from here each pass may start a step. */
  const open = async () => {
    queues.freeze(1, steps);
    const seen = store.forecastSettings().get();
    const { runner: agent } = queueTerms(seen, 1, now(), DEFAULT_QUEUE_RUNNER, undefined);
    const save = [{ queue: 1, grant: queues.grants.standing(1)?.id ?? null, agent }];
    const { approved } = store.saveQueueSetting({ queues: 1, runs: seen.runs ?? [], seen, save }, 'page');
    assert.ok(approved.length, 'the Save approves the queue');
  };
  /** One pass, `later` ms after the last one; the steps started since the queue opened, and what the River says. */
  const pass = async (later = 0) => {
    clock += later;
    await supervisor.tick();
    const { wait, causes } = supervisor.status()[0]!;
    return { started: [...started], wait: wait ?? '', causes };
  };
  const cards = () =>
    store.db
      .prepare(
        "SELECT a.id AS id, a.decision AS decision, x.args AS args FROM approvals a JOIN actions x ON x.id = a.action_id WHERE x.tool = 'coding.push_pr' ORDER BY a.rowid",
      )
      .all() as { id: string; decision: string | null; args: string }[];
  /** Open PR in the job view: a new card for the job's branch. */
  const openPrAgain = () => {
    const { body: _body, ...args } = JSON.parse(cards().at(-1)!.args) as Record<string, unknown>;
    return store.runAction(ownerSortie, { tool: 'coding.push_pr', args, stage: 'production' }).approvalId!;
  };
  /** What a start of F-001-T01 answers now, asked as the supervisor asks. */
  const start = (): StartStepReply =>
    store.queueStartStep(last ?? { queue: 1, batch: 1, step: STEP, approval: queues.grants.get(1, 1)!.approval! });
  /** The job's end, but nothing after it: as if NERV had died, or an error had come, before the card. */
  const noCard = () => {
    const propose = store.proposeCodingPr.bind(store);
    store.proposeCodingPr = () => {
      throw new Error('invented: no card');
    };
    return () => (store.proposeCodingPr = propose);
  };
  return { home, repo, store, job, open, pass, cards, openPrAgain, start, noCard, ownerSortie };
}

describe('B-516-T08 what holds a finished step', () => {
  it('an approved card whose push still runs', async () => {
    const w = await world();
    await w.job();
    await w.open();
    await w.pass();
    let during: StartStepReply | undefined;
    w.store.codingPrOpener = () => {
      during = w.start();
      return 'https://github.com/invented/alpha/pull/7';
    };
    assert.equal(w.store.decide(w.cards()[0]!.id, 'approve', 'owner').error, undefined);
    assert.deepEqual(during, { state: 'held' });
    const after = await w.pass();
    assert.deepEqual(after.started, []);
    assert.match(after.wait, /F-001-T01.*PR #7/);
    assert.deepEqual(after.causes, ['in-pr']);
  });

  it('a push that failed, and the River says so (en, it); the queue goes on with its next step', async () => {
    const refuse = () => {
      throw new Error('invented: /private/place does not answer');
    };
    for (const [language, words] of [
      ['en', /F-001-T01 is done.*its PR did not open/],
      ['it', /F-001-T01 è fatto.*la sua PR non si è aperta/],
    ] as const) {
      const w = await world({ language });
      await w.job();
      await w.open();
      w.store.codingPrOpener = refuse;
      w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
      const after = await w.pass();
      assert.deepEqual(after.started, []);
      assert.match(after.wait, words);
      assert.doesNotMatch(after.wait, /private/);
      assert.deepEqual(after.causes, ['pr-failed']);
    }
    const two = await world({ steps: [STEP, NEXT] });
    await two.job();
    await two.open();
    two.store.codingPrOpener = refuse;
    two.store.decide(two.cards()[0]!.id, 'approve', 'owner');
    assert.deepEqual((await two.pass()).started, [NEXT]);
  });

  it('without the new button: Open PR again makes a card, and rejecting it lets the step go', async () => {
    const w = await world();
    await w.job();
    await w.open();
    w.store.codingPrOpener = () => {
      throw new Error('invented');
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    const again = w.openPrAgain();
    const waits = await w.pass();
    assert.deepEqual([waits.started, waits.causes], [[], ['card']]);
    w.store.decide(again, 'reject', 'owner');
    assert.deepEqual((await w.pass()).started, [STEP]);
  });

  it('a push NERV stopped in the middle counts as failed after a while, never as running for ever', async () => {
    const w = await world();
    await w.job();
    await w.open();
    // The card is approved and its single use spent, and no result was ever written.
    const { id } = w.cards()[0]!;
    const { grantId } = w.store.ledger.decide(id, 'approve', 'owner');
    w.store.db.prepare('UPDATE grants SET used = ? WHERE id = ?').run(new Date().toISOString(), grantId!);
    const early = await w.pass();
    assert.deepEqual([early.started, early.causes], [[], ['in-pr']]);
    assert.deepEqual((await w.pass(PR_WORKER_MS + MINUTE)).causes, ['pr-failed']);
  });
});

describe('B-516-T08 how a hold ends', () => {
  it('a rejected card, and a card that expires', async () => {
    const rejected = await world();
    await rejected.job();
    await rejected.open();
    assert.deepEqual((await rejected.pass()).causes, ['card']);
    rejected.store.decide(rejected.cards()[0]!.id, 'reject', 'owner');
    assert.deepEqual((await rejected.pass()).started, [STEP]);

    const expired = await world();
    await expired.job();
    await expired.open();
    expired.store.db
      .prepare('UPDATE approvals SET expires = ? WHERE id = ?')
      .run(new Date(Date.now() - 1000).toISOString(), expired.cards()[0]!.id);
    assert.deepEqual((await expired.pass()).started, [STEP]);
  });

  it('a job with no commit to open, and one whose newest commit is only its unfinished work', async () => {
    for (const does of [() => passed, (w: string) => (commit(w, 'WIP: invented'), passed)]) {
      const w = await world();
      await w.job(does);
      await w.open();
      assert.equal(w.cards().length, 0);
      assert.deepEqual((await w.pass()).started, [STEP]);
    }
  });

  it('the branch of a job whose push failed is gone: the hold ends, and the owner is told once', async () => {
    const w = await world();
    const jobId = await w.job();
    await w.open();
    w.store.codingPrOpener = () => {
      throw new Error('invented');
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    git(w.repo, 'worktree', 'remove', '--force', join(w.home, 'repos', 'alpha.worktrees', `job-${jobId}`));
    git(w.repo, 'branch', '-qD', `coding/${jobId}`);
    await w.pass(11 * MINUTE);
    assert.deepEqual((await w.pass(11 * MINUTE)).started, [STEP]);
    const lines = w.store.inboxPage(0, 20).items.filter((i) => /branch .*is gone/.test(i.message));
    assert.equal(lines.length, 1);
  });

  it('a Git that does not answer ends nothing', { skip: process.platform === 'win32' }, async () => {
    const w = await world();
    const restore = w.noCard();
    await w.job();
    restore();
    await w.open();
    const bin = join(w.home, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 128\n');
    chmodSync(join(bin, 'git'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = bin + delimiter + path;
    try {
      const blind = await w.pass(2 * MINUTE);
      assert.deepEqual([blind.started, blind.causes], [[], ['job-ending']]);
    } finally {
      process.env.PATH = path;
    }
    await w.pass(2 * MINUTE);
    assert.equal(w.cards().length, 1, 'once Git answers, the card is made');
  });
});

describe('B-516-T08 a job that ended without its card', () => {
  it('gets it from the next pass: the step does not start, and the work is not lost', async () => {
    const w = await world();
    const restore = w.noCard();
    const jobId = await w.job();
    restore();
    await w.open();
    const early = await w.pass();
    assert.deepEqual(early.started, []);
    const repaired = await w.pass(2 * MINUTE);
    assert.deepEqual([repaired.started, repaired.causes], [[], ['card']]);
    assert.equal(w.cards().length, 1);
    assert.equal((JSON.parse(w.cards()[0]!.args) as { branch: string }).branch, `coding/${jobId}`);
  });

  it('is found also when no queue has the step', async () => {
    const w = await world({ steps: [NEXT] });
    const restore = w.noCard();
    await w.job();
    restore();
    await w.pass(2 * MINUTE);
    assert.equal(w.cards().length, 1);
  });
});

describe('B-516-T08 an uncertain job the owner reconciled', () => {
  /** A job on F-001-T01 whose NERV stopped, with `does` done in its worktree; the owner then confirms it. */
  const interrupted = async (does: (worktree: string) => void) => {
    const w = await world();
    const jobId = 'f-001-t01-742ada24';
    const worktree = join(w.home, 'repos', 'alpha.worktrees', `job-${jobId}`);
    git(w.repo, 'worktree', 'add', '-q', '-b', `coding/${jobId}`, worktree, 'main');
    does(worktree);
    const jobs = new EvaJobs(w.store.db);
    jobs.begin({ id: `coding-${jobId}`, sortieId: w.ownerSortie, key: 'coding:alpha', hash: 'h' });
    jobs.recover(w.store.ledger, new Date(), () => false);
    await w.open();
    assert.deepEqual((await w.pass()).causes, ['repo-held']);
    jobs.reconcile(w.store.ledger, `coding-${jobId}`, 'the work is committed on its branch');
    return w;
  };

  it('with a commit on its branch: the owner is asked, and the step does not start again', async () => {
    const w = await interrupted((worktree) => commit(worktree));
    assert.deepEqual((await w.pass()).started, []);
    const asked = await w.pass(2 * MINUTE);
    assert.deepEqual([asked.started, asked.causes], [[], ['card']]);
    assert.match(w.cards()[0]!.args, /interrupted/, 'the card says that the job did not end by itself');
  });

  it('with no commit: the step is free again', async () => {
    const w = await interrupted(() => {});
    await w.pass();
    assert.deepEqual((await w.pass(2 * MINUTE)).started, [STEP]);
  });
});

describe('B-516-T08 what holds nothing', () => {
  it('a job that failed, one whose agent reports a problem, and one that asked for a package', async () => {
    const request = 'NERV-PACKAGE-REQUEST {"name":"invented-package","version":"1.0.0","why":"invented"}';
    for (const does of [
      () => {
        throw new Error('invented failure');
      },
      (w: string) => (commit(w), { ...passed, testPassed: false }),
      (w: string) => (commit(w), { ...passed, testSummary: request }),
    ]) {
      const w = await world();
      await w.job(does);
      await w.open();
      assert.deepEqual((await w.pass()).started, [STEP]);
    }
  });

  it('a job whose receipt recovery had settled before its end', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-step-holds-'));
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    ends.push(() => {
      store.close();
      rmSync(home, { recursive: true, force: true });
    });
    const jobs = new EvaJobs(store.db);
    const sortieId = store.ledger.openSortie('owner', 'Invented', 'trusted');
    const hold = { jobId: 'f-001-t01-742ada24', step: STEP };
    jobs.begin({ id: 'coding-1', sortieId, key: 'coding:alpha', hash: 'h' });
    jobs.recover(store.ledger, new Date(), () => false);
    const rows = () => store.db.prepare('SELECT count(*) AS n FROM step_holds').get() as { n: number };
    assert.equal(jobs.finish('coding-1', 'completed', 'invented', new Date(), hold), false);
    assert.equal(rows().n, 0);
    jobs.begin({ id: 'coding-2', sortieId, key: 'coding:beta', hash: 'h' });
    assert.equal(jobs.finish('coding-2', 'completed', 'invented', new Date(), hold), true);
    assert.equal(rows().n, 1);
  });
});

describe('B-516-T08 GitHub ends a hold', () => {
  /** F-001-T01 done by a job whose push opened PR 7, or failed. */
  const pushed = async (deps: WorldOptions, opens = true) => {
    const w = await world(deps);
    await w.job();
    await w.open();
    w.store.codingPrOpener = () => {
      if (!opens) throw new Error('invented');
      return 'https://github.com/invented/alpha/pull/7';
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    return w;
  };
  const why = (w: { store: Store }) =>
    (w.store.db.prepare('SELECT why FROM step_holds').get() as { why: string | null }).why;
  const listed = (ref: string) => async () => ({
    prs: [{ repo: 'alpha', ref, text: 'F-001-T01: invented' }],
    claims: new Map(),
  });

  it('its PR is seen, open or merged: from then on GitHub holds the step', async () => {
    for (const state of ['open', 'merged'] as const) {
      const asked: string[] = [];
      const w = await pushed({
        branchPr: async (repo, branch) => (asked.push(`${repo} ${branch}`), { number: 7, state }),
        taken: listed('PR #7'),
      });
      const after = await w.pass();
      assert.equal(why(w), 'pr');
      assert.deepEqual([after.started, after.causes], [[], ['in-pr']], 'the PR itself holds the step now');
      assert.match(asked[0]!, /^alpha coding\/f-001-t01-[0-9a-f]{8}$/);
    }
  });

  it('its PR was closed without merge: the step can start again', async () => {
    const w = await pushed({ branchPr: async () => ({ number: 7, state: 'closed' }) });
    assert.deepEqual((await w.pass()).started, [STEP]);
    assert.equal(why(w), 'pr-closed');
  });

  it('no PR is listed yet, or the read fails: it ends nothing', async () => {
    for (const branchPr of [
      async () => null,
      async () => {
        throw new Error('invented: GitHub does not answer');
      },
    ]) {
      const w = await pushed({ branchPr });
      const after = await w.pass();
      assert.deepEqual([after.started, after.causes], [[], ['in-pr']]);
      assert.equal(why(w), null);
    }
  });

  it('a push that failed because another PR has the step: that PR holds it', async () => {
    const w = await pushed({ branchPr: async () => null, taken: listed('PR #9') }, false);
    const after = await w.pass();
    assert.equal(why(w), 'pr');
    assert.deepEqual(after.started, []);
    assert.match(after.wait, /PR #9/);
  });

  it('a push reported as failed whose PR is there all the same', async () => {
    const w = await pushed({ branchPr: async () => ({ number: 7, state: 'open' }), taken: listed('PR #7') }, false);
    await w.pass();
    assert.equal(why(w), 'pr');
  });

  it('gh is asked for the branch in any state, and an empty list is no PR', async () => {
    const asked: string[][] = [];
    const answer = (text: string) => async (args: string[]) => (asked.push(args), text);
    const found = await readBranchPr('alpha', 'coding/x', answer('[{"number":7,"state":"MERGED"}]'));
    assert.deepEqual(found, { number: 7, state: 'merged' });
    assert.equal(await readBranchPr('alpha', 'coding/x', answer('[]')), null);
    assert.ok(asked[0]!.includes('all') && asked[0]!.includes('coding/x') && asked[0]!.includes('voidbrain/alpha'));
  });
});

describe('B-516-T08 the owner lets a step go', () => {
  it('after a failed push, and with a card that waits, which is rejected with it', async () => {
    const failed = await world();
    await failed.job();
    await failed.open();
    failed.store.codingPrOpener = () => {
      throw new Error('invented');
    };
    failed.store.decide(failed.cards()[0]!.id, 'approve', 'owner');
    assert.match(failed.store.releaseStep(STEP), /F-001-T01/);
    assert.deepEqual((await failed.pass()).started, [STEP]);

    const waits = await world();
    await waits.job();
    await waits.open();
    waits.store.releaseStep(STEP);
    assert.equal(waits.cards()[0]!.decision, 'reject');
    assert.deepEqual((await waits.pass()).started, [STEP]);
  });

  it('not while its PR is being opened, and a step nothing holds is said', async () => {
    const w = await world();
    await w.job();
    let during = '';
    w.store.codingPrOpener = () => {
      try {
        w.store.releaseStep(STEP);
      } catch (e) {
        during = (e as Error).message;
      }
      return 'https://github.com/invented/alpha/pull/7';
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    assert.match(during, /being opened/);
    assert.throws(() => w.store.releaseStep(NEXT), /Nothing holds alpha:F-001-T02/);
  });

  it('not while the job is finishing, nor when its card cannot be rejected', async () => {
    const w = await world();
    const put = w.noCard();
    await w.job();
    assert.throws(() => w.store.releaseStep(STEP), /finishing/);
    put();
    const waits = await world();
    await waits.job();
    waits.store.decide = () => ({ error: 'invented: already decided' }) as ReturnType<Store['decide']>;
    assert.throws(() => waits.store.releaseStep(STEP), /already decided/);
  });

  it('with nerv queue release, on a base that never ran the job', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-step-holds-'));
    ends.push(() => rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome' }));
    const env = { ...process.env, HOME: home, NERV_HOME: home, NERV_PORT: '9' };
    const cli = (...args: string[]) =>
      execFileSync(process.execPath, ['src/cli.ts', ...args], { env, encoding: 'utf8', stdio: 'pipe' });
    const store = new Store(databasePath(home), undefined, { home });
    store.db
      .prepare('INSERT INTO step_holds(job_id, step, since) VALUES(?, ?, ?)')
      .run('f-001-t01-742ada24', STEP, new Date(Date.now() - 60 * MINUTE).toISOString());
    store.close();
    assert.match(cli('queue', 'release', STEP), /F-001-T01/);
    assert.throws(() => cli('queue', 'release', STEP), /Nothing holds/);
  });
});

describe('B-516-T08 a start brings the rows up to date', () => {
  const start = `
    import { Store } from ${JSON.stringify(new URL('../src/store.ts', import.meta.url).href)};
    const store = new Store(process.argv[1], undefined, { home: process.argv[2] });
    store.recoverQueues();
    store.close();`;

  it('two processes at the first start with the table: one row for the card that waits', async () => {
    const w = await world();
    const jobId = await w.job();
    w.store.db.exec('DROP TABLE step_holds');
    const run = () =>
      promisify(execFile)(process.execPath, ['--input-type=module', '-e', start, join(w.home, 'nerv.db'), w.home]);
    await Promise.all([run(), run()]);
    const rows = w.store.db.prepare('SELECT job_id AS job, step, ended FROM step_holds').all();
    assert.deepEqual(
      rows.map((x) => ({ ...x })),
      [{ job: jobId, step: STEP, ended: null }],
    );
  });

  it('back to the old version and forward: a card decided meanwhile ends its hold, a new one gets a hold', async () => {
    const w = await world();
    await w.job();
    // The old version decides the card and makes another job's, and never reads the table.
    w.store.decide(w.cards()[0]!.id, 'reject', 'owner');
    const args = JSON.parse(w.cards()[0]!.args) as Record<string, unknown>;
    w.store.runAction(w.ownerSortie, {
      tool: 'coding.push_pr',
      stage: 'production',
      args: { ...args, branch: 'coding/f-001-t02-742ada24' },
    });
    w.store.recoverQueues();
    const rows = w.store.db.prepare('SELECT step, why FROM step_holds ORDER BY step').all();
    assert.deepEqual(
      rows.map((x) => ({ ...x })),
      [
        { step: STEP, why: 'rejected' },
        { step: NEXT, why: null },
      ],
    );
  });

  it('an ended row goes after 7 days', async () => {
    const w = await world();
    await w.job();
    w.store.decide(w.cards()[0]!.id, 'reject', 'owner');
    const count = () => (w.store.db.prepare('SELECT count(*) AS n FROM step_holds').get() as { n: number }).n;
    w.store.recoverQueues();
    assert.equal(count(), 1);
    w.store.recoverQueues(new Date(Date.now() + 8 * 24 * 60 * MINUTE));
    assert.equal(count(), 0);
  });
});

describe('B-516-T08 a new run of the same job', () => {
  /** The job's next run ends: its hold is written, and nothing after it. */
  const runAgain = (w: Awaited<ReturnType<typeof world>>, jobId: string) => {
    const jobs = new EvaJobs(w.store.db);
    const id = `coding-${jobId}-c1234`;
    jobs.begin({ id, sortieId: w.ownerSortie, key: 'coding:alpha', hash: 'h' });
    assert.equal(jobs.finish(id, 'completed', 'invented', new Date(), { jobId, step: STEP }), true);
  };
  const row = (w: { store: Store }) => ({
    ...(w.store.db.prepare('SELECT pr, why FROM step_holds WHERE step = ?').get(STEP) as {
      pr: number | null;
      why: string | null;
    }),
  });
  /** PR 5 of the job's first run, as it is when the second run has ended. */
  const twice = async (
    state: BranchPr['state'] | 'unread',
    language: 'en' | 'it' = 'en',
    between?: (w: Awaited<ReturnType<typeof world>>) => Promise<void>,
  ) => {
    const old = new Date(Date.now() - 60 * MINUTE).toISOString();
    const w = await world({
      language,
      branchPr: async () => {
        if (state === 'unread') throw new Error('invented: GitHub does not answer');
        return { number: 5, state, ...(state === 'open' ? {} : { closed: old }) };
      },
      taken: async () => ({
        prs: state === 'open' ? [{ repo: 'alpha', ref: 'PR #5', text: 'F-001-T01: invented' }] : [],
        claims: new Map(),
      }),
    });
    const jobId = await w.job();
    await w.open();
    w.store.codingPrOpener = () => 'https://github.com/invented/alpha/pull/5';
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    assert.equal(row(w).pr, 5);
    await between?.(w);
    await delay(5);
    runAgain(w, jobId);
    return w;
  };

  it('its old PR, closed or merged, does not end the hold of the new work', async () => {
    for (const state of ['closed', 'merged'] as const) {
      const w = await twice(state);
      assert.deepEqual(row(w), { pr: null, why: null }, 'the old PR is not the new work');
      w.store.codingPrOpener = () => {
        throw new Error('invented');
      };
      w.store.decide(w.openPrAgain(), 'approve', 'owner');
      const after = await w.pass();
      assert.deepEqual([after.started, after.causes, row(w).why], [[], ['pr-failed'], null]);
    }
  });

  it('whose only card is the approved one of the run before: held, and the River says that NERV opened no PR for it', async () => {
    const w = await twice('closed');
    const after = await w.pass(2 * MINUTE);
    assert.deepEqual([after.started, after.causes, row(w).why], [[], ['pr-unopened'], null]);
    assert.match(after.wait, /F-001-T01: its job ran again.*NERV opened no PR for that run/);
    w.openPrAgain();
    assert.deepEqual((await w.pass()).causes, ['card']);
  });

  it('its PR is still open: seen on the first pass, also just after another failed push was looked at', async () => {
    const w = await twice('open', 'en', async (first) => {
      const args = JSON.parse(first.cards()[0]!.args) as Record<string, unknown>;
      first.store.codingPrOpener = () => {
        throw new Error('invented');
      };
      const { approvalId } = first.store.runAction(first.ownerSortie, {
        tool: 'coding.push_pr',
        stage: 'production',
        args: { ...args, branch: 'coding/f-001-t02-742ada24' },
      });
      heldSteps(first.store.db);
      first.store.decide(approvalId!, 'approve', 'owner');
      assert.equal(heldSteps(first.store.db).get(NEXT)?.state, 'failed');
      await first.pass();
    });
    const { started, causes } = await w.pass();
    assert.deepEqual([started, causes, row(w).why], [[], ['in-pr'], 'pr']);
  });

  it('while GitHub cannot be read, what the River says is true all the same (en, it)', async () => {
    for (const [language, words] of [
      ['en', /NERV opened no PR for that run/],
      ['it', /F-001-T01: il suo job è ripartito.*NERV non ha aperto una PR/],
    ] as const) {
      const after = await (await twice('unread', language)).pass();
      assert.match(after.wait, words);
      assert.doesNotMatch(after.wait, /did not open|non si è aperta/);
    }
  });

  it('interrupted, and reconciled after the first run’s PR was merged: nothing is said to have failed', async () => {
    const old = new Date(Date.now() - 60 * MINUTE).toISOString();
    const w = await world({ branchPr: async () => ({ number: 5, state: 'merged', closed: old }) });
    const jobId = await w.job();
    await w.open();
    w.store.codingPrOpener = () => 'https://github.com/invented/alpha/pull/5';
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    await delay(5);
    const jobs = new EvaJobs(w.store.db);
    const id = `coding-${jobId}-r1234`;
    jobs.begin({ id, sortieId: w.ownerSortie, key: 'coding:alpha', hash: 'h' });
    jobs.recover(w.store.ledger, new Date(), () => false);
    jobs.reconcile(w.store.ledger, id, 'nothing was left to do');
    const after = await w.pass(2 * MINUTE);
    assert.deepEqual([after.started, after.causes], [[], ['pr-unopened']]);
    assert.match(after.wait, /its job ran again, and NERV opened no PR for that run/);
    assert.doesNotMatch(after.wait, /new work|did not open/);
  });

  it('gh says when a closed PR was closed', async () => {
    const answer = async (args: string[]) =>
      args.at(-1)!.includes('closedAt') ? '[{"number":5,"state":"CLOSED","closedAt":"2026-12-23T03:00:00Z"}]' : '[]';
    const found = await readBranchPr('alpha', 'coding/x', answer);
    assert.deepEqual(found, { number: 5, state: 'closed', closed: '2026-12-23T03:00:00Z' });
  });

  it('that writes its hold while a pass adds a missing row keeps its own time', async () => {
    const w = await world();
    const jobId = await w.job();
    w.store.db.exec('DELETE FROM step_holds');
    const since = new Date(Date.now() + MINUTE);
    const racing = new Proxy(w.store.db, {
      get(db, name) {
        if (name !== 'prepare') return Reflect.get(db, name).bind?.(db);
        return (sql: string) =>
          sql.startsWith('SELECT 1 FROM step_holds')
            ? { get: () => void holdStep(db, { jobId, step: STEP }, since) }
            : db.prepare(sql);
      },
    });
    heldSteps(racing);
    const kept = w.store.db.prepare('SELECT since FROM step_holds').get() as { since: string };
    assert.equal(kept.since, since.toISOString());
  });
});

describe('B-516-T08 the review of the owner command and of a takeover', () => {
  it('a card approved just before the command rejects it: its PR is being opened, so the step stays held', async () => {
    const w = await world();
    await w.job();
    let asked = 0;
    w.store.decide = () => {
      if (++asked > 3) throw new Error('asked again and again');
      return { decision: 'approve' };
    };
    assert.throws(() => w.store.releaseStep(STEP), /still held/);
    assert.equal(heldSteps(w.store.db).get(STEP)?.state, 'card');
  });

  it('work on the base that ran the job is said so (en, it), not that the job is finishing', async () => {
    for (const [language, words] of [
      ['en', /F-001-T01 is done.*on the base that ran/],
      ['it', /F-001-T01 è fatto.*sulla base che ha eseguito/],
    ] as const) {
      const w = await world({ language });
      const put = w.noCard();
      await w.job();
      put();
      await w.open();
      // The new main has the hold, and no receipt of the job.
      w.store.db.exec('DELETE FROM eva_jobs');
      const after = await w.pass(2 * MINUTE);
      assert.deepEqual([after.started, after.causes], [[], ['other-base']]);
      assert.match(after.wait, words);
      assert.match(w.store.releaseStep(STEP, new Date(Date.now() + 2 * MINUTE)), /is free/);
    }
  });
});

describe('B-516-T08 GitHub does not answer', () => {
  /** Three finished steps whose push failed, in one repository. */
  const three = async (deps: WorldOptions) => {
    const w = await world(deps);
    await w.job();
    await w.open();
    const args = JSON.parse(w.cards()[0]!.args) as Record<string, unknown>;
    w.store.codingPrOpener = () => {
      throw new Error('invented');
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    for (const n of [2, 3]) {
      const card = w.store.runAction(w.store.ledger.openSortie('owner', 'Invented', 'trusted'), {
        tool: 'coding.push_pr',
        stage: 'production',
        args: { ...args, branch: `coding/f-001-t0${n}-742ada24` },
      });
      heldSteps(w.store.db);
      w.store.decide(card.approvalId!, 'approve', 'owner');
    }
    assert.equal(heldSteps(w.store.db).size, 3);
    return w;
  };

  it('it is asked once, and again after 5 minutes; then every hold is read', async () => {
    let asked = 0;
    let down = true;
    const w = await three({
      branchPr: async () => {
        asked++;
        if (down) throw new Error('invented: no answer');
        return null;
      },
    });
    const count = async (later: number) => {
      const before = asked;
      await w.pass(later);
      return asked - before;
    };
    assert.deepEqual([await count(0), await count(MINUTE), await count(4 * MINUTE)], [1, 0, 1]);
    down = false;
    assert.deepEqual([await count(5 * MINUTE), await count(MINUTE)], [3, 0]);
  });

  const ended = (w: { store: Store }) =>
    (w.store.db.prepare("SELECT step FROM step_holds WHERE why = 'pr-closed'").all() as { step: string }[]).map(
      (r) => r.step,
    );
  const closed = { number: 7, state: 'closed' } as const;

  it('one hold whose read always fails does not keep the others from being read', async () => {
    const w = await three({
      branchPr: async (_repo, branch) => {
        if (branch.includes('t01')) throw new Error('invented: no answer');
        return closed;
      },
    });
    await w.pass();
    assert.deepEqual(ended(w), []);
    await w.pass(5 * MINUTE);
    assert.equal(ended(w).length, 2);
  });

  it('a list of open PRs cut short is an answer: the other holds are read too, each every 10 minutes', async () => {
    const asked: string[] = [];
    const w = await three({
      branchPr: async (_repo, branch) => (asked.push(branch), branch.includes('t03') ? closed : null),
      taken: async () => {
        throw new TakenUnread('invented', false, 200);
      },
    });
    await w.pass();
    assert.deepEqual([asked.length, ended(w)], [3, ['alpha:F-001-T03']]);
    await w.pass(MINUTE);
    assert.equal(asked.length, 3);
    await w.pass(10 * MINUTE);
    assert.equal(asked.length, 5);
  });
});
