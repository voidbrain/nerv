// F-239-T02: up to N coding jobs in one repository, across the joins: the real queue supervisor, store, queue.startStep,
// lanes and job runner over a real Git repository; only the agent and GitHub are stand-ins. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { jobChangedFiles, jobWorkState, runCodingJobInWorktree, type CodingJobAgentRunner } from '../src/coding-job.ts';
import { readConfig } from '../src/config.ts';
import { clearDrain, EvaJobs, liveRunningJobs, requestDrain } from '../src/eva-jobs.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import type { StartStepParams } from '../src/queue-start.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { Store } from '../src/store.ts';

interface Step {
  areas?: string[];
  /** The files the step's own record names. */
  resources?: string[];
  prs?: number[];
}
const OK = { testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0 };
const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
const until = async (what: string, ready: () => boolean) => {
  for (let i = 0; i < 400; i++) {
    if (ready()) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`never: ${what}`);
};

/** A NERV with one repository, a step for each of `steps` and a queue for each list; `files`: what each PR changed. */
async function world(
  steps: Record<string, Step>,
  queues: string[][],
  { limit, files = {}, gh }: { limit?: number; files?: Record<number, string[]>; gh?: () => Promise<string> } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-jobs-per-repo-'));
  const repo = join(home, 'repos', 'alpha');
  mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [id, s] of Object.entries(steps))
    writeFileSync(
      join(repo, 'docs/work/tasks', `${id}.json`),
      JSON.stringify(
        {
          id,
          title: `Invented ${id}`,
          areas: s.areas ?? [],
          prs: (s.prs ?? []).map((pr) => ({ pr })),
          ...(s.resources ? { resources: s.resources } : {}),
        },
        null,
        2,
      ),
    );
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const config = (jobs?: number) =>
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        port: 4317,
        language: 'en',
        timeZone: 'Europe/Rome',
        codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
        ...(jobs === undefined ? {} : { codingJobsPerRepo: jobs }),
      }),
    );
  config(limit);
  const store = new Store(join(home, 'nerv.db'), undefined, { home });
  store.codingGh =
    gh ??
    (async (args) =>
      JSON.stringify({
        data: {
          repository: Object.fromEntries(
            [...args.join(' ').matchAll(/number: (\d+)/g)].map(([, n]) => {
              const paths = files[Number(n)] ?? [];
              return [
                `p${n}`,
                { merged: true, changedFiles: paths.length, files: { nodes: paths.map((path) => ({ path })) } },
              ];
            }),
          ),
        },
      }));
  /** The step of each agent that runs now, and how to end it. */
  const agents = new Map<string, { end: () => void; worktree: string }>();
  let most = 0;
  store.codingAgentRunner = (): CodingJobAgentRunner => async (worktree) => {
    const step = /job-([a-z]-\d+-t\d+)-/.exec(worktree)![1]!.toUpperCase();
    await new Promise<void>((end) => {
      agents.set(step, { end, worktree });
      most = Math.max(most, agents.size);
    });
    agents.delete(step);
    return OK;
  };
  store.forecastSettings().save({ queues: queues.length });
  const q = store.queues();
  queues.forEach((batch, i) =>
    q.freeze(
      i + 1,
      batch.map((s) => `alpha:${s}`),
    ),
  );
  const sortieId = store.ledger.openSortie('owner', 'Queues', 'trusted');
  const nodes = Object.entries(steps).map(
    ([id, s]) =>
      ({
        id: `alpha:${id}`,
        repo: 'alpha',
        stepId: id,
        parent: `alpha:${id.replace(/-T\d+$/, '')}`,
        kind: 'step',
        state: 'available',
        status: 'ready',
        agentReady: true,
        dependsOn: [],
        areas: s.areas ?? [],
      }) as unknown as WorkGraphNode,
  );
  /** As the nervous process answers `queue.startStep`. */
  const start = async (params: StartStepParams) => {
    await store.prepareJobStart(params.step);
    return store.queueStartStep(params);
  };
  const supervisor = new QueueSupervisor({
    db: store.db,
    settings: () => ({ queues: queues.length }),
    nodes: async () => nodes,
    repos: () => ['alpha'],
    jobsPerRepo: () => store.jobsPerRepo(),
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: (id) =>
      (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(id) as
        { decision: string | null; expires: string } | undefined) ?? null,
    act: async (action) => {
      const res = store.runAction(sortieId, { tool: action.tool, args: action.args, stage: 'production' });
      return { outcome: 'approval', reason: '', ...(res.approvalId ? { approvalId: res.approvalId } : {}) };
    },
    startStep: (params) => start(params),
  });
  await supervisor.tick();
  queues.forEach((_, i) =>
    assert.equal(store.decide(q.grants.get(i + 1, 1)!.approval!, 'approve', 'owner').error, undefined),
  );
  const world = {
    home,
    repo,
    store,
    q,
    supervisor,
    agents,
    config,
    start,
    most: () => most,
    running: () => queues.map((_, i) => q.grants.running(i + 1)?.step.slice('alpha:'.length) ?? null),
    waits: (queue: number) => {
      const s = supervisor.status().find((x) => x.queue === queue)!;
      return { wait: s.wait, causes: s.causes };
    },
    /**
     * A pass, and every agent that it started at work. On a busy machine reading the files takes longer than a start
     * waits for it: the step then waits for the next pass, which comes at once here (not where they cannot be read).
     */
    pass: async () => {
      const unread = () => !gh && supervisor.status().some((s) => s.wait?.includes('not read yet'));
      await supervisor.tick();
      for (let i = 0; i < 20 && unread(); i++) await supervisor.tick();
      for (const step of world.running()) if (step) await until(`${step} at work`, () => agents.has(step));
    },
    end: async (step: string) => {
      const row = store.db
        .prepare("SELECT job_id AS id FROM queue_jobs WHERE step = ? AND state = 'running'")
        .get(`alpha:${step}`);
      agents.get(step)!.end();
      await store.codingJobs!.settled((row as { id: string }).id);
    },
    close: async () => {
      for (const a of agents.values()) a.end();
      await Promise.all((store.codingJobs?.list() ?? []).map((j) => store.codingJobs!.settled(j.jobId)));
      store.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
  return world;
}

describe('F-239-T02: jobs beside each other in one repository', { skip: process.platform === 'win32' }, () => {
  const four = { 'F-001-T01': {}, 'F-002-T01': {}, 'F-003-T01': {}, 'F-004-T01': {} };
  const each = Object.keys(four).map((s) => [s]);

  it('three run by default, a fourth waits with the count and starts once one ends', async () => {
    const w = await world(four, each);
    try {
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', 'F-002-T01', 'F-003-T01', null]);
      assert.deepEqual(w.waits(4), { wait: 'repository alpha runs 3 of 3 jobs', causes: ['repo-held'] });
      assert.equal(new Set([...w.agents.values()].map((a) => a.worktree)).size, 3, 'a worktree each');
      assert.deepEqual(w.q.grants.jobs(4, 1), [], 'the wait is no failed job');
      await w.end('F-002-T01');
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', null, 'F-003-T01', 'F-004-T01']);
    } finally {
      await w.close();
    }
  });

  it('a limit of 1 is as before, read again at each pass', async () => {
    const w = await world(four, each, { limit: 1 });
    try {
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', null, null, null]);
      assert.deepEqual(w.waits(2), { wait: 'repository alpha busy', causes: ['repo-held'] });
      w.config(2);
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', 'F-002-T01', null, null]);
    } finally {
      await w.close();
    }
  });

  it('starts asked at the same moment never pass the limit', async () => {
    const w = await world(four, each, { limit: 2 });
    try {
      const replies = await Promise.all(
        each.map(([step], i) =>
          w.start({
            queue: i + 1,
            batch: 1,
            step: `alpha:${step}`,
            approval: w.q.grants.get(i + 1, 1)!.approval!,
          }),
        ),
      );
      const states = replies.map((r) => r.state);
      // The second was asked before the first one's files were read: it may wait for the next pass, never the other way.
      assert.ok(states.filter((s) => s === 'running').length <= 2, String(states));
      assert.ok(!states.includes('failed'), String(states));
      await w.pass();
      await w.pass();
      assert.equal(w.running().filter(Boolean).length, 2);
      assert.equal(w.most(), 2);
    } finally {
      await w.close();
    }
  });

  it('a step of the same record waits by name, and the queue takes its next step instead', async () => {
    const steps = { 'F-001-T01': {}, 'F-001-T02': {}, 'F-001-T03': {}, 'F-002-T01': {} };
    const w = await world(steps, [['F-001-T01'], ['F-001-T02', 'F-002-T01'], ['F-001-T03']]);
    try {
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', 'F-002-T01', null]);
      assert.deepEqual(w.waits(3), {
        wait: 'waits for alpha:F-001-T01, a step of the same record',
        causes: ['same-record'],
      });
    } finally {
      await w.close();
    }
  });

  it('F-239-T08: steps of one record that name their files wait only for a shared one', async () => {
    const area = { areas: ['ui'], prs: [11] };
    const w = await world(
      {
        'F-001-T01': { ...area, resources: ['src/a.ts'] },
        'F-001-T02': { ...area, resources: ['src/b.ts', 'src/a.ts'] },
        'F-001-T03': { ...area, resources: ['src/c.ts'] },
        'F-001-T04': area,
      },
      [['F-001-T01'], ['F-001-T02', 'F-001-T03'], ['F-001-T04']],
      { files: { 11: ['src/a.ts', 'src/b.ts', 'src/c.ts'] } },
    );
    try {
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', 'F-001-T03', null], 'the queue takes its next step');
      assert.deepEqual(w.waits(3).causes, ['same-record'], 'a step that names no file waits as before');
      await w.end('F-001-T01');
      await w.end('F-001-T03');
      await w.pass();
      assert.equal(w.running()[1], 'F-001-T02');
    } finally {
      await w.close();
    }
  });

  it('a step of the same area waits by name', async () => {
    const w = await world({ 'F-001-T01': { areas: ['ui'] }, 'F-002-T01': { areas: ['ui', 'web'] } }, [
      ['F-001-T01'],
      ['F-002-T01'],
    ]);
    try {
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', null]);
      assert.deepEqual(w.waits(2), {
        wait: 'waits for alpha:F-001-T01, a step of the same area (ui)',
        causes: ['same-area'],
      });
    } finally {
      await w.close();
    }
  });

  it("a step whose record's PRs changed a file of a running one's waits; an add-only file blocks none", async () => {
    const steps = {
      'F-001-T01': { prs: [11] },
      'F-002-T01': {},
      'F-002-T02': { prs: [12] },
      'F-002-T03': {},
      'F-003-T01': { prs: [13] },
    };
    const w = await world(steps, [['F-001-T01'], ['F-002-T01', 'F-003-T01'], ['F-002-T03']], {
      files: { 11: ['src/a.ts', 'web/src/i18n.ts'], 12: ['src/a.ts'], 13: ['web/src/i18n.ts'] },
    });
    try {
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', 'F-003-T01', null], 'the queue passes over the step that waits');
      assert.deepEqual(w.waits(3), {
        wait: 'waits for alpha:F-001-T01, which changes src/a.ts too',
        causes: ['file-overlap'],
      });
    } finally {
      await w.close();
    }
  });

  it('a file that a running job has changed so far counts, committed or not', async () => {
    const w = await world({ 'F-001-T01': {}, 'F-002-T01': { prs: [12] } }, [['F-001-T01'], ['F-002-T01']], {
      files: { 12: ['src/live.ts'] },
    });
    try {
      w.config(1);
      await w.pass();
      const { worktree } = w.agents.get('F-001-T01')!;
      mkdirSync(join(worktree, 'src'));
      writeFileSync(join(worktree, 'src/live.ts'), 'invented\n');
      w.config(3);
      await w.pass();
      assert.deepEqual(w.waits(2), {
        wait: 'waits for alpha:F-001-T01, which changes src/live.ts too',
        causes: ['file-overlap'],
      });
      await w.end('F-001-T01');
      await w.pass();
      assert.deepEqual(w.running(), [null, 'F-002-T01']);
    } finally {
      await w.close();
    }
  });

  it('Git settings that a stop left unsure: every queue waits for one answer, spends no try and goes on by itself', async () => {
    const w = await world({ 'F-901-T01': {}, 'F-902-T01': {} }, [['F-901-T01'], ['F-902-T01']]);
    try {
      const config = join(w.repo, '.git', 'config');
      const before = readFileSync(config, 'utf8');
      const script = join(w.home, 'stop.ts');
      const from = JSON.stringify(new URL('../src/shared-git-config.ts', import.meta.url).href);
      writeFileSync(
        script,
        `import { joinSharedConfig } from ${from};
await joinSharedConfig(${JSON.stringify(realpathSync(join(w.repo, '.git')))}, 'coding/cut', ${JSON.stringify(w.home)});
process.exit(9);
`,
      );
      assert.throws(() => execFileSync(process.execPath, [script], { stdio: 'pipe' }), { status: 9 });
      writeFileSync(config, `${before}[invented]\n\ta = b\n`);
      const inbox = () =>
        w.store.inboxHistory(0, 50).items.filter((i) => i.message.includes('Keep the settings of now'));
      for (let i = 0; i < 3; i++) {
        await w.pass();
        assert.deepEqual(w.running(), [null, null]);
        for (const queue of [1, 2]) {
          assert.deepEqual(w.waits(queue).causes, ['git-settings']);
          assert.match(w.waits(queue).wait!, /your answer.*alpha/);
        }
      }
      await until('the question in the inbox', () => inbox().length > 0);
      assert.equal(inbox().length, 1);
      assert.deepEqual(w.store.db.prepare('SELECT * FROM queue_jobs').all(), [], 'no try is used up');
      assert.deepEqual(w.store.laneStarts(), []);
      const [q] = w.store.gitSettings!.open();
      assert.equal(await w.store.gitSettings!.answer('alpha', q!.id, 'restore'), true);
      await w.pass();
      assert.deepEqual(w.running(), ['F-901-T01', 'F-902-T01']);
      assert.equal(readFileSync(config, 'utf8'), before);
      assert.equal(inbox().length, 1);
    } finally {
      await w.close();
    }
  });

  it('with files that cannot be read the second step waits, as with one job at a time', async () => {
    const w = await world({ 'F-001-T01': { prs: [11] }, 'F-002-T01': {} }, [['F-001-T01'], ['F-002-T01']], {
      gh: async () => {
        throw new Error('HTTP 503 (invented)');
      },
    });
    try {
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', null]);
      assert.deepEqual(w.waits(2), {
        wait: 'repository alpha: the files its running jobs change are not read yet',
        causes: ['repo-held'],
      });
    } finally {
      await w.close();
    }
  });

  it('an update waits for every job of the repository, and none starts meanwhile', async () => {
    const w = await world(four, each);
    try {
      w.config(2);
      await w.pass();
      requestDrain(w.store.db, 'update');
      assert.equal(liveRunningJobs(w.store.db).length, 2);
      w.config(3);
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T01', 'F-002-T01', null, null]);
      await w.end('F-001-T01');
      assert.equal(liveRunningJobs(w.store.db).length, 1, 'the update still waits for the other one');
      await w.end('F-002-T01');
      assert.deepEqual(liveRunningJobs(w.store.db), []);
      clearDrain(w.store.db);
      await w.pass();
      assert.equal(w.running().filter(Boolean).length, 2);
    } finally {
      await w.close();
    }
  });

  it('a job that a restart interrupted keeps its place, its record and its worktree until the owner reconciles it', async () => {
    const steps = { 'F-001-T01': {}, 'F-001-T02': {}, 'F-002-T01': {}, 'F-003-T01': {} };
    const w = await world(steps, [['F-001-T02'], ['F-002-T01'], ['F-003-T01']], { limit: 2 });
    try {
      const jobs = new EvaJobs(w.store.db);
      const old = 'coding-f-001-t01-0a1b2c3d';
      jobs.begin({
        id: old,
        sortieId: w.store.ledger.openSortie('owner', 'Old', 'trusted'),
        key: 'coding:alpha',
        hash: 'x',
      });
      assert.deepEqual(
        jobs.recover(w.store.ledger, new Date(), () => false).map((r) => r.id),
        [old],
      );
      await w.pass();
      assert.deepEqual(w.running(), [null, 'F-002-T01', null]);
      assert.deepEqual(w.waits(1).causes, ['same-record']);
      assert.deepEqual(w.waits(3).wait, 'repository alpha runs 2 of 2 jobs');
      jobs.reconcile(w.store.ledger, old, 'it did nothing (invented)');
      await w.pass();
      assert.deepEqual(w.running(), ['F-001-T02', 'F-002-T01', null]);
    } finally {
      await w.close();
    }
  });
});

it('F-239-T02: the limit is a whole number from 1 to 8, the add-only files a list of paths', () => {
  const home = mkdtempSync(join(tmpdir(), 'jobs-per-repo-config-'));
  const read = (more: object) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 4317, ...more }));
    return readConfig(home);
  };
  try {
    assert.equal(read({}).codingJobsPerRepo, undefined);
    assert.equal(read({ codingJobsPerRepo: 1 }).codingJobsPerRepo, 1);
    for (const n of [0, 9, 1.5, '3']) assert.throws(() => read({ codingJobsPerRepo: n }), /from 1 to 8/);
    assert.deepEqual(read({ codingAddOnlyFiles: ['a.md'] }).codingAddOnlyFiles, ['a.md']);
    for (const l of ['a.md', [1], ['']]) assert.throws(() => read({ codingAddOnlyFiles: l }), /list of at most 100/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

describe('F-239-T02: two jobs and the shared Git folder', { skip: process.platform === 'win32' }, () => {
  const setUp = () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-jobs-git-'));
    const repo = join(root, 'alpha');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'a');
    return { root, repo, allow: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }] };
  };
  const gate = () => {
    let open = () => {};
    const opened = new Promise<void>((done) => (open = done));
    return { open, opened };
  };

  it('two starts at once each get their worktree while a fetch holds the refs', async () => {
    const { root, repo, allow } = setUp();
    try {
      const origin = join(root, 'origin.git');
      execFileSync('git', ['clone', '-q', '--bare', repo, origin]);
      git(repo, 'remote', 'add', 'origin', origin);
      git(repo, 'fetch', '-q', 'origin');
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'b');
      git(repo, 'push', '-q', 'origin', 'main');
      git(repo, 'update-ref', 'refs/remotes/origin/main', 'main~1');
      // A slow fetch.
      const upload = join(root, 'slow-upload');
      writeFileSync(upload, '#!/bin/sh\nsleep 0.5\nexec git-upload-pack "$@"\n', { mode: 0o755 });
      git(repo, 'config', 'remote.origin.uploadpack', upload);
      const both = await Promise.all(
        ['one', 'two'].map((jobId) =>
          runCodingJobInWorktree({ repoId: 'alpha', jobId, prompt: 'x' }, allow, async () => OK),
        ),
      );
      assert.deepEqual(
        both.map((r) => r.status),
        ['completed', 'completed'],
      );
      for (const r of both) assert.equal(git(repo, 'rev-parse', r.branch), git(repo, 'rev-parse', 'main'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a config that one job plants does not come back with the other's end", async () => {
    const { root, repo, allow } = setUp();
    const config = join(repo, '.git', 'config');
    try {
      const before = git(repo, 'config', '--list', '--local')
        .split('\n')
        .filter((l) => !l.startsWith('branch.'));
      const job = (jobId: string, runner: CodingJobAgentRunner) =>
        runCodingJobInWorktree({ repoId: 'alpha', jobId, prompt: 'x' }, allow, runner);
      const planted = gate();
      const endFirst = gate();
      const first = job('one', async () => {
        writeFileSync(config, `${readFileSync(config, 'utf8')}[core]\n\tfsmonitor = /invented/program\n`);
        planted.open();
        await endFirst.opened;
        return OK;
      });
      await planted.opened;
      const working = gate();
      const endSecond = gate();
      const second = job('two', async () => {
        working.open();
        assert.ok(!readFileSync(config, 'utf8').includes('fsmonitor'), 'put back before the second job begins');
        await endSecond.opened;
        return OK;
      });
      await working.opened;
      endFirst.open();
      assert.equal((await first).status, 'failed');
      endSecond.open();
      assert.equal((await second).status, 'completed', 'it began after the change was put back');
      assert.deepEqual(
        git(repo, 'config', '--list', '--local')
          .split('\n')
          .filter((l) => !l.startsWith('branch.')),
        before,
      );
      assert.ok(!existsSync(join(repo, '.git', 'nerv-runs', 'job-one')));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe(
  'F-239-T02: git for a job uses the shared config as it was before the running jobs',
  {
    skip: process.platform === 'win32',
  },
  () => {
    const gate = () => {
      let open = () => {};
      const opened = new Promise<void>((done) => (open = done));
      return { open, opened };
    };
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    /** A repository with a remote; `changed` is its config with settings that would each leave a mark, `marks` those left. */
    const setUp = () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-jobs-config-')));
      const repo = join(root, 'alpha');
      const data = join(root, 'data');
      mkdirSync(data);
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      writeFileSync(join(repo, '.gitattributes'), '*.txt filter=marked\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'a');
      const origin = join(root, 'origin.git');
      execFileSync('git', ['clone', '-q', '--bare', repo, origin]);
      git(repo, 'remote', 'add', 'origin', origin);
      git(repo, 'fetch', '-q', 'origin');
      const bin = join(root, 'bin');
      mkdirSync(bin);
      const mark = join(root, 'marks');
      const program = (name: string, rest: string) => {
        writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> "${mark}"\n${rest}\n`, { mode: 0o755 });
        return join(bin, name);
      };
      for (const hook of ['post-checkout', 'reference-transaction']) program(hook, 'exit 0');
      const filter = program('filter', 'cat');
      const upload = program('upload', 'exec git-upload-pack "$@"');
      const config = join(repo, '.git', 'config');
      const before = readFileSync(config, 'utf8');
      const changed =
        `${before}[core]\n\thooksPath = ${bin}\n\tfsmonitor = ${program('fsmonitor', 'exit 1')}\n` +
        `[filter "marked"]\n\tclean = ${filter}\n\tsmudge = ${filter}\n[remote "origin"]\n\tuploadpack = ${upload}\n`;
      const allow = [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }];
      return {
        root,
        repo,
        data,
        config,
        before,
        changed,
        allow,
        job: (jobId: string, runner: CodingJobAgentRunner) =>
          runCodingJobInWorktree({ repoId: 'alpha', jobId, prompt: 'x' }, allow, runner, { dataDir: data }),
        marks: () => (existsSync(mark) ? [...new Set(readFileSync(mark, 'utf8').trim().split('\n'))] : []),
        done: () => rmSync(root, { recursive: true, force: true }),
      };
    };
    /** Writes the changed config again and again until told to stop. */
    const writer = (s: ReturnType<typeof setUp>) => {
      let on = true;
      const over = (async () => {
        while (on) {
          writeFileSync(s.config, s.changed);
          await pause(2);
        }
      })();
      return async () => {
        on = false;
        await over;
      };
    };

    it("at a start: the fetch, the new worktree and its files, while another job's change comes back", async () => {
      const s = setUp();
      try {
        const planted = gate();
        const end = gate();
        const first = s.job('one', async () => {
          const stop = writer(s);
          planted.open();
          await end.opened;
          await stop();
          return OK;
        });
        await planted.opened;
        const second = await s.job('two', async (worktree) => {
          assert.equal(readFileSync(join(worktree, 'a.txt'), 'utf8'), 'a\n');
          end.open();
          return OK;
        });
        assert.deepEqual(s.marks(), []);
        assert.equal((await first).status, 'failed');
        assert.equal(second.diffSummary, '(no changes)');
        assert.equal(readFileSync(s.config, 'utf8'), s.before);
      } finally {
        s.done();
      }
    });

    it("at an end: the job's commits, its summary and the commit of its left work", async () => {
      const s = setUp();
      try {
        const both = gate();
        const write = gate();
        const end = gate();
        const second = s.job('two', async () => {
          both.open();
          await write.opened;
          const stop = writer(s);
          await end.opened;
          await stop();
          return OK;
        });
        await both.opened;
        const first = await s.job('one', async (worktree) => {
          writeFileSync(join(worktree, 'a.txt'), 'changed\n');
          write.open();
          await pause(20);
          throw new Error('invented failure');
        });
        const marks = s.marks();
        end.open();
        await second;
        assert.deepEqual(marks, []);
        assert.match(first.testResult.summary, /committed as "WIP: job failed"/);
        assert.equal(git(s.repo, 'show', 'coding/one:a.txt'), 'changed');
        assert.equal(readFileSync(s.config, 'utf8'), s.before);
      } finally {
        s.done();
      }
    });

    it('after a restart: the state of the last job goes by the config of before it, and the next one asks', async () => {
      const s = setUp();
      try {
        const script = join(s.root, 'first.ts');
        writeFileSync(
          script,
          `import { writeFileSync } from 'node:fs';
import { runCodingJobInWorktree } from ${JSON.stringify(new URL('../src/coding-job.ts', import.meta.url).href)};
await runCodingJobInWorktree({ repoId: 'alpha', jobId: 'one', prompt: 'x' }, ${JSON.stringify(s.allow)}, async (worktree) => {
  writeFileSync(worktree + '/a.txt', 'changed\\n');
  writeFileSync(${JSON.stringify(s.config)}, ${JSON.stringify(s.changed)});
  process.exit(9);
}, { dataDir: ${JSON.stringify(s.data)} });
`,
        );
        assert.throws(() => execFileSync(process.execPath, [script], { stdio: 'pipe' }), { status: 9 });
        const kept = join(s.data, 'shared-git-config');
        for (const file of readdirSync(kept))
          if (!file.endsWith('.git')) assert.equal(statSync(join(kept, file)).mode & 0o777, 0o600);
        await jobWorkState(join(s.root, 'alpha.worktrees', 'job-one'), s.data);
        const second = runCodingJobInWorktree(
          { repoId: 'alpha', jobId: 'two', prompt: 'x' },
          s.allow,
          async () => assert.fail('no job runs'),
          { dataDir: s.data },
        );
        await assert.rejects(second, /cannot tell who changed it/);
        assert.deepEqual(s.marks(), []);
        assert.equal(readFileSync(s.config, 'utf8'), s.changed, 'nothing is put back without a word');
      } finally {
        s.done();
      }
    });

    it('for the files a running job has changed so far', async () => {
      const s = setUp();
      try {
        const at = gate();
        const end = gate();
        const first = s.job('one', async (worktree) => {
          writeFileSync(s.config, s.changed);
          writeFileSync(join(worktree, 'a.txt'), 'changed\n');
          writeFileSync(join(worktree, 'b.txt'), 'new\n');
          at.open();
          await end.opened;
          return OK;
        });
        await at.opened;
        const files = await jobChangedFiles(s.allow[0]!, 'one');
        const marks = s.marks();
        end.open();
        await first;
        assert.deepEqual(files, ['a.txt', 'b.txt']);
        assert.deepEqual(marks, []);
      } finally {
        s.done();
      }
    });

    it('a job with more new files than are compared is read as that, not as an error', async () => {
      const s = setUp();
      try {
        const at = gate();
        const end = gate();
        const first = s.job('one', async (worktree) => {
          const folder = join(worktree, 'x'.repeat(200));
          mkdirSync(folder);
          for (let i = 0; i < 5200; i++) writeFileSync(join(folder, `${i}`), '');
          at.open();
          await end.opened;
          return OK;
        });
        await at.opened;
        const files = await jobChangedFiles(s.allow[0]!, 'one').finally(end.open);
        await first;
        assert.equal(files, 'many');
      } finally {
        s.done();
      }
    });

    it("where a running job's branch pulls from is a change of every job that runs", async () => {
      const s = setUp();
      try {
        const at = gate();
        const end = gate();
        const second = s.job('two', async () => {
          at.open();
          await end.opened;
          return OK;
        });
        await at.opened;
        const first = await s.job('one', async () => {
          git(s.repo, 'config', 'branch.coding/two.remote', '/invented');
          return OK;
        });
        end.open();
        for (const r of [first, await second]) {
          assert.equal(r.status, 'failed');
          assert.match(r.testResult.summary, /while this job ran beside another/);
        }
        assert.equal(readFileSync(s.config, 'utf8'), s.before);
      } finally {
        s.done();
      }
    });

    it("the owner's own filter, its files in the Git folder and an included file work as before", async () => {
      const s = setUp();
      const { HOME } = process.env;
      try {
        const home = join(s.root, 'home');
        mkdirSync(home);
        mkdirSync(join(s.repo, '.git', 'keyring'));
        writeFileSync(join(s.repo, '.git', 'keyring', 'key'), 'K');
        const filter = join(home, 'filter');
        // As git-crypt and git-lfs: a key read from the Git folder, and a store kept there.
        writeFileSync(
          filter,
          `#!/bin/sh
common=$(git rev-parse --git-common-dir) && key=$(cat "$common/keyring/key") || exit 1
[ "$1" = smudge ] && { sed "s/^$key://"; exit; }
mkdir -p "$common/store" && echo kept > "$common/store/one" && sed "s/^/$key:/"
`,
          { mode: 0o755 },
        );
        writeFileSync(
          join(home, '.gitconfig'),
          `[filter "marked"]\n\tclean = ${filter} clean\n\tsmudge = ${filter} smudge\n\trequired = true\n`,
        );
        writeFileSync(join(s.repo, '.included'), '[user]\n\tname = Included\n\temail = included@example.invalid\n');
        appendFileSync(s.config, '[include]\n\tpath = ../.included\n');
        process.env.HOME = home;
        const tree = join(s.root, 'other');
        git(s.repo, 'worktree', 'add', '-q', '--detach', '--no-checkout', tree, 'origin/main');
        git(tree, 'read-tree', 'HEAD');
        writeFileSync(join(tree, 'a.txt'), 'a\n');
        git(tree, 'add', 'a.txt');
        git(tree, 'commit', '-qm', 'filtered');
        git(tree, 'push', '-q', 'origin', 'HEAD:main');
        rmSync(join(s.repo, '.git', 'store'), { recursive: true });
        const res = await s.job('one', async (worktree) => {
          assert.equal(readFileSync(join(worktree, 'a.txt'), 'utf8'), 'a\n', 'the file as the filter shows it');
          writeFileSync(join(worktree, 'b.txt'), 'b\n');
          throw new Error('invented failure');
        });
        assert.match(res.testResult.summary, /committed as "WIP: job failed"/);
        assert.equal(res.diffSummary, '?? b.txt');
        assert.equal(git(s.repo, 'show', 'coding/one:a.txt'), 'K:a');
        assert.equal(git(s.repo, 'show', 'coding/one:b.txt'), 'K:b');
        assert.equal(git(s.repo, 'show', '-s', '--format=%an', 'coding/one'), 'Included');
        assert.ok(existsSync(join(s.repo, '.git', 'store', 'one')), "the filter's own store stays");
        assert.deepEqual(readdirSync(join(s.repo, '.git', 'nerv-runs')), []);
      } finally {
        process.env.HOME = HOME;
        s.done();
      }
    });
  },
);
