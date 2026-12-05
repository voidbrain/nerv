// F-169-T02: an owner note on a step, saved in NERV's SQLite (operational state, like the order draft) and served to
// the Workshop: the join from the HTTP API into the store. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';

describe('F-169-T02 owner notes on a step, through the HTTP API into SQLite', () => {
  it('saves, replaces, lists, refuses a malformed note and removes', async () => {
    const store = new Store(':memory:');
    const token = 'n'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, body?: unknown, query = '') => {
      const res = await fetch(origin + '/api/live-index/notes' + query, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return {
        status: res.status,
        data: (await res.json()) as { notes?: { ref: string; text: string }[]; error?: string },
      };
    };
    try {
      assert.deepEqual((await call('GET')).data, { notes: [] });
      assert.equal(
        (await call('PUT', { ref: 'alpha:F-001-T02', text: '  Check the invented fixture first  ' })).status,
        200,
      );
      assert.equal((await call('PUT', { ref: 'beta:B-010-T01', text: 'Second note' })).status, 200);
      assert.equal((await call('PUT', { ref: 'alpha:F-001-T02', text: 'Replaced' })).status, 200);
      const notes = (await call('GET')).data.notes!;
      assert.deepEqual(
        notes.map((n) => [n.ref, n.text]),
        [
          ['alpha:F-001-T02', 'Replaced'],
          ['beta:B-010-T01', 'Second note'],
        ],
      );
      for (const bad of [
        { ref: 'alpha:F-001', text: 'a record, not a step' },
        { ref: 'not a ref', text: 'x' },
        { ref: 'alpha:F-001-T02', text: '   ' },
        { ref: 'alpha:F-001-T02', text: 'x'.repeat(2001) },
        { ref: 'alpha:F-001-T02', text: 'x', extra: true },
      ])
        assert.equal((await call('PUT', bad)).status, 400, JSON.stringify(bad).slice(0, 80));
      assert.equal((await call('GET', undefined, '?x=1')).status, 400);
      const after = await call('DELETE', undefined, '?ref=alpha%3AF-001-T02');
      assert.equal(after.status, 200);
      assert.deepEqual(
        after.data.notes!.map((n) => n.ref),
        ['beta:B-010-T01'],
      );
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
