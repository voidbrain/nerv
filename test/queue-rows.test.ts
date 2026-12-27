// F-221-T03: the Timeline's queue rows, pure part: which queues have one, each one's state from the stored control and
// the queue's health, and which buttons it has. What NERV did not read is unknown, never a guess. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { QueueHealth } from '../src/queue-idle.ts';
import { allHeld, controlRows, shownQueues } from '../src/queue-rows.ts';

const health = (queue: number, over: Partial<QueueHealth> = {}): [number, QueueHealth] => [
  queue,
  { queue, state: 'working', batch: 1, wait: null, causes: [], noEnd: null, since: null, action: null, ...over },
];
const night = { queue: 7, runner: 'claude', model: 'default', from: '23:00', to: '06:00', batch: null, drafts: [] };

describe('F-221-T03 queue rows', () => {
  it('has a row for each saved queue, each night queue and each queue above the number that still works', () => {
    const above = new Map([
      health(4),
      health(5, { state: 'waiting' }),
      health(6, { state: 'waiting', noEnd: 'drain' }),
    ]);
    assert.deepEqual(shownQueues({}, null, null), [1]);
    assert.deepEqual(shownQueues({ queues: 2, nights: [night] } as never, null, null), [1, 2, 7]);
    assert.deepEqual(shownQueues({ queues: 2 }, above, []), [1, 2, 4, 6]);
  });

  it('says each state from the control first, then the health', () => {
    const rows = controlRows(
      { queues: 6 },
      [
        { queue: 2, control: 'paused' },
        { queue: 3, control: 'stopped' },
      ],
      new Map([
        health(1),
        health(2),
        health(3),
        health(4, { state: 'waiting', wait: 'waits for alpha', action: 'starts once it is done' }),
        health(5, { state: 'idle', since: '2030-01-01T10:00:00Z', wait: 'full disk' }),
        health(6, { state: 'waiting', batch: null, wait: 'no batch frozen' }),
      ]),
    );
    assert.deepEqual(
      rows.map((r) => [r.state, r.ending, r.why, r.hold, r.stop]),
      [
        ['working', false, null, 'pause', true],
        ['paused', true, null, 'resume', true],
        ['stopped', true, null, 'resume', false],
        ['waiting', false, 'waits for alpha · starts once it is done', 'pause', true],
        ['stuck', false, 'full disk', 'pause', true],
        ['idle', false, 'no batch frozen', 'pause', true],
      ],
    );
    assert.equal(rows[4]!.since, '2030-01-01T10:00:00Z');
  });

  it('knows nothing of what was not read: no control read, no button; no health read, an unknown state', () => {
    const unread = controlRows({ queues: 1 }, null, new Map([health(1)]))[0]!;
    assert.deepEqual([unread.state, unread.hold, unread.stop], ['unknown', null, false]);
    const [paused, on] = controlRows({ queues: 2 }, [{ queue: 1, control: 'paused' }], null);
    assert.deepEqual([paused!.state, paused!.hold], ['paused', 'resume']);
    assert.deepEqual([on!.state, on!.hold], ['unknown', 'pause']);
  });

  it('does not repeat a Pause the owner has taken back while the health still says it', () => {
    const [row] = controlRows({ queues: 1 }, [], new Map([health(1, { state: 'paused', wait: 'paused' })]));
    assert.deepEqual([row!.state, row!.why], ['unknown', null]);
  });

  it('a queue above the number has Stop, and Resume once held, but no Pause', () => {
    const above = new Map([health(3)]);
    const row = (control: 'paused' | null) =>
      controlRows({ queues: 1 }, control ? [{ queue: 3, control }] : [], above).at(-1)!;
    assert.deepEqual([row(null).queue, row(null).hold, row(null).stop], [3, null, true]);
    assert.deepEqual([row('paused').hold, row('paused').stop], ['resume', true]);
  });

  it('F-185-T43: a removed queue has no row and does not count as held; one only stopped has its row', () => {
    const saved = { queues: 3, nights: [night] } as never;
    const removed = (queue: number) => ({ queue, control: 'stopped' as const, removed: true as const });
    const controls = [removed(2), { queue: 3, control: 'stopped' as const }, removed(4), removed(7)];
    const above = new Map([health(4, { state: 'stopped', noEnd: 'drain' })]);
    assert.deepEqual(shownQueues(saved, above, controls), [1, 3]);
    assert.deepEqual(
      controlRows(saved, controls, above).map((r) => [r.queue, r.state]),
      [
        [1, 'unknown'],
        [3, 'stopped'],
      ],
    );
    const left = [removed(2)];
    assert.equal(allHeld(shownQueues({ queues: 2 }, null, left), left), 'none');
  });

  it('Pause all becomes Resume all once every queue shown is held', () => {
    const held = (queue: number) => ({ queue, control: 'paused' as const });
    assert.equal(allHeld([1, 2], [held(1)]), 'some');
    assert.equal(allHeld([1, 2], [held(1), held(2), held(3)]), 'all');
    assert.equal(allHeld([1, 2], [held(3)]), 'none');
  });
});
