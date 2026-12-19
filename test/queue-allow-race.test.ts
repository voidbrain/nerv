// B-444-T04 (split from B-444-T03, review of #1980): test/queue-jobs-join.test.ts refused an approval on a loaded
// runner with 'This card is not the card queue 1 waits for'. The supervisor claims the queue grant, then makes the
// card (the Ledger writes it, so the owner can see and approve it), and only then writes the card's id on the grant.
// An approval that lands in between meets a grant with no card id yet. Held open here: the card exists and is
// approved while the supervisor's `act` has not returned. Invented queue only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { approveQueueAllow } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';

const card = { queue: 1, runner: 'claude', model: 'default' };

function setup() {
  const queues = new QueueStore(new DatabaseSync(':memory:'));
  const stores = { grants: queues.grants, queues, count: 1 };
  const standing = queues.grants.proposeStanding(1, { runner: 'claude', model: 'default', until: null, steps: null });
  assert.ok(standing, 'the grant is claimed before its card is made');
  return { stores, standing };
}

describe('B-444-T04 an approval that lands before the supervisor has written the card id', () => {
  it('approves the grant claimed for that queue and keeps the approved card as its card', () => {
    const { stores, standing } = setup();
    // The card is in the Ledger and approved; the supervisor's `act` has not returned, so no card id is on the grant.
    assert.equal(stores.grants.standingById(standing.id)!.approval, null);
    assert.deepEqual(approveQueueAllow(stores, card, 'card-1'), { queue: 1, approved: true, until: null });
    // The supervisor's `act` returns now: its write must not replace the card the owner approved.
    stores.grants.setStandingApproval(standing.id, 'card-1');
    const after = stores.grants.standingById(standing.id)!;
    assert.equal(after.state, 'approved');
    assert.equal(after.approval, 'card-1');
  });

  it('still refuses a card other than the one the grant waits for', () => {
    const { stores, standing } = setup();
    stores.grants.setStandingApproval(standing.id, 'card-1');
    assert.throws(() => approveQueueAllow(stores, card, 'card-2'), /not the card Q-01 waits for/);
    assert.equal(stores.grants.standingById(standing.id)!.state, 'proposed');
  });

  it('still refuses a card of a queue with no grant claimed', () => {
    const { stores } = setup();
    assert.throws(
      () => approveQueueAllow(stores, { ...card, queue: 2 }, 'card-1'),
      /not the card Q-02 waits for/,
    );
  });
});
