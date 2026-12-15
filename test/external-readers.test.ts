// B-163-T03: every built-in tool that reads data from outside (mail, browser pages, screen text) is marked in the tool
// registry, and its result taints the sortie, so a new reader cannot skip the taint. Committed failing first: the
// registry had no outside-reader mark; B-163-T04 added the mark and took the `todo` off, the test otherwise unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtinTools } from '../src/executors.ts';
import { Store } from '../src/store.ts';

/** The built-in tools whose result carries outside data: mail (a sent message's read-back too), page and screen text. */
// B-163-T04 review (requirement changed deliberately): desktop.record joins, its result names the front window, whose
// title can be a page title or a mail subject.
const OUTSIDE_READERS = [
  'browser.click',
  'desktop.record',
  'desktop.replay',
  'gmail.read',
  'gmail.search',
  'gmail.send',
];

test('every built-in tool that reads outside data is marked and taints its sortie', () => {
  const marked = builtinTools
    .filter((t) => (t as { outside?: true }).outside === true)
    .map((t) => t.name)
    .sort();
  assert.deepEqual(marked, OUTSIDE_READERS, 'the registry marks exactly the outside readers');
  const store = new Store(':memory:');
  try {
    const sorties = (
      store as unknown as {
        sortiesController: {
          ran: (s: string, a: string, t: string, o: { result: unknown }, t0: number, d: boolean) => unknown;
        };
      }
    ).sortiesController;
    for (const name of marked) {
      const sortie = store.ledger.openSortie('misato', 'Fixture read', 'trusted');
      try {
        sorties.ran(sortie, 'fixture-action', name, { result: { tainted: true } }, performance.now(), false);
      } catch {
        // the fixture action is not in the ledger; the taint is taken before the action is closed
      }
      assert.equal(store.ledger.trust(sortie), 'tainted', `${name}: its result taints the sortie`);
    }
  } finally {
    store.close();
  }
});

// B-413-T01: kaji.run's own result is a receipt, but another base's answer to it reaches this sortie later (B-094, the
// planner's reply) as text. An outside reader run there (mail, page, screen; reminders and recalled memory, which this
// base taints by content) carries outside text here too, so the late answer taints the sortie as an MCP one does
// (F-021-T04); a built-in tool that reads nothing from outside leaves it trusted. Committed failing first: only
// another base's MCP tools tainted.
test('another base answering kaji.run with an outside reader taints the sortie; a plain built-in does not', () => {
  const store = new Store(':memory:');
  try {
    const answer = (tool: string) => {
      const sortie = store.ledger.openSortie('misato', 'Fixture remote read', 'trusted');
      const q = store.queueRemote(sortie, 'NERV-02', tool, {});
      store.outboxDone(q.id, { outcome: 'grant', result: {} }, { base: 'NERV-02', text: 'Tabgha ran ' + tool + '.' });
      return store.ledger.trust(sortie);
    };
    for (const tool of [...OUTSIDE_READERS, 'reminders.list', 'memory.recall'])
      assert.equal(answer(tool), 'tainted', `${tool} answered by another base taints the sortie`);
    assert.equal(answer('lists.add_items'), 'trusted', 'a built-in that reads nothing from outside');
    assert.equal(answer('notes.read_note'), 'tainted', 'an MCP tool there, as before (F-021-T04)');
  } finally {
    store.close();
  }
});
