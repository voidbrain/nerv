// F-170-T15 (owner 2026-12-13): a night queue is one of NERV's numbered queues marked night, with its model and From/To
// hours; Run at night drafts a step into its next batch, Confirm batch freezes the draft. Invented data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { nightAt, nightLength, parseNight, placeInNights } from '../src/night-queues.ts';
import { QueueStore } from '../src/queue-store.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const at = new Date('2030-01-07T09:00:00Z');
const night = { runner: 'claude', model: 'default', from: '23:00', to: '05:00' };
const local = (d: string, h: number, m = 0) => {
  const t = new Date(`${d}T00:00:00`);
  t.setHours(h, m, 0, 0);
  return t.getTime();
};

describe('F-170-T15 night hours', () => {
  it('runs From to To, past midnight when To is earlier, and defaults to 23:00 to 05:00', () => {
    assert.equal(nightLength({ from: '23:00', to: '05:00' }), 6);
    assert.equal(nightLength({ from: '01:00', to: '04:30' }), 3.5);
    assert.deepEqual(parseNight(3, { runner: 'claude', model: 'default' }), {
      queue: 3,
      runner: 'claude',
      model: 'default',
      from: '23:00',
      to: '05:00',
    });
  });

  it('refuses a free-text model, a bad time, a night of no length and unknown keys', () => {
    for (const bad of [
      { ...night, model: 'my laptop model' },
      { ...night, runner: 'someone' },
      { ...night, from: '25:00' },
      { ...night, to: '5' },
      { ...night, to: '23:00' },
      { ...night, hours: 6 },
      null,
      [],
    ])
      assert.throws(() => parseNight(3, bad), Error, JSON.stringify(bad));
  });

  it('finds the night running at a time, or the next one', () => {
    const q = { from: '23:00', to: '05:00' };
    assert.equal(nightAt(q, local('2030-01-08', 3)), local('2030-01-07', 23));
    assert.equal(nightAt(q, local('2030-01-08', 12)), local('2030-01-08', 23));
    assert.equal(nightAt(q, local('2030-01-08', 23, 30)), local('2030-01-08', 23));
  });

  it('packs small steps into one night in order, and sends one that does not fit to the next night with room', () => {
    const q = { from: '23:00', to: '05:00' };
    const used = new Map<number, number>();
    const now = local('2030-01-08', 12);
    const a = placeInNights(q, now, 2, used);
    const b = placeInNights(q, now, 3, used);
    const c = placeInNights(q, now, 2, used);
    const d = placeInNights(q, now, 1, used);
    assert.equal(a.start, local('2030-01-08', 23));
    assert.equal(b.start, local('2030-01-09', 1));
    assert.equal(c.start, local('2030-01-09', 23), 'two hours do not fit the one left: the next night');
    assert.equal(d.start, local('2030-01-09', 4), 'one hour still fits the first night');
    // A step longer than a night starts an empty night and goes on the next.
    const e = placeInNights(q, now, 8, used);
    assert.equal(e.start, local('2030-01-10', 23));
    assert.deepEqual(
      e.nights.map((n) => n.hours),
      [6, 2],
    );
  });
});

