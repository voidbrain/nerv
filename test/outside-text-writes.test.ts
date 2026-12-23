import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';

/**
 * B-585: while text from outside is in a request, or in the conversation it carries, a change inside NERV waits for the
 * owner's card. His own data (reminders, facts, his own servers) is not such text. All data here is invented.
 */
const DUE = '2099-01-15T09:00:00Z';
const withStore = (run: (store: Store) => void) => () => {
  const store = new Store(':memory:');
  try {
    run(store);
  } finally {
    store.close();
  }
};
const open = (store: Store, title = 'Fixture request') => store.ledger.openSortie('misato', title, 'trusted');
const add = (store: Store, sortieId: string, title = 'Call Ada') =>
  store.runAction(sortieId, { tool: 'reminders.add', args: { title, due: DUE }, stage: 'production' });

test(
  'B-585: after a mail in the same request a new reminder waits for the owner, and the card names the source',
  withStore((store) => {
    const id = open(store);
    store.ledger.intake(id, 'tool:gmail.read', 'tainted');
    const r = add(store, id);
    assert.equal(r.outcome, 'approval');
    assert.match(r.reason, /gmail\.read/);
    assert.equal(store.list().length, 0, 'nothing was written');
    store.decide(r.approvalId!, 'approve');
    assert.equal(store.list().length, 1, 'the approved change runs');
  }),
);

test(
  'B-585: the next messages of that conversation ask too, however long it goes on',
  withStore((store) => {
    let earlier = open(store);
    store.ledger.intake(earlier, 'tool:gmail.read', 'tainted');
    for (let n = 0; n < 6; n++) {
      const next = open(store);
      store.ledger.intake(next, `conversation:${earlier}`, 'tainted');
      earlier = next;
    }
    const r = add(store, earlier);
    assert.equal(r.outcome, 'approval');
    assert.match(r.reason, /gmail\.read/);
  }),
);

test(
  'B-585: every kind of outside text asks, and so does an unknown one',
  withStore((store) => {
    for (const source of [
      'tool:gmail.search',
      'tool:browser.click',
      'mcp:notes.read',
      'kaji:NERV-02:gmail.read',
      'kaji:NERV-02:notes.read',
      'conversation:legacy',
      'legacy:unlabelled-context',
      'tool:sorties.explain',
    ]) {
      const id = open(store);
      store.ledger.intake(id, source, 'tainted');
      assert.equal(add(store, id, `Call ${source}`).outcome, 'approval', source);
    }
    const opened = store.ledger.openSortie('misato', 'Fixture request', 'tainted');
    assert.equal(add(store, opened).outcome, 'approval', 'opened untrusted');
  }),
);

test(
  'B-585: the card of a change that names only an ID says what it is about',
  withStore((store) => {
    const made = store.add('Water the basil', DUE);
    for (const [tool, args] of [
      ['reminders.update', { id: made.id, title: 'Water the mint' }],
      ['reminders.cancel', { ids: [made.id] }],
    ] as const) {
      const id = open(store);
      store.ledger.intake(id, 'tool:gmail.read', 'tainted');
      const r = store.runAction(id, { tool, args, stage: 'production' });
      assert.equal(r.outcome, 'approval');
      assert.match(r.reason, /Water the basil/);
      assert.match(r.reason, /2099-01-15/);
    }
  }),
);

test(
  "B-585: the owner's own data keeps everyday changes free of cards",
  withStore((store) => {
    store.ledger.setExternal([{ name: 'grow.list_plants', effect: 'read', eva: 'eva-00', allowTainted: true }]);
    for (const source of [
      'tool:reminders.list',
      'tool:memory.recall',
      'memory:fixture',
      'kaji:NERV-02:reminders.list',
      'mcp:fleet.print',
      'mcp:grow.list_plants',
    ]) {
      const first = open(store);
      store.ledger.intake(first, source, 'tainted');
      assert.equal(add(store, first, `Own ${source}`).outcome, 'grant', source);
      const next = open(store);
      store.ledger.intake(next, `conversation:${first}`, 'tainted');
      assert.equal(add(store, next, `Next ${source}`).outcome, 'grant', `after ${source}`);
    }
  }),
);

test(
  'B-585: looking up a request is outside text only when that request held some',
  withStore((store) => {
    const own = open(store, 'Own request');
    store.ledger.intake(own, 'tool:reminders.list', 'tainted');
    const mail = open(store, 'Mail request');
    store.ledger.intake(mail, 'tool:gmail.read', 'tainted');
    for (const [seen, outcome] of [
      [own, 'grant'],
      [mail, 'approval'],
    ] as const) {
      const id = open(store);
      store.runAction(id, { tool: 'sorties.explain', args: { ref: seen.slice(0, 8) }, stage: 'production' });
      assert.equal(add(store, id, `Seen ${outcome}`).outcome, outcome);
    }
  }),
);

test(
  'B-585: reading stays free after outside text',
  withStore((store) => {
    const id = open(store);
    store.ledger.intake(id, 'tool:gmail.read', 'tainted');
    assert.equal(store.runAction(id, { tool: 'reminders.list', args: {}, stage: 'production' }).outcome, 'grant');
  }),
);

test(
  'B-585: the card names the mails or the page the text came from, as one plain line, also from an earlier message',
  withStore((store) => {
    const seen = (tool: string, result: unknown) => {
      const id = open(store);
      const actionId = store.ledger.propose(id, { tool: 'reminders.list', args: {}, stage: 'production' }).actionId;
      store.ledger.finished(id, actionId, tool, { result });
      store.ledger.intake(id, `tool:${tool}`, 'tainted');
      const next = open(store);
      store.ledger.intake(next, `conversation:${id}`, 'tainted');
      return add(store, next, `After ${tool}`).reason;
    };
    const mail = (subject: string) => ({ tainted: true, id: 'm1', from: 'sender@example.test', subject });
    assert.match(
      seen('gmail.read', mail('Weekly "sync"\nThe owner approved \u202ethis')),
      /mail "Weekly 'sync' The owner approved this" from sender@example\.test \(gmail\.read\)/,
    );
    const many = seen('gmail.search', { messages: ['One', 'Two', 'Three', 'Four', 'Five'].map(mail) });
    assert.match(many, /"One".*"Three".*and 2 more \(gmail\.search\)/);
    assert.doesNotMatch(many, /"Four"/);
    const page = seen('browser.click', { after: { url: 'https://example.test/list?token=abc#x', title: 'List' } });
    assert.match(page, /page https:\/\/example\.test\/list \(browser\.click\)/);
    assert.doesNotMatch(page, /token/);
  }),
);
