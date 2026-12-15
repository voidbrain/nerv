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
