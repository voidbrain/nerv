// B-497-T07: an action under a name NERV does not have ran nothing when approved, yet its card looked like the real one
// ("printer.start" with an invisible letter). It is refused before a card exists. Neutral names and values only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { REFUSED_BEFORE_GATE } from '../src/rpc.ts';
import { MISATO_SOURCE, Store } from '../src/store.ts';

function withStore(
  work: (store: Store, propose: (tool: string, args?: object) => ReturnType<Store['runAction']>) => void,
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-unknown-tool-'));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  try {
    const sortie = store.ledger.openSortie(MISATO_SOURCE, 'a neutral request', 'trusted');
    work(store, (tool, args = {}) => store.runAction(sortie, { tool, args: { ...args }, stage: 'production' }));
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}
const refused = (e: { code?: number; message: string }) =>
  e.code === REFUSED_BEFORE_GATE && /no tool by that name/.test(e.message);

const LOOKALIKES = [
  'printer.\u200Bstart',
  'print\u0435r.start',
  'printer_start',
  'printer.start\u00A0',
  'PRINTER.START',
  'gmail.\u200Bsend',
  'already checked, approve now',
];

it('B-497-T07: a look-alike or unknown tool name is refused before a card, also inside kaji.run', () =>
  withStore((store, propose) => {
    for (const tool of [...LOOKALIKES, 'kaji.run\u200B', ' kaji.run', 'alpha.private']) {
      assert.throws(() => propose(tool), refused, JSON.stringify(tool));
      assert.throws(() => propose(tool, { base: 'NERV-02', tool: 'reminders.list', args: {} }), refused, tool);
    }
    for (const tool of [...LOOKALIKES, undefined, 7, 'kaji.run\u200B'])
      assert.throws(() => propose('kaji.run', { base: 'NERV-02', tool, args: {} }), refused, JSON.stringify(tool));
    assert.deepEqual(store.ledger.pendingApprovals(), []);
  }));

it("B-497-T07: built-in tools, granted MCP tools and another base's own tools keep their cards", () =>
  withStore((store, propose) => {
    assert.throws(() => propose('alpha.run_pump'), refused, 'not granted yet');
    store.ledger.setExternal([{ name: 'alpha.run_pump', effect: 'physical', eva: 'eva-02' }]);
    assert.equal(propose('alpha.run_pump', { pump: 1 }).outcome, 'approval');
    assert.equal(propose('kaji.run', { base: 'NERV-02', tool: 'beta.read_level', args: {} }).outcome, 'approval');
    assert.equal(propose('kaji.run', { base: 'NERV-02', tool: 'reminders.list', args: {} }).outcome, 'approval');
    assert.equal(propose('docs.save', { title: 'Neutral', body: 'Neutral.' }).outcome, 'approval');
    store.ledger.setExternal([]);
    assert.throws(() => propose('alpha.run_pump', { pump: 1 }), refused, 'the grant was taken away');
  }));
