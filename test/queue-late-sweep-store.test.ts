// B-482: the late sweep's verdicts as the store keeps them; an unknown verdict is refused. Invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueStore, type LateVerdict } from '../src/queue-store.ts';

describe('B-482 late sweep verdicts in the store', () => {
  it('refuses a verdict that is not close, owner or wait, and keeps nothing of that call', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const now = new Date('2030-01-08T10:00:00Z');
    assert.throws(
      () =>
        q.recordLate(
          [
            { step: 'alpha:F-001-T01', pr: 7, verdict: 'close', reason: 'merged' },
            { step: 'alpha:F-001-T02', pr: 8, verdict: 'maybe' as LateVerdict, reason: 'invented' },
          ],
          now,
        ),
      /a late verdict is close, owner or wait/,
    );
    assert.deepEqual(q.lateSweeps(), []);
  });

  it('a new verdict replaces the last and keeps when the owner was told', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const now = new Date('2030-01-08T10:00:00Z');
    q.recordLate([{ step: 'alpha:F-001-T01', pr: 7, verdict: 'owner', reason: 'category hardware' }], now);
    q.markLateSaid(['alpha:F-001-T01'], now);
    q.recordLate([{ step: 'alpha:F-001-T01', pr: 7, verdict: 'owner', reason: 'category hardware, again' }], now);
    const [row] = q.lateSweeps();
    assert.equal(row!.reason, 'category hardware, again');
    assert.equal(row!.said, now.toISOString());
  });
});
