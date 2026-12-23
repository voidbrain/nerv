// F-240-T02 (docs/decisions/verify-job.md): after each landed train the supervisor starts one verify job for that
// train's steps. Across the join: lander rows → supervisor → queue store's steps → the verify job. Invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';

const A = 'alpha:F-001-T01';
const B = 'alpha:F-001-T02';
const C = 'alpha:F-001-T03';

interface Landing {
  id: number;
  repo: string;
  pr: number;
  state: string;
}

function world() {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  const now = new Date('2030-01-08T10:00:00Z');
  const landings: Landing[] = [];
  const started: { repo: string; steps: string[] }[] = [];
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues: 1 }),
    nodes: async () => [],
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async () => ({ approvalId: 'ap-1', outcome: 'approval', reason: 'invented' }),
    startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
    landings: () => landings,
    startVerify: async (job: { repo: string; steps: string[] }) => {
      started.push(job);
    },
    now: () => now,
  } as ConstructorParameters<typeof QueueSupervisor>[0]);
  q.freeze(1, [A, B, C], now);
  q.progress(1, A, { state: 'done', pr: 7 }, now);
  q.progress(1, B, { state: 'done', pr: 8 }, now);
  q.progress(1, C, { state: 'done', pr: 9 }, now);
  return { supervisor, landings, started };
}

describe('F-240-T02 a landed train starts one verify job for its steps', () => {
  it('two PRs merged in one train give one job naming both steps, and the next pass starts no second', async () => {
    const w = world();
    w.landings.push(
      { id: 1, repo: 'alpha', pr: 7, state: 'merged' },
      { id: 2, repo: 'alpha', pr: 8, state: 'merged' },
      { id: 3, repo: 'alpha', pr: 9, state: 'failed' },
    );
    await w.supervisor.tick();
    assert.deepEqual(w.started, [{ repo: 'alpha', steps: [A, B] }]);
    await w.supervisor.tick();
    assert.equal(w.started.length, 1, 'a landing is verified once');
  });

  it('a train that landed nothing starts no job', async () => {
    const w = world();
    w.landings.push({ id: 1, repo: 'alpha', pr: 7, state: 'waiting' });
    await w.supervisor.tick();
    assert.deepEqual(w.started, []);
  });
});
