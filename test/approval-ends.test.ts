import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { approvalEnd } from '../src/unrun-approval.ts';

const proposal = (n: number) => ({
  tool: 'reminders.add',
  args: { title: `Neutral fixture ${n}`, due: '2099-01-01T00:00:00Z' },
  stage: 'prototype' as const,
});
const ask = (store: Store, n: number): { sortie: string; approvalId: string; actionId: string } => {
  const sortie = store.ledger.openSortie('owner', `Neutral approval ${n}`, 'trusted');
  const approvalId = store.runAction(sortie, proposal(n)).approvalId!;
  const { action_id } = store.db.prepare('SELECT action_id FROM approvals WHERE id=?').get(approvalId) as {
    action_id: string;
  };
  return { sortie, approvalId, actionId: action_id };
};

test('F-256-T76: each approval of a list ends in done, failed with the reason, or withdrawn with the reason', () => {
  const store = new Store(':memory:');
  try {
    const ids: Record<string, string> = {};
    // done: approved and ran
    ids.done = ask(store, 1).approvalId;
    store.decide(ids.done, 'approve', 'api');
    // failed: approved, then the action reported an error
    const failed = ask(store, 2);
    ids.failed = failed.approvalId;
    store.ledger.decide(failed.approvalId, 'approve', 'api');
    store.ledger.finished(failed.sortie, failed.actionId, 'reminders.add', { error: 'Fixture failure.' });
    // withdrawn: nobody answered in its time
    const expired = ask(store, 3);
    ids.expired = expired.approvalId;
    store.expire(new Date(Date.now() + 365 * 86_400_000));
    // withdrawn: taken back before it ran
    const unrun = ask(store, 4);
    ids.unrun = unrun.approvalId;
    store.ledger.decide(unrun.approvalId, 'approve', 'api');
    store.ledger.revokeUnrun(unrun.actionId);
    // withdrawn: dropped from the line
    const line = ask(store, 5);
    ids.line = line.approvalId;
    store.ledger.decide(line.approvalId, 'approve', 'api');
    store.ledger.waitInLine(line.actionId, 60_000);
    store.ledger.dropFromLine(line.actionId);
    // withdrawn: the request was stopped by the spear
    const speared = ask(store, 6);
    ids.speared = speared.approvalId;
    store.ledger.spear(speared.sortie, 'Fixture stop.');

    const ends = Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, approvalEnd(store.db, id)]));
    assert.equal(ends.done?.end, 'done');
    assert.equal(ends.failed?.end, 'failed');
    assert.match(ends.failed?.reason ?? '', /Fixture failure/);
    for (const name of ['expired', 'unrun', 'line', 'speared']) {
      assert.equal(ends[name]?.end, 'withdrawn', name);
      assert.ok(ends[name]?.reason, `${name} says why`);
    }
    assert.match(ends.expired?.reason ?? '', /time/);
  } finally {
    store.close();
  }
});

test('F-256-T76: an approval still waiting for its answer has no end yet; the owner’s no is his own end', () => {
  const store = new Store(':memory:');
  try {
    const waiting = ask(store, 7);
    assert.equal(approvalEnd(store.db, waiting.approvalId), null);
    const no = ask(store, 8);
    store.decide(no.approvalId, 'reject', 'api');
    assert.equal(approvalEnd(store.db, no.approvalId), null);
  } finally {
    store.close();
  }
});
