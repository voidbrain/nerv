// B-516-T05: two queues that start at the same moment in one repository, across the join: the real supervisor, store and
// queue.startStep. The nervous process answers queue 1 too late (its call times out at 5 s), so the supervisor reads the
// repository as free and asks for queue 2 as well; both calls then run one after the other. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import type { CodingJobAgentRunner } from '../src/coding-job.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { Store } from '../src/store.ts';

const [S1, S2] = ['alpha:F-001-T01', 'alpha:F-002-T01'];
const node = (id: string) =>
  ({
    id,
    repo: 'alpha',
    stepId: id.slice(6),
    kind: 'step',
    state: 'available',
    status: 'ready',
    agentReady: true,
    dependsOn: [],
  }) as unknown as WorkGraphNode;

it(
  'B-516-T05: the second queue waits for the repository, with no failed job, and starts once the first job ends',
  { skip: process.platform === 'win32' },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-same-repo-'));
    const repo = join(home, 'repos', 'alpha');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        port: 4317,
        language: 'en',
        timeZone: 'Europe/Rome',
        // F-239-T02: the race is for the last place, here the only one; three at once are in jobs-per-repo.test.ts.
        codingJobsPerRepo: 1,
        codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
      }),
    );
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    try {
      let release = () => {};
      const firstRun = new Promise<void>((done) => (release = done));
      store.codingAgentRunner = (): CodingJobAgentRunner => async () => {
        await firstRun;
        return { testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0 };
      };
      store.forecastSettings().save({ queues: 2 });
      const q = store.queues();
      q.freeze(1, [S1]);
      q.freeze(2, [S2]);
      const sortieId = store.ledger.openSortie('owner', 'Queues', 'trusted');
      let late: (() => unknown) | undefined;
      let slow = true;
      const supervisor = new QueueSupervisor({
        db: store.db,
        settings: () => ({ queues: 2 }),
        nodes: async () => [node(S1), node(S2)],
        repos: () => ['alpha'],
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
        startStep: async (params) => {
          if (slow && params.queue === 1) {
            late = () => store.queueStartStep(params);
            throw new Error('nervous queue.startStep timed out after 5000 ms; outcome may be unknown.');
          }
          late?.();
          late = undefined;
          return store.queueStartStep(params);
        },
      });
      await supervisor.tick();
      for (const queue of [1, 2])
        assert.equal(store.decide(q.grants.get(queue, 1)!.approval!, 'approve', 'owner').error, undefined);
      await supervisor.tick();
      slow = false;

      const first = q.grants.running(1)!;
      assert.equal(first.step, S1);
      assert.deepEqual(q.grants.jobs(2, 1), [], 'queue 2 has no failed job');
      const waits = supervisor.status().find((s) => s.queue === 2)!;
      assert.deepEqual([waits.wait, waits.causes], ['repository alpha busy', ['repo-held']]);
      assert.notEqual(waits.state, 'stuck');

      release();
      await store.codingJobs!.settled(first.jobId);
      await supervisor.tick();
      const second = q.grants.running(2)!;
      assert.equal(second.step, S2);
      await store.codingJobs!.settled(second.jobId);
      assert.deepEqual(
        q.grants.jobs(2, 1).map((j) => j.state),
        ['ended'],
      );
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
