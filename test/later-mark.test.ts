// B-585-T06: a question opened early follows its request's later mark. A question carries the exchange before it, and
// that request can get its mark once the question is open: the gate looks when a change is proposed, not when the
// question opened. All data here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposeFactsFor } from './fixtures/facts-at-night.ts';
import { Store } from '../src/store.ts';

const DUE = '2099-01-15T09:00:00Z';
const LATE = 'kaji:fixture-base:gmail.read';
const withStore = (run: (store: Store) => void) => () => {
  const store = new Store(':memory:');
  try {
    run(store);
  } finally {
    store.close();
  }
};
/** A question whose earlier exchange was still without a mark when it opened. */
function question(store: Store, earlier?: string): string {
  const id = store.ledger.openSortie('misato', 'Fixture request', 'trusted');
  store.ledger.note(id, 'misato.request', { text: 'Fixture request' });
  if (earlier) store.ledger.intake(id, `conversation:${earlier}`, 'trusted');
  return id;
}
const add = (store: Store, id: string) =>
  store.runAction(id, { tool: 'reminders.add', args: { title: 'Call Ada', due: DUE }, stage: 'production' });

test(
  'B-585-T06: a question opened early follows its request’s later mark, and so does the one after it',
  withStore((store) => {
    const first = question(store);
    const second = question(store, first);
    const third = question(store, second);
    assert.equal(add(store, third).outcome, 'grant', 'without a mark nothing asks');
    store.ledger.taintLate(first, LATE);
    for (const id of [second, third]) {
      const r = add(store, id);
      assert.equal(r.outcome, 'approval');
      assert.match(r.reason, /gmail\.read/, 'the card names the source');
    }
    assert.equal(store.runAction(third, { tool: 'reminders.list', args: {}, stage: 'production' }).outcome, 'grant');
  }),
);

test(
  'B-585-T06: a change outside NERV names the later source on its card too',
  withStore((store) => {
    store.ledger.setExternal([{ name: 'fixture.send', effect: 'write-external' }]);
    const first = question(store);
    const second = question(store, first);
    store.ledger.taintLate(first, LATE);
    const casper = { seat: 'casper', vote: 'approve', reason: 'Fixture', confidence: 1 } as const;
    const sent = store.runAction(second, { tool: 'fixture.send', args: {}, stage: 'production', casper });
    assert.equal(sent.outcome, 'approval');
    assert.match(sent.reason, /gmail\.read/);
  }),
);

test(
  'B-585-T06: clean conversations, his own data and his own server ask for no card, however long they go on',
  withStore((store) => {
    store.ledger.setExternal([{ name: 'notes.read', effect: 'read', mine: true }]);
    for (const late of [undefined, 'kaji:fixture-base:reminders.list', 'mcp:notes.read']) {
      const first = question(store);
      let last = first;
      for (let n = 0; n < 8; n++) last = question(store, last);
      if (late) store.ledger.taintLate(first, late);
      assert.equal(add(store, last).outcome, 'grant', late ?? 'clean');
    }
  }),
);

test('B-585-T06: a fact proposed at night from such a question names the later source', async () => {
  const taken = await proposeFactsFor([
    { request: 'Fixture request', source: 'early', tainted: false, outside: true },
    { request: 'Fixture request', source: 'own', tainted: false, outside: false },
  ]);
  assert.deepEqual(taken, ['conversation:early']);
});
