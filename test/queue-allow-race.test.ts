// B-444-T04 (split from B-444-T03, review of #1980): test/queue-jobs-join.test.ts refused an approval on a loaded
// runner with 'This card is not the card queue 1 waits for'. The supervisor claims the queue grant, then makes the
// card (the Ledger writes it, so the owner can see and approve it), and only then writes the card's id on the grant.
// An approval that lands in between meets a grant with no card id yet. Held open here: the card exists and is
// approved while the supervisor's `act` has not returned. Every card names its grant (B-444-T09). Invented queue only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { approveQueueAllow, approveQueueNight } from '../src/queue-start.ts';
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
    assert.deepEqual(approveQueueAllow(stores, { ...card, grant: standing.id }, 'card-1'), {
      queue: 1,
      approved: true,
      until: null,
    });
    // The supervisor's `act` returns now: its write must not replace the card the owner approved.
    stores.grants.setStandingApproval(standing.id, 'card-1');
    const after = stores.grants.standingById(standing.id)!;
    assert.equal(after.state, 'approved');
    assert.equal(after.approval, 'card-1');
  });

  it('still refuses a card other than the one the grant waits for', () => {
    const { stores, standing } = setup();
    stores.grants.setStandingApproval(standing.id, 'card-1');
    assert.throws(
      () => approveQueueAllow(stores, { ...card, grant: standing.id }, 'card-2'),
      /not the card Q-01 waits for/,
    );
    assert.equal(stores.grants.standingById(standing.id)!.state, 'proposed');
  });

  it('still refuses a card of a queue with no grant claimed', () => {
    const { stores, standing } = setup();
    assert.throws(
      () => approveQueueAllow(stores, { ...card, queue: 2, grant: standing.id }, 'card-1'),
      /not the card Q-02 waits for/,
    );
  });
});

// B-444-T06 (follow-up of B-444-T04, #2036): the same gap for queue.allow_night, which needs `approval === approvalId`.
describe('B-444-T06 a night approval that lands before the supervisor has written the card id', () => {
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const night = (grant: string) => ({ queues: [{ queue: 1, runner: 'claude', model: 'default', until, grant }] });

  function nightSetup() {
    const queues = new QueueStore(new DatabaseSync(':memory:'));
    const stores = { grants: queues.grants, queues, count: 1 };
    const standing = queues.grants.proposeStanding(1, { runner: 'claude', model: 'default', until, steps: null });
    assert.ok(standing, 'the grant is claimed before its card is made');
    return { stores, standing };
  }

  it('approves the claimed grant and keeps the approved card as its card', () => {
    const { stores, standing } = nightSetup();
    assert.equal(stores.grants.standingById(standing.id)!.approval, null);
    assert.deepEqual(approveQueueNight(stores, night(standing.id), 'card-1'), { queues: [1], approved: true });
    // The supervisor's late card-id write, after the approval: a no-op here (it writes only while the grant is
    // proposed with no card id), so the approval above is what bound card-1.
    stores.grants.setStandingApproval(standing.id, 'card-1');
    const after = stores.grants.standingById(standing.id)!;
    assert.equal(after.state, 'approved');
    assert.equal(after.approval, 'card-1');
  });

  it('still refuses a card other than the one the grant waits for', () => {
    const { stores, standing } = nightSetup();
    stores.grants.setStandingApproval(standing.id, 'card-1');
    assert.throws(() => approveQueueNight(stores, night(standing.id), 'card-2'), /not the card any queue waits for/);
    assert.equal(stores.grants.standingById(standing.id)!.state, 'proposed');
  });

  // B-444-T08: the supervisor no longer reads a still-proposed grant under an approved card as refused; the executor
  // refuses the grant of this card that its re-check leaves out, with the reason.
  it('B-444-T08: refuses the grant of this card that the re-check leaves out (above the count)', () => {
    const queues = new QueueStore(new DatabaseSync(':memory:'));
    const stores = { grants: queues.grants, queues, count: 1 };
    const two = { queues: [] as object[] };
    for (const q of [1, 2]) {
      const s = queues.grants.proposeStanding(q, { runner: 'claude', model: 'default', until, steps: null })!;
      queues.grants.setStandingApproval(s.id, 'card-1');
      two.queues.push({ ...night(s.id).queues[0]!, queue: q });
    }
    assert.deepEqual(approveQueueNight(stores, two, 'card-1'), { queues: [1], approved: true });
    assert.equal(queues.grants.standing(1)!.state, 'approved');
    const left = queues.grants.standing(2)!;
    assert.equal(left.state, 'refused');
    assert.equal(left.reason, 'Q-02 is above the 1 that run: nothing runs.');
  });

  it('still refuses a claimed grant whose runner, model or end differ', () => {
    const { stores, standing } = nightSetup();
    const other = { queues: [{ ...night(standing.id).queues[0]!, model: 'opus' }] };
    assert.throws(() => approveQueueNight(stores, other, 'card-1'), /not the card any queue waits for/);
    assert.equal(stores.grants.standingById(standing.id)!.state, 'proposed');
  });
});
