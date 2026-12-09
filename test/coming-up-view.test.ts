// F-130-T09: Coming up and model usage of the workspace. The view model against the real handlers (the join: the
// recorded model calls of GET /api/model-usage page by page, the request queue of GET /api/queue and its Cancel, the
// reminders of the dashboard history and Done), and the accounting words as the old page. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { queuedLine, remindersLine, usageTile, usageView, type UsagePage } from '../src/coming-up-view.ts';
import type { Price, UsageObservation } from '../src/model-usage.ts';
import { LiveFeed } from '../web/src/live-feed.ts';
import { Session } from '../web/src/session.ts';

const noTimers = { set: () => null, clear: () => {} };
const storage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
};
const price: Price = {
  route: 'cloud',
  model: 'neutral-model',
  currency: 'USD',
  source: 'neutral list',
  asOf: '2026-12-01',
  input: 1,
  output: 2,
  cacheRead: 0,
  cacheWrite: 0,
};
const observation = (over: Partial<UsageObservation> = {}): UsageObservation => ({
  route: 'cloud',
  requestedModel: 'neutral-model',
  returnedModel: 'neutral-model',
  inputTokens: 100,
  outputTokens: 50,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  durationMs: 120,
  outcome: 'success',
  ...over,
});

test('F-130-T09 join: model usage pages, the queue and the reminders read as Coming up and Model usage show them', async () => {
  const store = new Store(':memory:');
  const queued = [{ id: 'req-1', title: 'Neutral request', ahead: 1, enqueuedAt: '2026-12-09T01:00:00.000Z' }];
  // The runtime answers these through its own processes; the in-memory store gets the same calls.
  Object.assign(store, {
    modelUsage: (before?: number, limit?: number) => store.usage.page(before, limit),
    queueStatus: () => ({ maxConcurrent: 1, maxQueued: 16, running: [], queued }),
    cancelQueued: (id: string) => {
      const at = queued.findIndex((q) => q.id === id);
      if (at >= 0) queued.splice(at, 1);
      return at >= 0;
    },
  });
  for (let i = 0; i < 7; i++) {
    const id = store.usage.begin(i === 6 ? 'casper.verdict' : 'misato.step');
    if (i > 0) store.usage.finish(id, observation(), [price]); // the first never finished: its outcome is unknown
  }
  const token = 'u'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const http: typeof fetch = (input, init) => fetch(origin + String(input), init);
  try {
    const session = new Session({
      fetch: http,
      appStorage: storage,
      tabStorage: storage,
      installed: false,
      userAgent: 'Mozilla/5.0 (Macintosh)',
    });
    await session.signIn(token);
    const first = (await session.request('model-usage?limit=5')) as UsagePage;
    assert.equal(first.items.length, 5);
    assert.equal(first.items[0]!.operation, 'casper.verdict', 'newest first');
    const view = usageView(first, 'en');
    assert.equal(view.heading, 'Priced subtotal on this page: USD 0.001000. 0 call(s) with unavailable cost.');
    assert.equal(view.rows[0]!.title, 'cloud · neutral-model');
    assert.equal(view.rows[0]!.requested, 'Requested: neutral-model · success · 120 ms');
    assert.match(view.rows[0]!.cost, /^USD 0\.000200 estimated · price as of 2026-12-01 · neutral list$/);
    assert.deepEqual(usageTile(first, false, 'it').value, '5 chiamate');
    assert.notEqual(first.next, null);
    const second = (await session.request(`model-usage?limit=5&before=${first.next}`)) as UsagePage;
    assert.equal(second.items.length, 2);
    assert.equal(second.next, null, 'the last page');
    assert.equal(usageView(second, 'en').rows.at(-1)!.title, 'Outcome and usage unknown');

    const queue = (await session.request('queue')) as { queued: { ahead: number }[] };
    assert.equal(queuedLine(queue.queued[0]!.ahead, 'en'), 'queued · 1 ahead');
    await session.request('queue/req-1', { method: 'DELETE' });
    assert.deepEqual(((await session.request('queue')) as { queued: unknown[] }).queued, []);

    // The reminders come with the feed; one delivered and not done offers Done.
    await session.request('reminders', {
      method: 'POST',
      body: JSON.stringify({ title: 'Neutral reminder', due: '2099-01-01T08:00:00.000Z' }),
    });
    const feed = new LiveFeed(session, http, noTimers, '2026-11-25T00:00:00.000Z');
    await feed.refresh();
    const history = feed.history()!;
    assert.deepEqual(
      history.reminders.map((r) => r.title),
      ['Neutral reminder'],
    );
    assert.deepEqual(history.recent, []);
    assert.equal(remindersLine(history.reminders.length, history.pending, 'en'), 'Next 1 of 1 reminders');
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
  }
});

test('F-130-T09: accounting never adds currencies and counts unknown calls apart', () => {
  const item = (
    id: string,
    cost: UsagePage['items'][number]['cost'],
    state: 'finished' | 'not-called' = 'finished',
  ) => ({
    id,
    sequence: 1,
    operation: 'misato.step',
    started: '2026-12-09T01:00:00.000Z',
    state,
    observation: state === 'finished' ? observation() : null,
    cost,
  });
  const page: UsagePage = {
    items: [
      item('a', { status: 'estimated', amount: 0.5, price }),
      item('b', { status: 'estimated', amount: 0.25, price: { ...price, currency: 'EUR' } }),
      item('c', { status: 'unavailable' }),
      item('d', { status: 'unavailable' }, 'not-called'),
    ],
    next: null,
  };
  assert.equal(
    usageView(page, 'en').heading,
    'Priced subtotal on this page: USD 0.500000 · EUR 0.250000. 1 call(s) with unavailable cost.',
  );
  assert.equal(usageView(page, 'en').rows[3]!.title, 'No provider call');
  assert.equal(usageView({ items: [], next: null }, 'it').heading.startsWith('Nessuna chiamata'), true);
  assert.equal(usageView(null, 'en').heading, 'Accounting unavailable until a recorded page loads.');
  assert.deepEqual(usageTile(null, true, 'en'), { value: '—', detail: 'Accounting refresh unavailable' });
  assert.equal(queuedLine(0, 'it'), 'in coda · prossima');
});
