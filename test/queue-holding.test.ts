// B-667-T01: what a queue's batch holds for the other queues, and what a batch says when it waits on a prerequisite
// whose PR closed unmerged. The supervisor's own pass on a real queue store; fake clock, invented steps.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';

const A1 = 'alpha:F-001-T01';
const B1 = 'beta:F-002-T01';
const node = (id: string, extra: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id,
    repo: id.split(':')[0]!,
    stepId: id.split(':')[1]!,
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
    ...extra,
  }) as unknown as WorkGraphNode;

function world(nodes: WorkGraphNode[], queueCount = 2) {
  const db = new DatabaseSync(':memory:');
  const queues = new QueueStore(db);
  const settings = { queues: queueCount };
  const cards: StartBatchCard[] = [];
  const now = new Date('2030-01-08T09:00:00.000Z');
  const supervisor = new QueueSupervisor({
    db,
    settings: () => settings,
    nodes: async () => nodes,
    repos: () => ['alpha', 'beta'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async ({ args }) => {
      cards.push(args as unknown as StartBatchCard);
      return { approvalId: `ap-${cards.length}`, outcome: 'approval', reason: 'the owner decides' };
    },
    startStep: async () => ({ state: 'failed', reason: 'invented: no step starts here' }),
    now: () => now,
  });
  /** A pass, the approval of the first card, and a pass again: queue 1 looks for its next step. */
  const run = async () => {
    await supervisor.tick();
    approveStartBatch(
      { grants: queues.grants, queues, count: settings.queues },
      cards[0] as unknown as Record<string, unknown>,
      'ap-1',
    );
    await supervisor.tick();
    return supervisor.status().find((s) => s.queue === 1)!;
  };
  return { queues, run };
}

describe('B-667-T01 what a batch holds for the other queues', () => {
  it('a step in the batch of a removed queue holds no other queue', async () => {
    const w = world([node(A1, { dependsOn: [B1] }), node(B1)]);
    w.queues.freeze(1, [A1]);
    w.queues.freeze(2, [B1]);
    w.queues.remove(2);
    const st = await w.run();
    assert.equal(st.waiting.filter((x) => x.queue === 2).length, 0);
    assert.doesNotMatch(st.wait ?? '', /Q-02/);
  });

  it('a step that a queue set aside holds no other queue', async () => {
    const w = world([node(A1, { dependsOn: [B1] }), node(B1)]);
    w.queues.freeze(1, [A1]);
    w.queues.freeze(2, [B1]);
    w.queues.progress(2, B1, { state: 'skipped', note: 'invented: too big' });
    const st = await w.run();
    assert.equal(st.waiting.filter((x) => x.queue === 2).length, 0);
    assert.doesNotMatch(st.wait ?? '', /Q-02/);
  });

  it('an open step of another queue still holds it, and is still refused a second batch', async () => {
    const w = world([node(A1, { dependsOn: [B1] }), node(B1)]);
    w.queues.freeze(1, [A1]);
    w.queues.freeze(2, [B1]);
    const st = await w.run();
    assert.deepEqual(st.waiting, [{ step: A1, on: B1, queue: 2 }]);
    assert.throws(() => w.queues.freeze(3, [B1]), /is already in Q-02/);
  });
});

describe('B-667-T01 a prerequisite whose PR closed unmerged', () => {
  it('says it needs its check, and who does it', async () => {
    const closed = { number: 12, state: 'closed', ci: null };
    const w = world(
      [
        node(A1, { dependsOn: [B1] }),
        node(B1, { status: 'implemented', remainingHours: 0, prs: [closed] } as Partial<WorkGraphNode>),
      ],
      1,
    );
    w.queues.freeze(1, [A1]);
    await w.run();
    assert.match(
      w.queues.current(1)!.steps[0]!.note ?? '',
      /PR #12 closed unmerged: it needs its check, done by the owner/,
    );
  });
});
