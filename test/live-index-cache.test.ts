// F-196-T01 (owner 2026-12-09: "caching (and telling so) so if sync fails ... can still see? but not execute/change?"):
// the service keeps the last good answer of each index read in NERV's SQLite; a failed read answers that copy marked
// stale with the reason and when it was read, retries in the background (30 s, then doubling up to 5 min), and the
// next good read replaces it. Unit tests for the copy and the reader, and the join across HTTP. Neutral invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { LastGoodReads, LiveIndexCache, failedReadReason, oldestStale, staleOf } from '../src/live-index-cache.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const READY = { state: 'ready', snapshot: '2026-12-09T17:30:00.000Z', unknown: [], screen: 'http://127.0.0.1/' };
const DOWN = { state: 'offline', screen: 'http://127.0.0.1/', reason: 'MCP server 127.0.0.1:1 is unreachable' };

/** A clock whose timers fire only when the test says so. */
function fakeClock(start: number) {
  const timers = new Map<number, { at: number; run: () => void }>();
  let id = 0;
  const clock = {
    now: start,
    timers,
    later(run: () => void, ms: number) {
      timers.set(++id, { at: clock.now + ms, run });
      return id;
    },
    cancel(handle: unknown) {
      timers.delete(handle as number);
    },
    /** The delays of the pending timers, from now. */
    pending: () => [...timers.values()].map((t) => t.at - clock.now),
    /** Moves the clock to the next timer and runs it. */
    async fire() {
      const [key, next] = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]!;
      timers.delete(key);
      clock.now = next.at;
      next.run();
      await new Promise((done) => setImmediate(done));
    },
  };
  return clock;
}

describe('F-196-T01 which answers are failed reads', () => {
  it('names the reason of a failed or offline read, and of a record or search the index did not answer', () => {
    assert.equal(failedReadReason({ state: 'failed', reason: 'did not answer in time' }), 'did not answer in time');
    assert.equal(failedReadReason(DOWN), DOWN.reason);
    assert.equal(failedReadReason({ state: 'missing', reason: 'unreachable', failed: true }), 'unreachable');
  });
  it('is null for a good answer and for one that is not about reaching the index', () => {
    assert.equal(failedReadReason(READY), null);
    assert.equal(failedReadReason({ state: 'off' }), null);
    assert.equal(failedReadReason({ state: 'not-set-up', commands: [] }), null);
    assert.equal(failedReadReason({ state: 'missing', reason: 'the live index has no nerv:F-999' }), null);
  });
});

describe('F-196-T01 the last good copy in SQLite', () => {
  it('keeps each route and key apart, with when it was read and the snapshot and commit it holds', () => {
    const db = new DatabaseSync(':memory:');
    const cache = new LiveIndexCache(db);
    cache.put('graph', '{}', READY, '2026-12-09T17:42:00.000Z');
    cache.put('graph', '{"repo":"alpha"}', { ...READY, snapshot: null }, '2026-12-09T17:43:00.000Z');
    cache.put('order', '', { state: 'ready', refs: [], base: 'a'.repeat(64) }, '2026-12-09T17:44:00.000Z');
    assert.deepEqual(cache.get('graph', '{}'), {
      answer: READY,
      readAt: '2026-12-09T17:42:00.000Z',
      snapshot: READY.snapshot,
      commit: null,
    });
    assert.equal(cache.get('graph', '{"repo":"alpha"}')?.readAt, '2026-12-09T17:43:00.000Z');
    assert.equal(cache.get('order', '')?.commit, 'a'.repeat(64));
    assert.equal(cache.get('areas', ''), undefined);
    // A second store on the same database (a restart) reads the same copy.
    assert.equal(new LiveIndexCache(db).get('graph', '{}')?.readAt, '2026-12-09T17:42:00.000Z');
  });
  it('keeps at most 200 keys of a route, dropping the oldest read', () => {
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    for (let i = 0; i < 205; i++)
      cache.put('search', `q${i}`, { state: 'ready', hits: [] }, new Date(Date.UTC(2026, 11, 9, 0, i)).toISOString());
    assert.equal(cache.get('search', 'q4'), undefined);
    assert.ok(cache.get('search', 'q5'));
    assert.ok(cache.get('search', 'q204'));
  });
});

