// F-268-T03: the whole-page save on /api/live-index/forecast-settings ticks the queue supervisor and changes no queue: an
// old page still sends them. The owner's Save of a queue is test/queue-owner-setting.test.ts. Invented values.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

test('F-268-T03: a whole-page save is never a queue save', async () => {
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
    }).then(async (r) => assert.equal(r.status, 200, await r.text()));
  try {
    await put({ queues: 2 });
    await put({ queues: 2, hoursPerDay: 6 });
    await put({ queues: 1, hoursPerDay: 6 });
    assert.deepEqual(calls, [false, false, false]);
    assert.deepEqual(store.forecastSettings().get(), { hoursPerDay: 6 });
  } finally {
    await new Promise<void>((done) => api.close(() => done()));
    store.close();
  }
});

test('F-203-T03: a queue supervisor that cannot start fails its tick only: the Save was answered before', async () => {
  const broken = {
    queueSupervisor: () => {
      throw new Error('config.json cannot be read');
    },
  };
  const tick = Reflect.apply(Runtime.prototype.queuesSaved, broken, [true]) as Promise<void>;
  await assert.rejects(tick, /cannot be read/);
});
