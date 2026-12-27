// B-300-T02: the dashboard stream names the pages whose answer changed (a hash per page on the server), so the
// workspace feed re-reads only those. A client that sends no `since` (the old dashboard) still hears every change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { DashboardFeed } from '../src/dashboard-feed.ts';
import { readStream } from '../src/dashboard-view.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

class FakeResponse extends EventEmitter {
  readonly writes: string[] = [];
  writableLength = 0;
  destroyed = false;
  setHeader() {}
  setTimeout() {}
  write(text: string) {
    this.writes.push(text);
    return true;
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
  }
  /** The `data` of every refresh event so far. */
  refreshes(): string[] {
    return this.writes.filter((w) => w.startsWith('event: refresh')).map((w) => w.split('\n')[1]!.slice(6));
  }
}

function pages() {
  const state = {
    revision: 1,
    sorties: ['one'],
    approvals: [] as string[],
    events: [{ id: 's1', sequence: 1 }],
    history: { delivered: 0 },
    /** What one `since` alone sees changed. */
    only: new Map<string, number>(),
    fail: false,
  };
  const reads: string[] = [];
  const feed = new DashboardFeed(() => `1:${state.revision}`, {
    sorties: () => (reads.push('sorties'), state.sorties),
    approvals: () => (reads.push('approvals'), state.approvals),
    history: (since) => {
      reads.push('history ' + since);
      if (state.fail) throw new Error('page read failed');
      return { ...state.history, since, only: state.only.get(since) ?? 0 };
    },
    events: () => (reads.push('events'), state.events),
  });
  return { state, reads, feed };
}

const res = () => new FakeResponse();
const open = (feed: DashboardFeed, r: FakeResponse, since?: string) =>
  feed.connect(r as unknown as ServerResponse, () => true, since);

async function until(ok: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
}
/** Two ticks of the feed (500 ms each): long enough for a change to be sent if it is sent. */
const twoTicks = () => new Promise((done) => setTimeout(done, 1100));

test('B-300-T02: the first event names every part, then only the parts whose page changed', async () => {
  const { state, feed } = pages();
  const r = res();
  try {
    open(feed, r, '2026-11-25T00:00:00.000Z');
    await until(() => r.refreshes().length === 1);
    assert.deepEqual(JSON.parse(r.refreshes()[0]!), { parts: ['sorties', 'approvals', 'history', 'doctor', 'trace'] });

    state.approvals = ['card'];
    state.revision++;
    await until(() => r.refreshes().length === 2);
    assert.deepEqual(JSON.parse(r.refreshes()[1]!), { parts: ['approvals'] });

    state.sorties = ['one', 'two'];
    state.history = { delivered: 1 };
    state.revision++;
    await until(() => r.refreshes().length === 3);
    assert.deepEqual(JSON.parse(r.refreshes()[2]!), { parts: ['sorties', 'history'] });
  } finally {
    feed.close();
  }
});

test('B-427-T01: a new event on an open sortie names the trace part alone', async () => {
  const { state, feed } = pages();
  const r = res();
  try {
    open(feed, r, '2026-11-25T00:00:00.000Z');
    await until(() => r.refreshes().length === 1);
    state.events = [{ id: 's1', sequence: 2 }];
    state.revision++;
    await until(() => r.refreshes().length === 2);
    assert.deepEqual(JSON.parse(r.refreshes()[1]!), { parts: ['trace'] });
  } finally {
    feed.close();
  }
});

test('B-300-T02: a revision change that changes no page (who is thinking) sends nothing to a narrowing client', async () => {
  const { state, feed } = pages();
  const r = res();
  try {
    open(feed, r, '2026-11-25T00:00:00.000Z');
    await until(() => r.refreshes().length === 1);
    state.revision++;
    await twoTicks();
    assert.equal(r.refreshes().length, 1, 'same pages, no refresh');
  } finally {
    feed.close();
  }
});