describe('F-196-T01 reading through the last good copy', () => {
  it('answers a good read as it is and keeps it', async () => {
    const clock = fakeClock(Date.parse('2026-12-09T17:42:00.000Z'));
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    const reads = new LastGoodReads(cache, clock);
    assert.deepEqual(await reads.read('graph', '{}', async () => READY), READY);
    assert.equal(cache.get('graph', '{}')?.readAt, '2026-12-09T17:42:00.000Z');
    assert.deepEqual(clock.pending(), [], 'nothing to retry');
  });

  it('answers a failed read with no copy as it is', async () => {
    const clock = fakeClock(0);
    const reads = new LastGoodReads(new LiveIndexCache(new DatabaseSync(':memory:')), clock);
    assert.deepEqual(await reads.read('graph', '{}', async () => DOWN), DOWN);
    assert.deepEqual(clock.pending(), [], 'no copy to refresh, nothing retried');
  });

  it('answers a failed read with the copy marked stale, retries at 30 s then up to 5 min, and a good read replaces it', async () => {
    const clock = fakeClock(Date.parse('2026-12-09T17:42:00.000Z'));
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    const reads = new LastGoodReads(cache, clock);
    await reads.read('graph', '{}', async () => READY);
    clock.now += 12 * 60_000;
    let calls = 0;
    const failing = async () => (calls++, DOWN);
    const answer = await reads.read('graph', '{}', failing);
    assert.deepEqual(answer, {
      ...READY,
      stale: { reason: DOWN.reason, readAt: '2026-12-09T17:42:00.000Z', snapshot: READY.snapshot, commit: null },
    });
    assert.deepEqual(staleOf(answer), {
      reason: DOWN.reason,
      readAt: '2026-12-09T17:42:00.000Z',
      snapshot: READY.snapshot,
      commit: null,
    });
    assert.deepEqual(clock.pending(), [30_000], 'the first retry in 30 s');
    // A second failed read while a retry waits does not add another.
    await reads.read('graph', '{}', failing);
    assert.deepEqual(clock.pending(), [30_000]);
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      await clock.fire();
      delays.push(...clock.pending());
    }
    assert.deepEqual(delays, [60_000, 120_000, 240_000, 300_000, 300_000], 'doubling, up to 5 min');
    assert.equal(calls, 2 + 5, 'each retry read the index');
    // The index is back: the next retry keeps its answer, and nothing is retried after it.
    const back = { ...READY, snapshot: '2026-12-09T18:10:00.000Z' };
    const retried = reads.read('graph', '{}', async () => back);
    assert.deepEqual(await retried, back, 'a good read is answered as it is');
    assert.deepEqual(clock.pending(), [], 'a good read stops the retries');
    assert.equal(cache.get('graph', '{}')?.snapshot, '2026-12-09T18:10:00.000Z', 'and replaces the copy');
  });

  it('keeps a good answer a background retry reads', async () => {
    const clock = fakeClock(Date.parse('2026-12-09T17:42:00.000Z'));
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    const reads = new LastGoodReads(cache, clock);
    await reads.read('areas', '', async () => ({ state: 'ready', areas: [], problems: [] }));
    let up = false;
    const read = async () => (up ? { state: 'ready', areas: [{ ref: 'alpha:wing' }], problems: [] } : DOWN);
    assert.ok(staleOf(await reads.read('areas', '', read)));
    up = true;
    await clock.fire();
    assert.deepEqual(cache.get('areas', '')?.answer, { state: 'ready', areas: [{ ref: 'alpha:wing' }], problems: [] });
    assert.equal(cache.get('areas', '')?.readAt, '2026-12-09T17:42:30.000Z');
    assert.deepEqual(clock.pending(), []);
    assert.equal(staleOf(await reads.read('areas', '', async () => DOWN))?.readAt, '2026-12-09T17:42:30.000Z');
  });

  it('never serves a copy for a module switched off or not set up, and stops on close', async () => {
    const clock = fakeClock(0);
    const reads = new LastGoodReads(new LiveIndexCache(new DatabaseSync(':memory:')), clock);
    await reads.read('graph', '{}', async () => READY);
    assert.deepEqual(await reads.read('graph', '{}', async () => ({ state: 'off' })), { state: 'off' });
    assert.ok(staleOf(await reads.read('graph', '{}', async () => DOWN)));
    reads.close();
    assert.deepEqual(clock.pending(), [], 'close cancels the retries');
  });
});

describe('F-196-T02 the page names the oldest stale answer', () => {
  it('picks the stale answer read longest ago, and none when every answer is fresh', () => {
    const at = (readAt: string, reason = 'down') => ({
      ...READY,
      stale: { reason, readAt, snapshot: null, commit: null },
    });
    assert.equal(oldestStale([READY, null, undefined, { state: 'failed', reason: 'x' }]), null);
    assert.deepEqual(
      oldestStale([at('2026-12-09T17:50:00.000Z'), READY, at('2026-12-09T17:42:00.000Z', 'older'), null]),
      { reason: 'older', readAt: '2026-12-09T17:42:00.000Z', snapshot: null, commit: null },
    );
  });
});

describe('F-196-T01 the join across HTTP', () => {
  it('a read route answers the last good copy marked stale when the index cannot be reached', async () => {
    const store = new Store(':memory:');
    const graph = { nodes: [], edges: [], repos: [] };
    let up = true;
    Object.assign(store, {
      liveIndexGraph: async () => (up ? { ...READY, graph } : DOWN),
      liveIndexHealth: async () => (up ? { state: 'ready', projects: [], solution: [] } : DOWN),
      liveIndexRecord: async () =>
        up ? { state: 'ready', html: '<p>x</p>' } : { state: 'missing', reason: DOWN.reason, failed: true },
    });
    const token = 't'.repeat(32);
    const http = makeServer(store, token);
    await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
    const port = (http.address() as { port: number }).port;
    const get = async (path: string) =>
      (await fetch(`http://127.0.0.1:${port}/api/live-index/${path}`, {
        headers: { authorization: `Bearer ${token}` },
      }).then((r) => r.json())) as Record<string, unknown>;
    try {
      assert.equal((await get('graph')).stale, undefined);
      await get('health');
      await get('record?ref=alpha:F-001');
      up = false;
      const g = await get('graph');
      assert.equal(g.state, 'ready', 'the views keep the copy');
      assert.deepEqual(g.graph, graph);
      assert.equal((g.stale as { reason: string }).reason, DOWN.reason);
      assert.equal((await get('graph?repo=alpha')).state, 'offline', 'a filter never read has no copy');
      assert.equal(staleOf(await get('health'))?.reason, DOWN.reason);
      assert.equal(staleOf(await get('record?ref=alpha:F-001'))?.reason, DOWN.reason);
      up = true;
      assert.equal((await get('graph')).stale, undefined, 'a good read is answered fresh');
    } finally {
      await new Promise((done) => {
        http.close(done);
        http.closeAllConnections();
      });
      store.close();
    }
  });
});
