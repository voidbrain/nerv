// B-441-T09: POST /api/queues/N/next on a batch that is already open answers at once from the store, without reading
// the live index (which can hang for about 30 s while the service itself freezes the batch). Invented data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueStore } from '../src/queue-store.ts';
import type { ProcessClient } from '../src/process-client.ts';
import { readQueueNext } from '../src/runtime-tools.ts';

const at = new Date('2030-01-07T09:00:00Z');

describe('B-441-T09 next on an already open batch', () => {
  it('answers "nothing to freeze" without touching the live index', async () => {
    const queues = new QueueStore(new DatabaseSync(':memory:'));
    queues.freeze(1, ['alpha:F-001-T01'], at);
    let reads = 0;
    const toolsProcess = () => {
      reads++;
      // A live index that never answers: the call must not wait on it.
      return { call: () => new Promise(() => {}) } as unknown as ProcessClient;
    };
    const answer = await Promise.race([
      readQueueNext({ toolsProcess }, queues, 1),
      new Promise<'hung'>((done) => setTimeout(() => done('hung'), 1000).unref()),
    ]);
    assert.notEqual(answer, 'hung', 'the route waited on the live index');
    assert.match((answer as { note: string }).note, /batch 1 is open: nothing to freeze/);
    assert.equal(reads, 0);
  });
});
