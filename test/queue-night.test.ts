// F-170-T15: a night queue is one of NERV's numbered queues marked night (owner 2026-12-13): Run at night drafts a step
// into its next batch, Remove takes it out, Confirm batch freezes the drafts that fit the next night. Store and the
// service's routes across the join. Invented data only.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueStore } from '../src/queue-store.ts';
import { makeServer } from '../src/server.ts';
import { ownerSession } from './fixtures/owner-session.ts';
import { Store } from '../src/store.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const T = (n: number) => `alpha:F-001-T${String(n).padStart(2, '0')}`;
const node = (id: string, hours: number) => ({ id, kind: 'step', remainingHours: hours, agentHours: hours }) as never;
// 2030-01-07 at 21:00 local: tonight's night (23:00 to 03:00) has not started.
const now = new Date(2030, 0, 7, 21);

describe('F-170-T15 night queues in the queue state', () => {
  it('marks a queue night, drafts steps, refuses what is taken, and confirms what fits the next night', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.throws(() => q.addDraft(2, T(1)), /Q-02 is not a night queue/);
    assert.deepEqual(q.setNight(2, { runner: 'claude', model: 'default', from: '23:00', to: '03:00' }), {
      queue: 2,
      runner: 'claude',
      model: 'default',
      from: '23:00',
      to: '03:00',
    });
    assert.throws(() => q.setNight(9, { runner: 'claude' }), /from 1 to 8/);
    assert.throws(() => q.setNight(2, { runner: 'claude', model: 'typed by hand' }), /model is one of/);
    q.freeze(1, [T(9)], now);
    assert.throws(() => q.addDraft(2, T(9)), /already in Q-01/);
    assert.throws(() => q.addDraft(2, 'not a step'), /not a step reference/);
    for (const n of [1, 2, 3, 4]) q.addDraft(2, T(n));
    assert.throws(() => q.addDraft(2, T(1)), /already drafted for night Q-02/);
    assert.deepEqual(q.removeDraft(2, T(4)), [T(1), T(2), T(3)]);
    // A night queue's batch is only what the owner confirms.
    assert.throws(() => q.next(2, []), /night queue/);
    // 1.5 + 2 h fill tonight's 4 hours; T03 (1 h) waits for the next night with room.
    const nodes: WorkGraphNode[] = [node(T(1), 1.5), node(T(2), 2), node(T(3), 1)];
    const batch = q.confirmNight(2, nodes, now);
    assert.deepEqual(
      batch.steps.map((s) => s.step),
      [T(1), T(2)],
    );
    assert.deepEqual(q.nightPlans(), [
      {
        queue: 2,
        runner: 'claude',
        model: 'default',
        from: '23:00',
        to: '03:00',
        batch: { frozen: now.toISOString(), steps: [T(1), T(2)] },
        drafts: [T(3)],
      },
    ]);
    // A day queue's next batch leaves out a step drafted for a night.
    const ready = (id: string) => ({
      id,
      kind: 'step',
      state: 'available',
      status: 'planned',
      remainingHours: 1,
      dependsOn: [],
    });
    const day = q.next(5, [ready(T(3)), ready(T(7))] as never, now);
    assert.deepEqual(
      day.batch?.steps.map((s) => s.step),
      [T(7)],
    );
    // Confirm freezes only open agent steps the live index has: a missing or an owner's draft stays a draft.
    assert.throws(() => q.confirmNight(5, [], now), /not a night queue/);
    q.setNight(6, { runner: 'claude', from: '23:00', to: '03:00' });
    assert.throws(() => q.confirmNight(6, [], now), /no drafts/);
    q.addDraft(6, T(20));
    q.addDraft(6, T(21));
    q.addDraft(6, T(22));
    const owner = { id: T(21), kind: 'step', remainingHours: 1, ownerKind: 'check' } as never as WorkGraphNode;
    assert.throws(() => q.confirmNight(6, [owner], now), /no open agent step/);
    assert.deepEqual(
      q.confirmNight(6, [owner, node(T(22), 1)], now).steps.map((s) => s.step),
      [T(22)],
    );
    assert.deepEqual(q.drafts(6), [T(20), T(21)]);
    // A step frozen by hand into a day queue leaves the night drafts in the same transaction.
    q.freeze(7, [T(20)], now);
    assert.deepEqual(q.drafts(6), [T(21)]);
    // Day queue again: its drafts go.
    q.clearNight(2);
    q.clearNight(6);
    assert.deepEqual(q.nightPlans(), []);
    assert.deepEqual(q.drafts(2), []);
  });
});

describe('F-170-T15 the join: the night routes over the running server', () => {
  it('PUT a night queue, POST and DELETE drafts, GET the plans, POST confirm', async () => {
    const store = new Store(':memory:');
    const nodes: WorkGraphNode[] = [node(T(1), 3), node(T(2), 3)];
    Object.assign(store, { queueConfirm: async (queue: number) => store.queues().confirmNight(queue, nodes, now) });
    const token = 't'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const base = `${origin}/api/queues`;
    const session = await ownerSession(origin, token);
    const call = async (path: string, method = 'GET', body?: unknown, bearer = session) => {
      const r = await fetch(base + path, {
        method,
        headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    };
    try {
      assert.equal((await call('/3/night', 'PUT', { runner: 'claude', model: 'typed' })).status, 400);
      assert.deepEqual((await call('/3/night', 'PUT', { runner: 'claude', from: '22:00', to: '04:00' })).json, {
        night: { queue: 3, runner: 'claude', model: 'default', from: '22:00', to: '04:00' },
      });
      assert.equal((await call('/3/drafts', 'POST', { step: T(1) })).status, 200);
      assert.deepEqual((await call('/3/drafts', 'POST', { step: T(2) })).json, { drafts: [T(1), T(2)] });
      assert.equal((await call('/4/drafts', 'POST', { step: T(1) })).status, 400);
      assert.deepEqual((await call(`/3/drafts?step=${encodeURIComponent(T(2))}`, 'DELETE')).json, { drafts: [T(1)] });
      await call('/3/drafts', 'POST', { step: T(2) });
      // Six hours a night: both 3-hour steps fit tonight.
      const confirmed = await call('/3/confirm', 'POST');
      assert.equal(confirmed.status, 200);
      assert.deepEqual(
        (confirmed.json.batch as { steps: { step: string }[] }).steps.map((s) => s.step),
        [T(1), T(2)],
      );
      const plans = (await call('/nights')).json.nights as { queue: number; drafts: string[]; batch: unknown }[];
      assert.deepEqual(
        plans.map((p) => [p.queue, p.drafts, p.batch !== null]),
        [[3, [], true]],
      );
      assert.deepEqual((await call('/3/night', 'DELETE')).json, { nights: [] });
      // Review of #2530: on a saved queue these choose what starts with no card, so the admin token only reads them.
      assert.equal((await call('/nights', 'GET', undefined, token)).status, 200);
      for (const [path, method] of [
        ['/3/night', 'PUT'],
        ['/3/night', 'DELETE'],
        ['/3/drafts', 'POST'],
        ['/3/confirm', 'POST'],
      ] as const)
        assert.equal((await call(path, method, {}, token)).status, 403, `${method} ${path}`);
      // Without a token, nothing changes.
      const anon = await fetch(base + '/3/night', { method: 'PUT', body: JSON.stringify({ runner: 'claude' }) });
      assert.equal(anon.status, 401);
    } finally {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      store.close();
    }
  });
});
