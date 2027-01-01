// F-185-T69: a step whose task says "worker": "session" is never frozen into a batch nor started by a queue, and a
// step without the field goes as before. (Kept apart from queue-supervisor.test.ts, whose size may only get shorter.)
// Invented steps.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agentCanStart, type WorkGraphNode } from '../src/live-index.ts';
import { freezeBatch, nextInQueue } from '../src/queues.ts';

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
    agentReady: true,
    ...extra,
  }) as unknown as WorkGraphNode;

const SESSION = 'alpha:F-001-T01';
const QUEUE = 'alpha:F-001-T02';

describe('F-185-T69 a step for a session is left out of a queue', () => {
  const forSession = node(SESSION, { worker: 'session' });
  const forQueue = node(QUEUE);

  it('a batch takes the step for a queue and never freezes the step for a session', () => {
    assert.deepEqual(freezeBatch([forSession, forQueue], { taken: new Set() }), [QUEUE]);
  });

  it('a frozen step for a session is never the next one; a step without the field starts as before', () => {
    const next = nextInQueue(1, [forSession, forQueue], { batches: new Map([[1, [SESSION, QUEUE]]]) });
    assert.equal(next.step, QUEUE);
    assert.deepEqual(next.skipped, [{ step: SESSION, kind: 'not-ready' }]);
    assert.equal(nextInQueue(1, [forQueue], { batches: new Map([[1, [QUEUE]]]) }).step, QUEUE);
  });

  it('the step is not ready whatever the index says of it', () => {
    assert.equal(agentCanStart(forSession), false);
    assert.equal(agentCanStart(forQueue), true);
  });
});