describe('F-170-T15 night queues in the queue state', () => {
  it('marks a numbered queue night, drafts steps, and freezes the draft on Confirm batch', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.deepEqual(q.nights(), []);
    q.setNight(3, night);
    q.setNight(4, { ...night, runner: 'opencode-local', from: '01:00', to: '04:00' });
    assert.deepEqual(
      q.nights().map((n) => [n.queue, n.runner, n.from, n.to]),
      [
        [3, 'claude', '23:00', '05:00'],
        [4, 'opencode-local', '01:00', '04:00'],
      ],
    );
    assert.deepEqual(q.addDraft(3, 'alpha:F-001-T01'), ['alpha:F-001-T01']);
    assert.deepEqual(q.addDraft(3, 'beta:F-002-T01'), ['alpha:F-001-T01', 'beta:F-002-T01']);
    assert.deepEqual(q.addDraft(3, 'beta:F-002-T01'), ['alpha:F-001-T01', 'beta:F-002-T01'], 'twice is once');
    assert.equal(q.current(3), null, 'an unconfirmed draft is not a batch: it does not run');
    assert.deepEqual(q.removeDraft(3, 'alpha:F-001-T01'), ['beta:F-002-T01']);
    q.addDraft(3, 'alpha:F-001-T01');
    assert.deepEqual(q.nightBatches()[0], {
      queue: 3,
      runner: 'claude',
      model: 'default',
      from: '23:00',
      to: '05:00',
      steps: [],
      draft: ['beta:F-002-T01', 'alpha:F-001-T01'],
    });
    const b = q.confirm(3, at);
    assert.deepEqual(
      b.steps.map((s) => s.step),
      ['beta:F-002-T01', 'alpha:F-001-T01'],
    );
    assert.deepEqual(q.draft(3), []);
    assert.deepEqual(q.nightBatches()[0]!.steps, ['beta:F-002-T01', 'alpha:F-001-T01']);
  });

  it('refuses a draft on a day queue, a step another queue holds, and an empty Confirm', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.setNight(3, night);
    q.freeze(1, ['alpha:F-001-T01'], at);
    assert.throws(() => q.addDraft(2, 'alpha:F-009-T01'), /queue 2 is not a night queue/);
    assert.throws(() => q.addDraft(3, 'alpha:F-001-T01'), /already in another queue/);
    assert.throws(() => q.addDraft(3, 'no colon'), /not a step reference/);
    assert.throws(() => q.confirm(3, at), /no draft to confirm/);
    assert.throws(() => q.confirm(1, at), /queue 1 is not a night queue/);
    assert.throws(() => q.setNight(9, night), /whole number from 1 to 8/);
    q.addDraft(3, 'beta:F-002-T01');
    assert.throws(() => q.freeze(2, ['beta:F-002-T01'], at), /queue 3's night draft/);
    for (let i = 0; i < 9; i++) q.addDraft(3, `beta:F-00${i}-T09`);
    assert.throws(() => q.addDraft(3, 'beta:F-010-T09'), /A batch holds 1 to 10 steps/);
  });

  it('never plans a night queue from the work graph, and a day queue does not take a drafted step', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.setNight(3, night);
    q.addDraft(3, 'alpha:F-001-T01');
    const r = q.next(3, [], at);
    assert.equal(r.frozen, false);
    assert.match(r.note, /Confirm batch/);
  });

  it('a night queue made a day queue again drops its draft', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.setNight(3, night);
    q.addDraft(3, 'alpha:F-001-T01');
    assert.equal(q.setNight(3, null), null);
    assert.deepEqual(q.nights(), []);
    assert.deepEqual(q.draft(3), []);
  });
});

describe('F-170-T15 night queues across the service', () => {
  it('PUT marks a queue night, POST drafts and removes, GET serves them, Confirm batch freezes; bad input is refused', async () => {
    const store = new Store(':memory:');
    const token = 'n'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    };
    try {
      assert.deepEqual((await call('GET', '/api/queues/nights')).json, { nights: [] });
      assert.equal((await call('PUT', '/api/queues/3/night', night)).status, 200);
      assert.equal((await call('PUT', '/api/queues/3/night', { ...night, model: 'free text' })).status, 400);
      assert.deepEqual((await call('POST', '/api/queues/3/draft', { step: 'alpha:F-001-T01', add: true })).json, {
        draft: ['alpha:F-001-T01'],
      });
      assert.equal((await call('POST', '/api/queues/2/draft', { step: 'alpha:F-001-T02', add: true })).status, 400);
      assert.equal((await call('POST', '/api/queues/3/draft', { step: 'alpha:F-001-T02' })).status, 400);
      await call('POST', '/api/queues/3/draft', { step: 'alpha:F-001-T02', add: true });
      await call('POST', '/api/queues/3/draft', { step: 'alpha:F-001-T02', add: false });
      const served = (await call('GET', '/api/queues/nights')).json.nights as { draft: string[] }[];
      assert.deepEqual(served[0]!.draft, ['alpha:F-001-T01']);
      const confirmed = await call('POST', '/api/queues/3/confirm');
      assert.equal(confirmed.json.batch, 1);
      // The confirmed batch is a queue batch like any other: the river reads it from queue-batches.
      const batches = (await call('GET', '/api/live-index/queue-batches')).json.batches as { queue: number }[];
      assert.deepEqual(
        batches.map((b) => b.queue),
        [3],
      );
      assert.equal((await call('POST', '/api/queues/3/confirm')).status, 400, 'no draft left');
      assert.deepEqual((await call('DELETE', '/api/queues/3/night')).json, { night: null });
    } finally {
      server.close();
      store.close?.();
    }
  });
});
