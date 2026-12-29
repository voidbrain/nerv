import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { Ledger, MAX_ARGS_BYTES } from '../src/ledger.ts';

const now = new Date('2030-01-01T00:00:00Z');

test('Card arguments are capped at MAX_ARGS_BYTES', () => {
  const store = new Store(':memory:');
  try {
    const ledger = new Ledger(store.db, { tools: [{ name: 'notes.read', effect: 'read' }] });
    const sortie = ledger.openSortie('cli', 'Read notes', 'trusted', now);
    const fits = { text: 'x'.repeat(MAX_ARGS_BYTES - '{"text":""}'.length) };
    assert.equal(Buffer.byteLength(JSON.stringify(fits)), MAX_ARGS_BYTES);
    assert.equal(
      ledger.propose(sortie, { tool: 'notes.read', args: fits, stage: 'test' }, now).ballot.outcome,
      'grant',
    );
    const over = { text: fits.text + 'x' };
    assert.throws(
      () => ledger.propose(sortie, { tool: 'notes.read', args: over, stage: 'test' }, now),
      /Invalid action/,
    );
  } finally {
    store.close();
  }
});
