import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { lineage, stackTail } from '../web/src/work-graph-layout.ts';

// F-164 part 3 (design 5b): show done, the "+ N more · H h" tail stack, collapse/expand all, lineage. Invented data.
const node = (id: string, state = 'available', remainingHours: number | null = 2) => ({ id, state, remainingHours });

describe('F-164 views', () => {
  it('hides done steps unless shown, keeps the next 10 and folds the rest into one stack with its hours', () => {
    const nodes = [node('a', 'done'), ...Array.from({ length: 13 }, (_, i) => node(`s${i}`))];
    const folded = stackTail(nodes, { showDone: false, expanded: false, head: 10 });
    assert.equal(folded.visible.length, 10);
    assert.equal(folded.visible[0]!.id, 's0');
    assert.deepEqual(folded.stack, { count: 3, hours: 6 });
    const open = stackTail(nodes, { showDone: true, expanded: true, head: 10 });
    assert.equal(open.visible.length, 14);
    assert.equal(open.stack, null);
    assert.equal(stackTail(nodes.slice(0, 5), { showDone: false, expanded: false, head: 10 }).stack, null);
  });

  it('lineage is every upstream prerequisite and downstream dependent, through every level', () => {
    const nodes = [
      { id: 'a', dependsOn: [] },
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['b'] },
      { id: 'd', dependsOn: ['b', 'x'] },
      { id: 'x', dependsOn: [] },
      { id: 'z', dependsOn: [] },
    ];
    assert.deepEqual([...lineage(nodes, 'b')].sort(), ['a', 'b', 'c', 'd']);
    assert.deepEqual([...lineage(nodes, 'd')].sort(), ['a', 'b', 'd', 'x']);
    assert.deepEqual([...lineage(nodes, 'z')], ['z']);
  });
});

describe('F-164 the join: Workshop view settings shared through the HTTP API in SQLite', () => {
  it('starts with done hidden and folded, saves show done and expanded, refuses unknown fields', async () => {
    const store = new Store(':memory:');
    const token = 'v'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, body?: unknown) => {
      const res = await fetch(origin + '/api/live-index/views', {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: await res.json() };
    };
    try {
      // F-164-T36 (owner 2026-12-04): a third setting, hideOthers (default false: dim the other areas).
      assert.deepEqual((await call('GET')).data, { showDone: false, expanded: false, hideOthers: false });
      assert.deepEqual((await call('PUT', { showDone: true })).data, {
        showDone: true,
        expanded: false,
        hideOthers: false,
      });
      assert.deepEqual((await call('PUT', { expanded: true })).data, {
        showDone: true,
        expanded: true,
        hideOthers: false,
      });
      assert.deepEqual((await call('PUT', { hideOthers: true })).data, {
        showDone: true,
        expanded: true,
        hideOthers: true,
      });
      assert.deepEqual((await call('GET')).data, { showDone: true, expanded: true, hideOthers: true });
      assert.equal((await call('PUT', { showDone: 'yes' })).status, 400);
      assert.equal((await call('PUT', { hideOthers: 'dim' })).status, 400);
      assert.equal((await call('PUT', { colour: 1 })).status, 400);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
