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
  it('names the reason of a read that did not reach the index: offline, or marked failed by the reader', () => {
    assert.equal(failedReadReason(DOWN), DOWN.reason);
    assert.equal(
      failedReadReason({ state: 'failed', reason: 'did not answer in time', failed: true }),
      'did not answer in time',
    );
    assert.equal(failedReadReason({ state: 'missing', reason: 'unreachable', failed: true }), 'unreachable');
  });
  it("is null for a good answer and for NERV's own setup: off, not set up, switched off, a grant that is not a read", () => {
    assert.equal(failedReadReason(READY), null);
    assert.equal(failedReadReason({ state: 'off' }), null);
    assert.equal(failedReadReason({ state: 'not-set-up', commands: [] }), null);
    assert.equal(failedReadReason({ state: 'missing', reason: 'the live index has no nerv:F-999' }), null);
    // Review of #1419: the owner switching the Coordinator off must show that, not the last copy and "Retrying".
    assert.equal(failedReadReason({ state: 'failed', reason: "coordinator is switched off in NERV's tools" }), null);
    assert.equal(failedReadReason({ state: 'failed', reason: 'coordinator is not registered by its URL' }), null);
    assert.equal(failedReadReason({ state: 'failed', reason: 'runway is granted as write-external; …' }), null);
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

const STATUS = { route: 'status', key: '' };

describe('F-196-T01 reading through the last good copy', () => {
  it('answers a good read as it is and keeps it', async () => {
    const clock = fakeClock(Date.parse('2026-12-09T17:42:00.000Z'));
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    const reads = new LastGoodReads(cache, { clock, probe: { ...STATUS, read: async () => READY } });
    assert.deepEqual(await reads.read('graph', '{}', async () => READY), READY);
    assert.equal(cache.get('graph', '{}')?.readAt, '2026-12-09T17:42:00.000Z');
    assert.deepEqual(clock.pending(), [], 'nothing to retry');
    assert.equal(reads.down(), null);
  });

  it('answers a failed read with no copy as it is', async () => {
    const clock = fakeClock(0);
    const reads = new LastGoodReads(new LiveIndexCache(new DatabaseSync(':memory:')), { clock });
    assert.deepEqual(await reads.read('graph', '{}', async () => DOWN), DOWN);
  });

  it('answers a failed read with the copy marked stale; one probe retries at 30 s then up to 5 min, never the key', async () => {
    const clock = fakeClock(Date.parse('2026-12-09T17:42:00.000Z'));
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    let probes = 0;
    let up = false;
    const probe = { ...STATUS, read: async () => (probes++, up ? READY : DOWN) };
    const reads = new LastGoodReads(cache, { clock, probe });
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
    assert.deepEqual(reads.down(), { reason: DOWN.reason, since: '2026-12-09T17:54:00.000Z' });
    assert.deepEqual(clock.pending(), [30_000], 'the first probe in 30 s');
    // A second failed read while the probe waits does not add another.
    await reads.read('graph', '{}', failing);
    assert.deepEqual(clock.pending(), [30_000]);
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      await clock.fire();
      delays.push(...clock.pending());
    }
    assert.deepEqual(delays, [60_000, 120_000, 240_000, 300_000, 300_000], 'doubling, up to 5 min');
    assert.equal(probes, 5, 'each retry is one probe');
    assert.equal(calls, 2, 'the stale key is never read again by itself');
    // The index is back: the probe keeps its answer and stops; the graph key refreshes when it is read again.
    up = true;
    await clock.fire();
    assert.deepEqual(clock.pending(), []);
    assert.equal(reads.down(), null);
    assert.ok(cache.get('status', ''), 'the probe kept its answer');
    const back = { ...READY, snapshot: '2026-12-09T18:10:00.000Z' };
    assert.deepEqual(await reads.read('graph', '{}', async () => back), back, 'a good read is answered as it is');
    assert.equal(cache.get('graph', '{}')?.snapshot, '2026-12-09T18:10:00.000Z', 'and replaces the copy');
  });

  it('with many stale keys and nobody reading, only the probe reads the index', async () => {
    const clock = fakeClock(Date.parse('2026-12-09T17:42:00.000Z'));
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    let probes = 0;
    let keyReads = 0;
    const reads = new LastGoodReads(cache, { clock, probe: { ...STATUS, read: async () => (probes++, DOWN) } });
    for (let i = 0; i < 200; i++) await reads.read('search', `q${i}`, async () => ({ state: 'ready', hits: [] }));
    for (let i = 0; i < 200; i++)
      assert.ok(
        staleOf(
          await reads.read(
            'search',
            `q${i}`,
            async () => (keyReads++, { state: 'missing', reason: 'x', failed: true }),
          ),
        ),
      );
    assert.equal(clock.pending().length, 1, 'one probe, not one chain a key');
    // A day with the Coordinator down: 30 s, 1, 2, 4 min, then every 5 min.
    while (clock.now < Date.parse('2026-12-10T17:42:00.000Z')) await clock.fire();
    assert.equal(keyReads, 200, 'no key read again by itself');
    assert.ok(probes < 300, `about one probe every 5 minutes: ${probes}`);
  });

  it('a good read of any route ends the probe; without a probe nothing is retried', async () => {
    const clock = fakeClock(0);
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    const reads = new LastGoodReads(cache, { clock, probe: { ...STATUS, read: async () => DOWN } });
    await reads.read('graph', '{}', async () => READY);
    assert.ok(staleOf(await reads.read('graph', '{}', async () => DOWN)));
    assert.deepEqual(clock.pending(), [30_000]);
    await reads.read('areas', '', async () => ({ state: 'ready', areas: [], problems: [] }));
    assert.deepEqual(clock.pending(), [], 'the index answered');
    assert.equal(reads.down(), null);
    const alone = new LastGoodReads(cache, { clock });
    assert.ok(staleOf(await alone.read('graph', '{}', async () => DOWN)));
    assert.deepEqual(clock.pending(), []);
    assert.equal(alone.down()?.reason, DOWN.reason);
  });

  it('never serves a copy for a module switched off or not set up, and stops on close', async () => {
    const clock = fakeClock(0);
    const reads = new LastGoodReads(new LiveIndexCache(new DatabaseSync(':memory:')), {
      clock,
      probe: { ...STATUS, read: async () => DOWN },
    });
    await reads.read('graph', '{}', async () => READY);
    assert.deepEqual(await reads.read('graph', '{}', async () => ({ state: 'off' })), { state: 'off' });
    const off = { state: 'failed', reason: "coordinator is switched off in NERV's tools" };
    assert.deepEqual(await reads.read('graph', '{}', async () => off), off, 'switched off: said, not the copy');
    assert.ok(staleOf(await reads.read('graph', '{}', async () => DOWN)));
    reads.close();
    assert.deepEqual(clock.pending(), [], 'close cancels the probe');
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
    let off = false;
    let proposed = 0;
    Object.assign(store, {
      liveIndexGraph: async () =>
        off
          ? { state: 'failed', reason: "coordinator is switched off in NERV's tools" }
          : up
            ? { ...READY, graph }
            : DOWN,
      proposeNewRecord: async () => (proposed++, { ok: true, id: 'F-001', title: 'feat: Invented record' }),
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
    const post = async (path: string, body: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/live-index/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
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
      // Review of #1419: a PR-making propose waits for a fresh index on the server too, not only in the page.
      const propose = await post('records/propose', { repo: 'alpha', title: 'Invented record' });
      assert.equal(propose.status, 409);
      assert.match(propose.body.error as string, /^Waits for a fresh index: the Coordinator cannot be reached \(/);
      assert.equal(proposed, 0, 'nothing proposed while stale');
      up = true;
      assert.equal((await get('graph')).stale, undefined, 'a good read is answered fresh');
      assert.equal((await post('records/propose', { repo: 'alpha', title: 'Invented record' })).status, 200);
      assert.equal(proposed, 1);
      // The owner switches the Coordinator off: that is said, never the copy.
      off = true;
      assert.deepEqual(await get('graph'), { state: 'failed', reason: "coordinator is switched off in NERV's tools" });
    } finally {
      await new Promise((done) => {
        http.close(done);
        http.closeAllConnections();
      });
      store.close();
    }
  });
});

describe('F-196-T04 a late probe or one failing route never blocks proposals while the index is up', () => {
  const BROKEN = { state: 'failed', reason: 'work_graph raised an error', failed: true };

  it('a probe sent while the index was down that answers after a good read does not mark it down again', async () => {
    const clock = fakeClock(Date.parse('2026-12-10T18:00:00.000Z'));
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    let answerProbe: (a: unknown) => void = () => {};
    const probe = { ...STATUS, read: () => new Promise((done) => (answerProbe = done)) };
    const reads = new LastGoodReads(cache, { clock, probe });
    await reads.read('graph', '{}', async () => READY);
    await reads.read('graph', '{}', async () => DOWN);
    assert.equal(reads.down()?.reason, DOWN.reason);
    await clock.fire(); // the probe goes out while the index is down, and waits for its answer
    await reads.read('graph', '{}', async () => READY); // meanwhile a read reaches the index
    assert.equal(reads.down(), null);
    answerProbe(DOWN); // the late probe answers with what it saw before
    await new Promise((done) => setImmediate(done));
    assert.equal(reads.down(), null, 'the late answer does not mark the index down again');
    assert.deepEqual(clock.pending(), [], 'and schedules no probe');
  });

  it('one route failing on its own, with the index up, serves its copy and does not mark the index down', async () => {
    const clock = fakeClock(Date.parse('2026-12-10T18:00:00.000Z'));
    const cache = new LiveIndexCache(new DatabaseSync(':memory:'));
    const reads = new LastGoodReads(cache, { clock, probe: { ...STATUS, read: async () => READY } });
    await reads.read('graph', '{}', async () => READY);
    const answer = await reads.read('graph', '{}', async () => BROKEN);
    assert.equal(staleOf(answer)?.reason, BROKEN.reason, 'the route still shows its copy');
    assert.equal(reads.down(), null, 'the index answered the probe: it is up');
    assert.deepEqual(clock.pending(), []);
    // With the probe failing too, the index is down.
    const both = new LastGoodReads(cache, { clock, probe: { ...STATUS, read: async () => DOWN } });
    await both.read('graph', '{}', async () => BROKEN);
    assert.equal(both.down()?.reason, BROKEN.reason);
    assert.deepEqual(clock.pending(), [30_000]);
  });

  it('across HTTP: a broken graph tool does not answer 409 to every proposal', async () => {
    const store = new Store(':memory:');
    let proposed = 0;
    Object.assign(store, {
      liveIndex: async () => READY,
      liveIndexGraph: async () => BROKEN,
      proposeNewRecord: async () => (proposed++, { ok: true, id: 'F-001', title: 'feat: Invented record' }),
    });
    const token = 't'.repeat(32);
    const http = makeServer(store, token);
    await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
    const port = (http.address() as { port: number }).port;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    try {
      await fetch(`http://127.0.0.1:${port}/api/live-index/graph`, { headers }).then((r) => r.json());
      const r = await fetch(`http://127.0.0.1:${port}/api/live-index/records/propose`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ repo: 'alpha', title: 'Invented record' }),
      });
      assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
      assert.equal(proposed, 1);
    } finally {
      await new Promise((done) => {
        http.close(done);
        http.closeAllConnections();
      });
      store.close();
    }
  });
});
