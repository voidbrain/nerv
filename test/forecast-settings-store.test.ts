// F-170-T10: the forecast settings (queues, hours a day, the night queue, kept sessions) live in NERV's SQLite, so
// every device and the service read one calendar. Checked input; invalid input refused. Invented data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { ForecastSettingsStore, parseForecastSettings } from '../src/forecast-settings-store.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const good = {
  queues: 2,
  hoursPerDay: 6,
  night: { hours: 5, model: 'local' },
  confirmed: { 'alpha:F-001-T02': '2030-01-08' },
  // F-170-T30: a kept step's time of day.
  times: { 'alpha:F-001-T02': '09:00' },
  // F-186-T02: days and evenings off, the weekly pattern, holidays marked or unmarked, emptied evenings.
  off: { '2030-01-09': true, '2030-01-10': false },
  weeklyOff: [0, 6],
  holidays: { '2030-01-06': false, '2030-01-11': true },
  emptied: ['2030-01-07'],
  // F-170-T25: each queue's provider (null: none named) and a plan upgrade for chosen weeks.
  providers: ['claude', null, 'local'],
  upgrade: { provider: 'claude', factor: 4, from: '2030-01-13', weeks: 2 },
};

describe('F-170-T10 forecast settings', () => {
  it('takes each setting in its range, and refuses anything else', () => {
    assert.deepEqual(parseForecastSettings(good), good);
    assert.deepEqual(parseForecastSettings({}), {});
    assert.deepEqual(parseForecastSettings({ night: null }), { night: null });
    assert.deepEqual(parseForecastSettings({ upgrade: null }), { upgrade: null });
    for (const bad of [
      null,
      [],
      { queues: 0 },
      { queues: 1.5 },
      { queues: 9 },
      { hoursPerDay: 0 },
      { hoursPerDay: 25 },
      { night: { hours: 11, model: 'local' } },
      { night: { hours: 5, model: '' } },
      { night: { hours: 5, model: 'm'.repeat(61) } },
      { night: { hours: 5, model: 'local', extra: 1 } },
      { confirmed: { 'alpha:F-001-T02': 'Tuesday' } },
      { confirmed: [] },
      { times: { 'alpha:F-001-T02': '9am' } },
      { times: { 'alpha:F-001-T02': '24:00' } },
      { times: { 'alpha:F-001-T02': '09:60' } },
      { times: [] },
      { other: 1 },
      { off: { Tuesday: true } },
      { off: { '2030-01-09': 'yes' } },
      { weeklyOff: [7] },
      { weeklyOff: [0, 1, 2, 3, 4, 5, 6] },
      { weeklyOff: [1, 1] },
      { holidays: { '2030-01-06': 1 } },
      { emptied: ['soon'] },
      { providers: ['gemini'] },
      { providers: 'claude' },
      { providers: Array(9).fill('claude') },
      { upgrade: { provider: 'claude', factor: 1, from: '2030-01-13', weeks: 2 } },
      { upgrade: { provider: 'claude', factor: 4, from: 'soon', weeks: 2 } },
      { upgrade: { provider: 'claude', factor: 4, from: '2030-01-13', weeks: 0 } },
      { upgrade: { provider: 'claude', factor: 4, from: '2030-01-13', weeks: 1.5 } },
      { upgrade: { provider: 'other', factor: 4, from: '2030-01-13', weeks: 2 } },
      { upgrade: { provider: 'claude', factor: 4, from: '2030-01-13', weeks: 2, extra: 1 } },
    ])
      assert.throws(() => parseForecastSettings(bad), Error, JSON.stringify(bad));
  });

  it('is empty until saved, then replaced whole', () => {
    const store = new ForecastSettingsStore(new DatabaseSync(':memory:'));
    assert.deepEqual(store.get(), {});
    store.save(good);
    assert.deepEqual(store.get(), good);
    store.save({ queues: 1 });
    assert.deepEqual(store.get(), { queues: 1 });
  });

  it('is served: GET and PUT /api/live-index/forecast-settings; a bad PUT is refused', async () => {
    const store = new Store(':memory:');
    const token = 'f'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, body?: unknown) => {
      const r = await fetch(origin + '/api/live-index/forecast-settings', {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, json: (await r.json()) as unknown };
    };
    try {
      assert.deepEqual((await call('GET')).json, {});
      assert.deepEqual((await call('PUT', good)).json, good);
      assert.deepEqual((await call('GET')).json, good);
      assert.equal((await call('PUT', { queues: 0 })).status, 400);
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
