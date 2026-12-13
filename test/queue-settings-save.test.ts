// F-185-T04 (design item 5): a save on /api/live-index/forecast-settings ticks the queue supervisor; only a changed
// queue count lets a declined card be asked again (the page saves every setting at each change). Invented values.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

test('F-185-T04: only a changed queue count is a queue-count save', async () => {
  const store = new Store(':memory:');
  const calls: boolean[] = [];
  Object.assign(store, { queuesSaved: async (changed: boolean) => void calls.push(changed) });
  const token = 's'.repeat(32);
  const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
  const put = (body: unknown) =>
    fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}/api/live-index/forecast-settings`, {
      method: 'PUT',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => assert.equal(r.status, 200));
  try {
    await put({ queues: 2 });
    await put({ queues: 2, hoursPerDay: 6 });
    await put({ queues: 1, hoursPerDay: 6 });
    assert.deepEqual(calls, [true, false, true]);
  } finally {
    await new Promise<void>((done) => api.close(() => done()));
    store.close();
  }
});
