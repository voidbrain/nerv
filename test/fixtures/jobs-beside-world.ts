// F-239-T02: a NERV with one real Git repository, queues and stand-ins for the agent and GitHub (test/jobs-per-repo.test.ts). Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { type CodingJobAgentRunner } from '../../src/coding-job.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../../src/queue-runs.ts';
import type { StartStepParams } from '../../src/queue-start.ts';
import { QueueSupervisor } from '../../src/queue-supervisor.ts';
import { Store } from '../../src/store.ts';

interface Step {
  areas?: string[];
  /** The files the step's own record names. */
  resources?: string[];
  prs?: number[];
}
export const OK = { testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0 };
export const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
export const until = async (what: string, ready: () => boolean) => {
  for (let i = 0; i < 400; i++) {
    if (ready()) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`never: ${what}`);
};

/** A NERV with one repository, a step for each of `steps` and a queue for each list; `files`: what each PR changed. */
export async function world(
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
