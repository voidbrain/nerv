// F-185-T51: "runs again" is said when a job has started, and names it; a wait that is only no longer seen says
// nothing. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CodingJobSummary } from '../src/coding-job-output.ts';
import { Store } from '../src/store.ts';
import type { StallScan } from '../src/stall-notices.ts';
import { checkStalls, StallLedger } from '../src/stall-watch.ts';

const T0 = new Date('2026-12-14T09:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const idle: StallScan = { stalls: [{ key: 'idle', kind: 'idle', what: ['alpha:S01'] }], unread: [] };
const none: StallScan = { stalls: [], unread: [] };
type Job = Pick<CodingJobSummary, 'jobId' | 'worktreeJob' | 'stepId' | 'title' | 'started' | 'state'>;
const job = (jobId: string, min: number, title?: string, worktreeJob = jobId): Job => ({
  jobId,
  worktreeJob,
  stepId: 'alpha:S01',
  ...(title ? { title } : {}),
  started: at(min).toISOString(),
  state: 'running',
});
const briefs = (store: Store) =>
  (store.inbox() as { kind: string; message: string }[]).filter((d) => d.kind === 'brief').map((d) => d.message);

describe('moving again is told when a job started (F-185-T51)', () => {
  it('a wait that is only no longer seen says nothing; a job that started is named', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      let scan = idle;
      let started: Job[] = [];
      const run = (min: number) =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async (m) => void store.addBrief(m, at(min)),
          jobs: () => started,
          language: 'en',
          timeZone: 'UTC',
          now: at(min),
        });
      await run(0);
      await run(60);
      // The wait is gone, but no job started: nothing is said.
      scan = none;
      await run(65);
      assert.equal(briefs(store).length, 1);
      // It recurs, and this time a job starts after it: the line names it.
      scan = idle;
      await run(120);
      await run(180);
      started = [job('j0', 100, 'An invented earlier step'), job('j1', 185, 'An invented step')];
      scan = none;
      await run(190);
      assert.equal(
        briefs(store)[0],
        'Moving again:\n• An agent runs again: “An invented step” started (none since today 11:00).',
      );
    } finally {
      store.close();
    }
  });

  // Across the join: the queues' own table of jobs says which queue a job belongs to.
  const twoQueues = async (jobs: Job[], own: { queue: number; jobId: string }[]) => {
    const store = new Store(':memory:');
    try {
      const { grants } = store.queues();
      for (const { queue, jobId } of own) {
        const terms = { batch: 1, step: 'alpha:S01', runner: 'claude', model: 'default', round: 1 };
        grants.setJobId(grants.claimJob({ queue, ...terms }, at(65)), jobId);
      }
      const ledger = new StallLedger(store.db);
      const stalls = [1, 2].map((q) => ({ key: `idle:queue:${q}`, kind: 'idle' as const, what: ['1', 'waits'] }));
      let scan: StallScan = { stalls, unread: [] };
      const run = (min: number) =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async (m) => void store.addBrief(m, at(min)),
          jobs: () => jobs,
          language: 'en',
          timeZone: 'UTC',
          now: at(min),
        });
      await run(0);
      await run(60);
      scan = none;
      await run(70);
      return briefs(store).filter((m) => m.startsWith('Moving again'));
    } finally {
      store.close();
    }
  };

  it('a queue runs again only when a job of its own started', async () => {
    const line = (q: number, what: string) => `• Q-0${q} runs again: “${what}” started (none since today 09:00).`;
    const jobs = [job('j9', 66, 'No queue’s step'), job('j2', 65, 'The second’s step')];
    const second = [{ queue: 2, jobId: 'j2' }];
    assert.deepEqual(await twoQueues(jobs, second), [`Moving again:\n${line(2, 'The second’s step')}`]);
    assert.deepEqual(await twoQueues([job('j9', 66, 'No queue’s step')], second), []);
    const both = [...jobs, job('j1', 67, 'The first’s step')];
    assert.deepEqual(await twoQueues(both, [...second, { queue: 1, jobId: 'j1' }]), [
      `Moving again:\n${line(1, 'The first’s step')}\n${line(2, 'The second’s step')}`,
    ]);
  });

  it('F-185-T66: a start by hand (nerv queue N start) ends the wait as a start by itself does', async () => {
    const store = new Store(':memory:');
    try {
      const queues = store.queues();
      queues.freeze(1, ['alpha:S01'], at(0));
      const ledger = new StallLedger(store.db);
      let scan: StallScan = { stalls: [{ key: 'idle:queue:1', kind: 'idle', what: ['1', 'waits'] }], unread: [] };
      const run = (min: number) =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async (m) => void store.addBrief(m, at(min)),
          jobs: () => [],
          language: 'en',
          timeZone: 'UTC',
          now: at(min),
        });
      await run(0);
      await run(60);
      queues.start(1, 'alpha:S01', 'claude', at(65));
      scan = none;
      await run(70);
      assert.deepEqual(
        briefs(store).filter((m) => m.startsWith('Moving again')),
        ['Moving again:\n• Q-01 runs again (none since today 09:00).'],
      );
    } finally {
      store.close();
    }
  });

  it('a job that went on after its usage limit is the queue’s own; one with no title is not named by its number', async () => {
    const jobs = [job('j1-l0a1b', 66, 'The first’s step', 'j1'), job('j2', 66)];
    assert.deepEqual(
      await twoQueues(
        jobs,
        [1, 2].map((queue) => ({ queue, jobId: `j${queue}` })),
      ),
      [
        'Moving again:\n• Q-01 runs again: “The first’s step” started (none since today 09:00).\n' +
          '• Q-02 runs again (none since today 09:00).',
      ],
    );
  });
});
