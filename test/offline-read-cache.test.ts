// F-254-T02 (docs/decisions/pwa-offline.md, sections 1 and 2): each allow-listed view the owner reads is saved on the
// phone; with the base away (no answer, 429, 502 to 504, a timeout) the page shows the saved answer with its age and an
// offline mark; a real answer (401, 404) is shown as it is. Across the join: the Session, a fake store and a fake base.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, RequestError, type SessionDeps } from '../web/src/session.ts';
import { ageText, isAway, keptData, RETENTION_MS, type ViewRecord } from '../src/offline-views.ts';

function memoryViews() {
  const map = new Map<string, ViewRecord>();
  return {
    map,
    get: async (view: string) => map.get(view),
    put: async (record: ViewRecord) => void map.set(record.view, record),
  };
}

const storage = () => ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined });

function makeSession(fetchFn: typeof fetch, views: ReturnType<typeof memoryViews>, now = () => 1_000_000) {
  const deps: SessionDeps = {
    fetch: fetchFn,
    appStorage: storage,
    tabStorage: storage,
    installed: true,
    userAgent: 'Mozilla/5.0',
    views,
    now,
  };
  const session = new Session(deps);
  void session.start(null);
  return session;
}

const answer =
  (status: number, body: unknown = {}): typeof fetch =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('a read of a listed view is saved with its time, and nothing a phone must not keep', async () => {
  const views = memoryViews();
  const session = makeSession(
    answer(200, { queues: ['night'], token: 'x'.repeat(32), nested: { secret: 'y' } }),
    views,
  );
  const got = await session.request('live-index/queue-batches');
  assert.deepEqual((got as { queues: string[] }).queues, ['night']);
  const saved = views.map.get('live-index/queue-batches');
  assert.equal(saved?.savedAt, 1_000_000);
  assert.deepEqual(saved?.data, { queues: ['night'], nested: {} });
});

test('a view that is not on the allow-list is never saved', async () => {
  const views = memoryViews();
  const session = makeSession(answer(200, { text: 'terminal output' }), views);
  await session.request('terminals/abc');
  assert.equal(views.map.size, 0);
});

test('a private view is not saved', () => {
  assert.equal(keptData('live-index/graph', { private: true, nodes: [] }), undefined);
});

for (const [name, fetchFn] of [
  ['no connection', (async () => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch],
  ['a timeout', (async () => Promise.reject(new DOMException('late', 'TimeoutError'))) as typeof fetch],
  ['a busy base (503)', answer(503, { error: 'busy' })],
  ['a proxy (502)', answer(502)],
  ['too many requests (429)', answer(429)],
] as const) {
  test(`with the base away (${name}) the saved view shows with its age and the offline mark`, async () => {
    const views = memoryViews();
    views.map.set('live-index/graph', { view: 'live-index/graph', base: '', savedAt: 400_000, data: { nodes: ['a'] } });
    const session = makeSession(fetchFn, views);
    const got = await session.request('live-index/graph');
    assert.deepEqual(got, { nodes: ['a'] });
    assert.deepEqual(session.offline(), { savedAt: 400_000 });
  });
}

test('an answer from the base clears the offline mark', async () => {
  const views = memoryViews();
  views.map.set('live-index/graph', { view: 'live-index/graph', base: '', savedAt: 400_000, data: { nodes: ['old'] } });
  let up = false;
  const session = makeSession(
    async (input, init) => (up ? answer(200, { nodes: ['new'] })(input, init) : Promise.reject(new TypeError('x'))),
    views,
  );
  await session.request('live-index/graph');
  assert.ok(session.offline());
  up = true;
  assert.deepEqual(await session.request('live-index/graph'), { nodes: ['new'] });
  assert.equal(session.offline(), null);
});

test('a real answer is shown as it is, not replaced by the saved one', async () => {
  for (const status of [401, 403, 404]) {
    const views = memoryViews();
    views.map.set('live-index/graph', { view: 'live-index/graph', base: '', savedAt: 400_000, data: { nodes: [] } });
    const session = makeSession(answer(status, { error: 'no' }), views);
    await assert.rejects(
      session.request('live-index/graph'),
      (e: unknown) => e instanceof RequestError && e.status === status,
    );
    assert.equal(session.offline(), null);
  }
});

test('nothing saved: the failure shows as before', async () => {
  const session = makeSession(answer(503, { error: 'busy' }), memoryViews());
  await assert.rejects(session.request('live-index/graph'), RequestError);
});

test('a view saved more than 14 days ago is not shown', async () => {
  const views = memoryViews();
  views.map.set('live-index/graph', { view: 'live-index/graph', base: '', savedAt: 0, data: { nodes: [] } });
  const session = makeSession(answer(503), views, () => RETENTION_MS + 1);
  await assert.rejects(session.request('live-index/graph'), RequestError);
});

test('a write is never answered from the saved views', async () => {
  const views = memoryViews();
  views.map.set('live-index/views', { view: 'live-index/views', base: '', savedAt: 400_000, data: {} });
  const session = makeSession(answer(503), views);
  await assert.rejects(session.request('live-index/views', { method: 'PUT', body: '{}' }), RequestError);
});

test('which statuses mean the base is away', () => {
  for (const s of [0, 408, 429, 502, 503, 504]) assert.equal(isAway(s), true, String(s));
  for (const s of [200, 400, 401, 403, 404, 409, 500]) assert.equal(isAway(s), false, String(s));
});

test('the age is said in words, in both languages', () => {
  assert.equal(ageText(0, 2 * 3600_000, 'en'), 'saved 2 h ago');
  assert.equal(ageText(0, 2 * 3600_000, 'it'), 'salvato 2 h fa');
  assert.equal(ageText(0, 30_000, 'en'), 'saved just now');
  assert.equal(ageText(0, 3 * 86_400_000, 'en'), 'saved 3 days ago');
});