test('B-300-T02: two clients with different `since` each get their own history part', async () => {
  const { state, reads, feed } = pages();
  const a = res(),
    b = res(),
    c = res();
  try {
    open(feed, a, '2026-11-25T00:00:00.000Z');
    open(feed, b, '2026-11-26T00:00:00.000Z');
    open(feed, c, '2026-11-25T00:00:00.000Z');
    await until(() => [a, b, c].every((r) => r.refreshes().length === 1));
    state.only.set('2026-11-26T00:00:00.000Z', 1);
    reads.length = 0;
    state.revision++;
    await until(() => b.refreshes().length === 2);
    await twoTicks();
    assert.deepEqual(JSON.parse(b.refreshes()[1]!), { parts: ['history'] });
    assert.equal(a.refreshes().length, 1);
    assert.equal(c.refreshes().length, 1);
    assert.equal(
      reads.filter((r) => r === 'history 2026-11-25T00:00:00.000Z').length,
      1,
      'a shared since is read once',
    );
    assert.equal(
      reads.filter((r) => r === 'history 2026-11-26T00:00:00.000Z').length,
      1,
      'the other since is read once too',
    );
  } finally {
    feed.close();
  }
});

test('B-300-T02: a client with no `since` (the old dashboard) hears every revision change, as before', async () => {
  const { state, feed } = pages();
  const r = res();
  try {
    open(feed, r);
    await until(() => r.refreshes().length === 1);
    state.revision++;
    await until(() => r.refreshes().length === 2);
    assert.deepEqual(r.refreshes(), ['{}', '{}']);
  } finally {
    feed.close();
  }
});

test('B-300-T02 review: a failing page read closes the narrowing streams only; the old dashboard keeps its stream', async () => {
  const { state, feed } = pages();
  const a = res(),
    b = res();
  try {
    open(feed, a, '2026-11-25T00:00:00.000Z');
    open(feed, b);
    await until(() => a.refreshes().length === 1 && b.refreshes().length === 1);
    state.fail = true;
    state.revision++;
    await until(() => a.destroyed);
    await until(() => b.refreshes().length === 2);
    assert.equal(b.destroyed, false, 'a client that asked for no page reads keeps its stream');
    assert.deepEqual(b.refreshes(), ['{}', '{}'], 'and still hears the change');
  } finally {
    feed.close();
  }
});

test('B-300-T02: the stream takes only a valid `since`', async () => {
  const store = new Store(':memory:');
  const token = 'f'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/dashboard/stream`;
  const headers = { authorization: 'Bearer ' + token };
  try {
    for (const query of ['?since=', '?since=not-a-time', '?since=2026-11-25T00%3A00%3A00Z&limit=5', '?limit=5'])
      assert.equal((await fetch(base + query, { headers })).status, 400, query);
    const controller = new AbortController();
    const ok = await fetch(base + '?since=2026-11-25T00%3A00%3A00Z', { headers, signal: controller.signal });
    assert.equal(ok.status, 200);
    controller.abort();
  } finally {
    server.closeAllConnections();
    server.close();
    store.close();
  }
});

test('F-185-T21: a queue that changed is said to every client in half a second, with no database change', async () => {
  let queues = [{ queue: 1, state: 'waiting' }];
  const feed = new DashboardFeed(
    () => '1:1',
    undefined,
    () => null,
    () => queues,
  );
  const [workspace, old] = [res(), res()];
  const said = (r: FakeResponse) => r.writes.filter((w) => w.startsWith('event: queues')).length;
  try {
    open(feed, workspace, '2026-11-25T00:00:00.000Z');
    open(feed, old);
    await twoTicks();
    assert.deepEqual([said(workspace), said(old)], [0, 0], 'nothing changed since they connected');
    queues = [{ queue: 1, state: 'working' }];
    await until(() => said(workspace) === 1 && said(old) === 1);
    await twoTicks();
    assert.equal(said(workspace), 1, 'said once');
    assert.deepEqual(readStream('', workspace.writes.at(-1)!), { pending: '', parts: [], queues: true });
  } finally {
    feed.close();
  }
});
