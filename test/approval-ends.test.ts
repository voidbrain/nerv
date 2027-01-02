import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { approvalEnd } from '../src/approval-end.ts';
import { explainRecord } from '../src/why.ts';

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

const LATER = () => new Date(Date.now() + 86_400_000);

test('F-256-T76: an approved action that had not run when its time passed is withdrawn; before that it has no end', () => {
  const store = new Store(':memory:');
  try {
    const { approvalId } = ask(store, 9);
    store.ledger.decide(approvalId, 'approve', 'api');
    assert.equal(approvalEnd(store.db, approvalId), null);
    const end = approvalEnd(store.db, approvalId, LATER());
    assert.equal(end?.end, 'withdrawn');
    assert.match(end?.reason ?? '', /time/);
  } finally {
    store.close();
  }
});

test('F-256-T76: one taken back after a stop is withdrawn with the words the owner got; an unknown outcome says so', () => {
  const store = new Store(':memory:');
  try {
    const back = ask(store, 10);
    store.ledger.decide(back.approvalId, 'approve', 'api');
    store.closeUnrunApprovals();
    const end = approvalEnd(store.db, back.approvalId);
    assert.equal(end?.end, 'withdrawn');
    assert.match(end?.reason ?? '', /took your approval back|ha ritirato la tua approvazione/);

    const unsure = ask(store, 11);
    const { grantId } = store.ledger.decide(unsure.approvalId, 'approve', 'api');
    store.ledger.authorize(grantId!, 'reminders.add', proposal(11).args);
    store.ledger.finished(unsure.sortie, unsure.actionId, 'reminders.add', { error: 'No answer.', unknown: true });
    assert.deepEqual(approvalEnd(store.db, unsure.approvalId), { end: 'failed', reason: 'No answer.', unknown: true });
  } finally {
    store.close();
  }
});

test('F-256-T76: a no after the approval is the owner’s own end, and a dropped line leaves no refusal of a start', () => {
  const store = new Store(':memory:');
  try {
    const no = ask(store, 12);
    store.ledger.decide(no.approvalId, 'approve', 'api');
    assert.equal(store.ledger.withdraw(no.approvalId, 'reject', 'api'), true);
    assert.equal(approvalEnd(store.db, no.approvalId), null);
    const line = ask(store, 13);
    store.ledger.decide(line.approvalId, 'approve', 'api');
    store.ledger.waitInLine(line.actionId, 60_000);
    store.ledger.dropFromLine(line.actionId);
    assert.equal(store.db.prepare("SELECT count(*) AS n FROM events WHERE kind='grant.denied'").get()!.n, 0);
  } finally {
    store.close();
  }
});

test('F-256-T76: the owner reads the end where he reads his requests: the list, the request and the answer to why', () => {
  const store = new Store(':memory:');
  try {
    const taken = ask(store, 14);
    store.ledger.decide(taken.approvalId, 'approve', 'api');
    store.ledger.revokeUnrun(taken.actionId);
    const row = store.sorties(5).find((s) => s.id === taken.sortie)!;
    assert.match(row.why, /You approved reminders\.add, but it did not run: it was taken back before it ran\./);
    assert.equal(store.sortie(taken.sortie)!.detail[0]!.status, 'stood-down');
    const found = store.ledger.explain(taken.sortie.slice(0, 8));
    assert.equal(found.found, 'one');
    assert.match(explainRecord(found, taken.sortie, 'en', 'UTC'), /It did not run: it was taken back before it ran\./);
    assert.match(explainRecord(found, taken.sortie, 'it', 'UTC'), /Non è partita: è stata ritirata prima di partire\./);

    const waits = ask(store, 15);
    store.ledger.decide(waits.approvalId, 'approve', 'api');
    assert.match(store.sorties(5).find((s) => s.id === waits.sortie)!.why, /it is running/);
  } finally {
    store.close();
  }
});
