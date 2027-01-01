// F-130-T01: the workspace Session and LiveFeed services, against the real API (the join) and with fakes for the
// sign-in rules. An unchanged poll keeps every signal value by identity, so Angular redraws nothing (B-144).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computed } from '@angular/core';
import { RpcFault } from '../src/rpc.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { FALLBACK_POLL_MS, LiveFeed, MAX_BACKOFF_MS, STREAM_SAFETY_MS, type FeedTimers } from '../web/src/live-feed.ts';
import { waitingText } from '../src/service-waiting.ts';
import { oneAtATime } from '../web/src/one-at-a-time.ts';
import { RequestError, Session, spread, takeLoginCode, type SessionDeps } from '../web/src/session.ts';

const noTimers: FeedTimers = { set: () => null, clear: () => {} };

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

function deps(over: Partial<SessionDeps> = {}): SessionDeps & { app: ReturnType<typeof memoryStorage> } {
  const app = memoryStorage();
  return {
    app,
    fetch: async () => new Response('{}', { status: 500 }),
    appStorage: () => app,
    tabStorage: () => memoryStorage(),
    installed: false,
    userAgent: 'Mozilla/5.0 (Macintosh)',
    ...over,
  };
}

test('F-130-T01: the live feed reads the real API and an unchanged poll changes no value', async () => {
  const store = new Store(':memory:');
  const token = 'f'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const http: typeof fetch = (input, init) => fetch(origin + String(input), init);
  try {
    const first = store.ledger.openSortie('owner', 'Neutral sortie one', 'trusted');
    store.runAction(store.ledger.openSortie('owner', 'Neutral sortie two', 'trusted'), {
      tool: 'reminders.add',
      args: { title: 'Neutral reminder', due: '2099-01-01T00:00:00Z' },
      stage: 'prototype',
    });
    const session = new Session(deps({ fetch: http }));
    await session.signIn(token);
    const feed = new LiveFeed(session, http, noTimers, '2026-11-25T00:00:00.000Z');
    const count = computed(() => feed.sorties().length + feed.approvals().length);
    await feed.refresh();
    assert.equal(feed.sorties().length, 2);
    assert.equal(feed.approvals().length, 1, 'the reminder waits for approval');
    assert.ok(feed.history(), 'the fallback history page was read');
    assert.equal(feed.problem(), null);
    assert.equal(count(), 3);

    const sorties = feed.sorties(),
      approvals = feed.approvals(),
      history = feed.history();
    await feed.refresh();
    assert.equal(feed.sorties(), sorties, 'unchanged sorties keep their list');
    assert.equal(feed.approvals(), approvals, 'unchanged approvals keep their list');
    assert.equal(feed.history(), history, 'an equal history keeps its value');

    store.ledger.close(first, 'done');
    await feed.refresh();
    assert.notEqual(feed.sorties(), sorties, 'a closed sortie changes the list');
    const closed = feed.sorties().find((s) => s.realId === first)!;
    const other = feed.sorties().find((s) => s.realId !== first)!;
    assert.equal(closed.status, 'done');
    assert.equal(
      other,
      sorties.find((s) => s.realId === other.realId),
      'the unchanged row keeps its object',
    );
  } finally {
    server.close();
    store.close();
  }
});

/** Timers the test runs by hand: what is scheduled, and after how long. */
function manualTimers() {
  const due = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  const timers: FeedTimers = {
    set: (run, ms) => (due.set(++next, { run, ms }), next),
    clear: (h) => void due.delete(h as number),
  };
  return { timers, due };
}

/** Lets chained reads (a refresh asked for during a read) finish. */
const settle = () => new Promise((done) => setTimeout(done, 5));

const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

async function feedWith(fetcher: typeof fetch, timers: FeedTimers = noTimers) {
  const session = new Session(deps({ fetch: fetcher }));
  await session.signIn('t'.repeat(32));
  return { session, feed: new LiveFeed(session, fetcher, timers, '2026-11-25T00:00:00.000Z') };
}

test('B-641: the first read starts with the stream, not before its place is given; without a place it still reads', async () => {
  for (const given of [true, false]) {
    const asked: string[] = [];
    const http: typeof fetch = async (input) => {
      asked.push(String(input).split('?')[0]!);
      return new Response('[]', { status: String(input).includes('/stream') ? 503 : 200 });
    };
    const session = new Session(deps({ fetch: http }));
    await session.signIn('t'.repeat(32));
    let give = () => {};
    const turn = new Promise<void>((done) => (give = done));
    const place = async (read: () => Promise<void>) => {
      await turn;
      if (given) await read();
    };
    const feed = new LiveFeed(session, http, noTimers, '2026-11-25T00:00:00.000Z', place);
    asked.length = 0;
    feed.start();
    await settle();
    // What changes between an earlier read and the stream's start would be missed: its first word reads nothing.
    assert.equal(asked.length, 0, 'nothing is read before the stream can start');
    give();
    await settle();
    assert.ok(asked.includes('/api/approvals'));
    assert.equal(asked.includes('/api/dashboard/stream'), given);
    feed.stop();
  }
});

test("B-300-T01: a page load reads each page once: the stream's first refresh does not read again", async () => {
  const store = new Store(':memory:');
  const token = 'f'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const reads = new Map<string, number>();
  const http: typeof fetch = (input, init) => {
    const page = String(input).split('?')[0]!;
    reads.set(page, (reads.get(page) ?? 0) + 1);
    return fetch(origin + String(input), init);
  };
  const pages = () => Object.fromEntries([...reads].filter(([p]) => !p.endsWith('/stream')));
  const once = { '/api/sorties': 1, '/api/approvals': 1, '/api/doctor': 1, '/api/dashboard/history': 1 };
  const session = new Session(deps({ fetch: http }));
  await session.signIn(token);
  const feed = new LiveFeed(session, http, noTimers, '2026-11-25T00:00:00.000Z');
  try {
    reads.clear();
    feed.start();
    await until(() => feed.mode() === 'stream' && !!feed.history());
    // The stream's first tick always says refresh (the client has no revision yet): wait past it and one more tick.
    await new Promise((done) => setTimeout(done, 1200));
    assert.deepEqual(pages(), once, 'one read of each page at load');
    // B-300-T02: a change reads only the pages whose answer changed.
    reads.clear();
    const opened = store.ledger.openSortie('owner', 'Neutral sortie', 'trusted');
    await until(() => feed.sorties().length === 1);
    await new Promise((done) => setTimeout(done, 1200));
    // F-130-T26: a read of the sorties page also keeps an open sortie's trace current, once.
    assert.deepEqual(
      pages(),
      { '/api/sorties': 1, [`/api/sorties/${opened}/events`]: 1 },
      'a new sortie reads the sorties page, and its trace, only',
    );

    reads.clear();
    store.add('Neutral reminder', '2099-01-01T00:00:00Z');
    await until(() => (feed.history()?.reminders.length ?? 0) === 1);
    await new Promise((done) => setTimeout(done, 1200));
    assert.deepEqual(pages(), { '/api/dashboard/history': 1 }, 'a reminder added reads the history page only');

    reads.clear();
    const two = store.ledger.openSortie('owner', 'Neutral sortie two', 'trusted');
    store.runAction(two, {
      tool: 'reminders.add',
      args: { title: 'Neutral waiting reminder', due: '2099-01-02T00:00:00Z' },
      stage: 'prototype',
    });
    await until(() => feed.approvals().length === 1);
    await new Promise((done) => setTimeout(done, 1200));
    assert.deepEqual(
      pages(),
      {
        '/api/sorties': 1,
        '/api/approvals': 1,
        // F-130-T33 (deliberate): the card is also a new message, and the history page now names the newest one.
        '/api/dashboard/history': 1,
        [`/api/sorties/${opened}/events`]: 1,
        [`/api/sorties/${two}/events`]: 1,
      },
      'a new approval card reads approvals, the newest message, and sorties whose summary changed with their open traces, only',
    );
  } finally {
    feed.stop();
    server.closeAllConnections();
    server.close();
    store.close();
  }
});

test("B-427-T01: a new event on an open sortie reaches the trace within a stream tick, reading that sortie's events only", async () => {
  const store = new Store(':memory:');
  const token = 'f'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const reads = new Map<string, number>();
  const http: typeof fetch = (input, init) => {
    const page = String(input).split('?')[0]!;
    reads.set(page, (reads.get(page) ?? 0) + 1);
    return fetch(origin + String(input), init);
  };
  const session = new Session(deps({ fetch: http }));
  await session.signIn(token);
  // No timers: the safety read never runs, so only the stream can bring the event in.
  const feed = new LiveFeed(session, http, noTimers, '2026-11-25T00:00:00.000Z');
  try {
    const opened = store.ledger.openSortie('owner', 'Neutral sortie', 'trusted');
    feed.start();
    await until(() => feed.mode() === 'stream' && feed.sorties().length === 1 && feed.trace().length > 0);
    await new Promise((done) => setTimeout(done, 1200));
    const before = feed.trace().length;
    reads.clear();
    store.ledger.remoteResult(opened, {
      base: 'neutral-base',
      tool: 'neutral.tool',
      outcome: 'ok',
      text: 'Neutral line',
    });
    await until(() => feed.trace().length > before);
    await new Promise((done) => setTimeout(done, 1200));
    assert.deepEqual(
      Object.fromEntries(reads),
      { [`/api/sorties/${opened}/events`]: 1 },
      "the sortie's events are read, no other page",
    );
  } finally {
    feed.stop();
    server.closeAllConnections();
    server.close();
    store.close();
  }
});

test('B-300-T02: partial refreshes never push back the full safety read; the fallback poll reads every page', async () => {
  const reads: string[] = [];
  let push: (text: string) => void = () => {};
  let end: () => void = () => {};
  const fetcher: typeof fetch = async (input) => {
    const path = String(input);
    if (path.startsWith('/api/dashboard/stream')) {
      assert.match(path, /\?since=2026-11-25T00%3A00%3A00\.000Z$/, 'the stream is told the history page asked for');
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          push = (text) => c.enqueue(new TextEncoder().encode(text));
          end = () => c.close();
        },
      });
      return new Response(body, { status: 200 });
    }
    reads.push(path.split('?')[0]!);
    const body = path.includes('history')
      ? { delivered: 0, pending: 0, brief: null }
      : path.includes('doctor')
        ? {}
        : [];
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const { timers, due } = manualTimers();
  const { feed } = await feedWith(fetcher, timers);
  const safety = () => [...due.entries()].filter(([, d]) => d.ms === STREAM_SAFETY_MS);
  try {
    feed.start();
    await until(() => feed.mode() === 'stream' && reads.length === 4);
    push(': connected\n\nevent: refresh\ndata: {"parts":["sorties","approvals","history","doctor"]}\n\n');
    await settle();
    assert.equal(reads.length, 4, 'the first refresh after the load reads nothing more');
    const [timer] = safety();
    assert.ok(timer, 'the safety read is due');
    for (let i = 0; i < 3; i++) {
      reads.length = 0;
      push('event: refresh\ndata: {"parts":["approvals"]}\n\n');
      await settle();
      assert.deepEqual(reads, ['/api/approvals'], 'a partial refresh reads its page only');
      assert.deepEqual(safety(), [timer], 'and leaves the safety read where it was');
    }
    reads.length = 0;
    due.delete(timer[0]);
    timer[1].run();
    await settle();
    assert.deepEqual(reads.sort(), ['/api/approvals', '/api/dashboard/history', '/api/doctor', '/api/sorties']);
    assert.equal(safety().length, 1, 'a full read sets the next safety read');

    end();
    await until(() => feed.mode() === 'poll');
    reads.length = 0;
    const [poll] = [...due.entries()].filter(([, d]) => d.ms === FALLBACK_POLL_MS);
    assert.ok(poll, 'the fallback poll is due');
    due.delete(poll[0]);
    poll[1].run();
    await settle();
    assert.deepEqual(reads.sort(), ['/api/approvals', '/api/dashboard/history', '/api/doctor', '/api/sorties']);
  } finally {
    feed.stop();
  }
});

test('B-659: a stream refused with 401 ends the session at once, without waiting for the next poll', async () => {
  const fetcher: typeof fetch = async (input) => {
    const path = String(input);
    if (path.startsWith('/api/dashboard/stream')) return new Response('{}', { status: 401 });
    return new Response(path.includes('history') ? '{"delivered":0,"pending":0,"brief":null}' : '[]', { status: 200 });
  };
  const { session, feed } = await feedWith(fetcher, manualTimers().timers);
  try {
    feed.start();
    await until(() => session.ended() === 'session');
    assert.equal(session.token(), '');
  } finally {
    feed.stop();
  }
});

test('B-300-T02 review: after a failed partial read the next refresh reads every page; the banner stays until it succeeds', async () => {
  const reads: string[] = [];
  let push: (text: string) => void = () => {};
  let failApprovals = false;
  const fetcher: typeof fetch = async (input) => {
    const path = String(input);
    if (path.startsWith('/api/dashboard/stream')) {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          push = (text) => c.enqueue(new TextEncoder().encode(text));
        },
      });
      return new Response(body, { status: 200 });
    }
    reads.push(path.split('?')[0]!);
    if (failApprovals && path.includes('approvals'))
      return new Response('{"error":"Database is locked."}', { status: 500 });
    const body = path.includes('history')
      ? { delivered: 0, pending: 0, brief: null }
      : path.includes('doctor')
        ? {}
        : [];
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const { timers } = manualTimers();
  const { feed } = await feedWith(fetcher, timers);
  const event = (parts: string[]) => `event: refresh\ndata: ${JSON.stringify({ parts })}\n\n`;
  try {
    feed.start();
    await until(() => feed.mode() === 'stream' && reads.length === 4);
    push(event(['sorties', 'approvals', 'history', 'doctor']));
    await settle();
    failApprovals = true;
    push(event(['approvals']));
    await settle();
    assert.equal(feed.problem()?.kind, 'server', 'the failed read shows');

    reads.length = 0;
    push(event(['sorties']));
    await settle();
    assert.ok(reads.includes('/api/approvals'), 'the failed page is read again with the next refresh');
    assert.equal(feed.problem()?.kind, 'server', 'the banner stays while it still fails');

    failApprovals = false;
    reads.length = 0;
    push(event(['sorties']));
    await settle();
    assert.ok(reads.includes('/api/approvals'));
    assert.equal(feed.problem(), null, 'cleared once the failed page is read again');
  } finally {
    feed.stop();
  }
});

async function until(ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
}

test('F-130-T01 review: a 401 sends the dashboard back to the sign-in box', async () => {
  const { session, feed } = await feedWith(reply(401, { error: 'Unauthorized' }));
  feed.start();
  await feed.refresh();
  assert.equal(session.token(), '', 'the credential is dropped');
  assert.equal(session.ended(), 'session');
  assert.equal(feed.mode(), 'idle', 'the feed stops');
});

test('B-641: a refused page goes back to the sign-in box with a place, without one, and once its stream is ended', async () => {
  for (const how of ['place', 'no place', 'ended'] as const) {
    let refused = false;
    let endStream = () => {};
    const http: typeof fetch = async (input) => {
      if (refused) return new Response('{"error":"Unauthorized"}', { status: 401 });
      if (!String(input).includes('/stream')) return new Response('[]');
      return new Response(new ReadableStream({ start: (c) => void (endStream = () => c.close()) }));
    };
    const session = new Session(deps({ fetch: http }));
    await session.signIn('t'.repeat(32));
    const due = new Set<() => void>();
    const timers: FeedTimers = {
      set: (run) => (due.add(run), run),
      clear: (run) => void due.delete(run as () => void),
    };
    const feed = new LiveFeed(session, http, timers, '2026-11-25T00:00:00.000Z', async (read) => {
      if (how !== 'no place') await read();
    });
    refused = how !== 'ended';
    feed.start();
    await settle();
    if (how === 'ended') {
      assert.equal(session.ended(), '', 'signed in while the stream runs');
      refused = true;
      endStream();
      await settle();
      for (const run of [...due]) run();
      await settle();
    }
    assert.equal(session.ended(), 'session', how);
    assert.equal(feed.mode(), 'idle', how);
    feed.stop();
  }
});

test("F-130-T01 review: 403 and 5xx keep the status and the server's message; no reply says not reached", async () => {
  for (const [status, error] of [
    [403, 'Placement commands require the local admin token.'],
    [500, 'Database is locked.'],
    [503, 'Dashboard stream capacity reached.'],
  ] as const) {
    const { session, feed } = await feedWith(reply(status, { error }));
    await feed.refresh();
    assert.deepEqual(feed.problem(), { kind: 'server', status, message: error }, String(status));
    assert.ok(session.token(), 'the session stays');
  }
  const { feed } = await feedWith(async () => {
    throw new TypeError('fetch failed');
  });
  await feed.refresh();
  assert.deepEqual(feed.problem(), { kind: 'offline' });
});

/** A signed-in session whose service answers "it waits" `busy` times, then `value`; `waits` holds each pause. */
async function busySession(busy: number, value: unknown = { ok: true }) {
  const asked: string[] = [],
    waits: number[] = [];
  const session: Session = new Session(
    deps({
      fetch: async (input, init) => {
        asked.push(`${init?.method ?? 'GET'} ${String(input)}`);
        return busy-- > 0
          ? new Response(JSON.stringify({ error: 'Process queue is full.', waiting: true }), { status: 503 })
          : new Response(JSON.stringify(value));
      },
      pause: async (ms) => {
        waits.push(ms);
        // At the start of the pause: a sign-out or another page clears the line at once.
        if (waits.length === 1) assert.equal(session.waiting(), true, 'the page can say that it waits');
        await new Promise((done) => setImmediate(done));
      },
    }),
  );
  await session.signIn('a'.repeat(32));
  return { session, asked, waits };
}

async function untilWaiting(session: Session) {
  for (let turn = 0; turn < 100 && !session.waiting(); turn++) await new Promise((done) => setImmediate(done));
  assert.equal(session.waiting(), true);
}

test('B-436-T06: the service answers a call its full queue refused with 503 and says it waits, and the page then reads it', async () => {
  const store = new Store(':memory:');
  let full = 2;
  const modules = async () => {
    if (full-- > 0) throw new RpcFault(-32004, 'Process queue is full.');
    return [];
  };
  const token = 'f'.repeat(32);
  const server = makeServer(Object.assign(store, { modules }), token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const refused = await fetch(origin + '/api/modules', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(refused.status, 503);
    assert.deepEqual(await refused.json(), { error: 'Process queue is full.', waiting: true });
    const session = new Session(
      deps({ fetch: (input, init) => fetch(origin + String(input), init), pause: async () => {} }),
    );
    await session.signIn(token);
    assert.deepEqual(await session.request('modules'), { modules: [] });
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  }
});

test('B-436-T06: a read that meets a full service queue waits and tries again by itself until it is answered', async () => {
  const { session, asked, waits } = await busySession(7);
  assert.deepEqual(await session.request('modules'), { ok: true });
  assert.equal(asked.length, 8);
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  assert.equal(session.waiting(), false, 'the line goes away once it is answered');
});

test('B-546-T01: retryRead asks again after a failed read with the growing pause up to 15 s', async () => {
  const waits: number[] = [];
  const failures: (() => Promise<Response>)[] = [
    async () => new Response('{"error":"boom"}', { status: 500 }),
    async () => new Response('{"error":"bad"}', { status: 400 }),
    async () => new Response('{"error":"gateway"}', { status: 502 }),
    async () => {
      throw new TypeError('fetch failed');
    },
    async () => new Response('{"error":"busy"}', { status: 503 }),
    async () => new Response('{"error":"timeout"}', { status: 504 }),
    async () => new Response('{"error":"boom"}', { status: 500 }),
  ];
  let asked = 0;
  const session: Session = new Session(
    deps({
      fetch: async () => {
        const fail = failures[asked++];
        return fail ? fail() : new Response(JSON.stringify({ modules: [] }));
      },
      pause: async (ms) => {
        waits.push(ms);
        assert.equal(session.waiting(), false, 'a non-queue failure does not show the full-queue banner');
      },
    }),
  );
  await session.signIn('a'.repeat(32));
  assert.deepEqual(await session.retryRead('modules'), { modules: [] });
  assert.equal(asked, 8);
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
});

test('B-546-T01: retryRead joins reads, waits while hidden, and stops on sign-out or 401/403/404', async () => {
  let show = () => {};
  let shown = new Promise<void>((done) => (show = done));
  let asked = 0;
  let fail = true;
  const session = new Session(
    deps({
      fetch: async () => {
        asked++;
        if (fail) return new Response('{"error":"boom"}', { status: 500 });
        return new Response(JSON.stringify({ modules: [] }));
      },
      pause: async () => {},
      shown: () => shown,
    }),
  );
  await session.signIn('a'.repeat(32));
  const first = session.retryRead('modules');
  const second = session.retryRead('modules');
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(asked, 1, 'concurrent reads share one request and wait while hidden');
  fail = false;
  show();
  assert.deepEqual(await Promise.all([first, second]), [{ modules: [] }, { modules: [] }]);
  assert.equal(asked, 2);

  // Sign-out stops a retrying read; a new sign-in does not join it.
  fail = true;
  shown = new Promise<void>((done) => (show = done));
  const old = session.retryRead('modules').catch((e: RequestError) => e.status);
  await new Promise((done) => setTimeout(done, 20));
  session.end();
  await session.signIn('b'.repeat(32));
  fail = false;
  show();
  assert.deepEqual(await session.retryRead('modules'), { modules: [] });
  assert.equal(await old, 500);

  // 401, 403 and 404 stop without retrying.
  for (const status of [401, 403, 404]) {
    let tries = 0;
    const waits: number[] = [];
    const stopped = new Session(
      deps({
        fetch: async () => (tries++, new Response('{"error":"no"}', { status })),
        pause: async (ms) => void waits.push(ms),
      }),
    );
    await stopped.signIn('c'.repeat(32));
    await assert.rejects(stopped.retryRead('modules'), (e) => e instanceof RequestError && e.status === status);
    assert.equal(tries, 1);
    assert.equal(waits.length, 0);
  }
});

test('B-609: a read with a time limit that waits for a full queue has one on each try, so it ends', async (t) => {
  const limits: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    limits.push(ms);
    const limit = new AbortController();
    setTimeout(() => limit.abort(new DOMException('late', 'TimeoutError')), 5);
    return limit.signal;
  });
  const tries: (AbortSignal | null | undefined)[] = [];
  const session = new Session(
    deps({
      pause: async () => {},
      fetch: async (_input, init) => {
        if (tries.push(init?.signal) % 2) return Response.json({ error: 'full', waiting: true }, { status: 503 });
        if (!init?.signal) return Response.json({ answered: true });
        return new Promise((_done, fail) =>
          init.signal!.addEventListener('abort', () => fail(init.signal!.reason as Error)),
        );
      },
    }),
  );
  await assert.rejects(session.request('live-index/merged', { signal: new AbortController().signal }), RequestError);
  assert.deepEqual(limits, [2 * 60_000]);
  // A read without one waits as long as it takes.
  assert.deepEqual(await session.request('approvals'), { answered: true });
  assert.equal(limits.length, 1);
});

test('B-436-T06: the same read asked again while it waits joins it', async () => {
  const { session, asked } = await busySession(2);
  const first = session.request('modules');
  await untilWaiting(session);
  assert.deepEqual(await Promise.all([first, session.request('modules')]), [{ ok: true }, { ok: true }]);
  assert.equal(asked.length, 3);
});

test('B-436-T06: a write is never repeated by itself, and a sign-out ends the wait', async () => {
  const write = await busySession(1);
  await assert.rejects(
    write.session.request('modules/x', { method: 'PUT', body: '{}' }),
    (e) => e instanceof RequestError && e.status === 503,
  );
  assert.equal(write.asked.length, 1);
  const read = await busySession(99);
  const waiting = read.session.request('modules');
  await untilWaiting(read.session);
  read.session.end();
  await assert.rejects(waiting, (e) => e instanceof RequestError && e.status === 503);
  assert.equal(read.session.waiting(), false);
});

test('B-436-T07: a read the service gave up on after 5 s is asked again by the page; a write is not', async () => {
  const store = new Store(':memory:');
  let late = 0;
  const giveUp = async () => {
    if (late-- > 0) throw new RpcFault(-32001, 'nervous modules timed out after 5000 ms; outcome may be unknown.');
    return [];
  };
  const token = 'f'.repeat(32);
  const server = makeServer(Object.assign(store, { modules: giveUp, setModule: giveUp }), token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let asked = 0;
  const session = new Session(
    deps({ fetch: (input, init) => (asked++, fetch(origin + String(input), init)), pause: async () => {} }),
  );
  try {
    await session.signIn(token);
    late = 2;
    assert.deepEqual(await session.request('modules'), { modules: [] });
    assert.equal(asked, 3);
    late = 1;
    await assert.rejects(
      session.request('modules/x', { method: 'PUT', body: '{"on":true}' }),
      (e) => e instanceof RequestError && e.status === 400 && /outcome may be unknown/.test(e.message),
    );
    assert.equal(asked, 4);
    late = 99;
    await assert.rejects(
      session.request('modules'),
      (e) => e instanceof RequestError && e.status === 503 && e.message === 'NERV did not answer in time.',
    );
    assert.equal(asked, 10, 'the first read and five more');
    assert.equal(session.waiting(), false);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  }
});

test('B-436-T07 review: once a read was late, a full queue counts too, so the read ends', async () => {
  let asked = 0;
  const session = new Session(
    deps({
      fetch: async () =>
        new Response(JSON.stringify({ error: 'x', waiting: true, ...(++asked === 1 ? { late: true } : {}) }), {
          status: 503,
        }),
      pause: async () => {
        if (asked > 50) throw new Error('it never ends');
      },
    }),
  );
  await session.signIn('a'.repeat(32));
  await assert.rejects(session.request('modules'), /NERV did not answer in time\./);
  assert.equal(asked, 6);
});

test('B-436-T06 review: a new sign-in never joins a read that waits for the old one', async () => {
  let full = true;
  const session: Session = new Session(
    deps({
      fetch: async () =>
        full
          ? new Response(JSON.stringify({ error: 'Process queue is full.', waiting: true }), { status: 503 })
          : new Response('{"ok":true}'),
      pause: () => new Promise((done) => setTimeout(done, 20)),
    }),
  );
  await session.signIn('a'.repeat(32));
  const old = session.request('modules').catch((e: RequestError) => e.status);
  await untilWaiting(session);
  session.end();
  assert.equal(session.waiting(), false, 'nothing waits once signed out');
  await session.signIn('b'.repeat(32));
  full = false;
  assert.deepEqual(await session.request('modules'), { ok: true });
  assert.equal(await old, 503);
});

test('B-436-T06 review: a hidden page asks nothing until it is shown again, and tabs do not ask together', async () => {
  let show = () => {};
  const shown = new Promise<void>((done) => (show = done));
  let asked = 0;
  const session: Session = new Session(
    deps({
      fetch: async () =>
        ++asked === 1
          ? new Response(JSON.stringify({ error: 'Process queue is full.', waiting: true }), { status: 503 })
          : new Response('{"ok":true}'),
      pause: () => new Promise((done) => setTimeout(done, 5)),
      shown: () => shown,
    }),
  );
  await session.signIn('a'.repeat(32));
  const read = session.request('modules');
  await untilWaiting(session);
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(asked, 1);
  show();
  assert.deepEqual(await read, { ok: true });
  assert.deepEqual([spread(1000, 0), spread(1000, 0.5), spread(15_000, 1)], [1000, 1125, 18_750]);
});

test('B-436-T06 review: polls that pile up on a waiting read act on its one answer once', async () => {
  let free = () => {};
  const pause = new Promise<void>((done) => (free = done));
  let asked = 0;
  const session: Session = new Session(
    deps({
      fetch: async () =>
        ++asked === 1
          ? new Response(JSON.stringify({ error: 'Process queue is full.', waiting: true }), { status: 503 })
          : new Response('[{"sequence":1}]'),
      pause: () => pause,
    }),
  );
  await session.signIn('a'.repeat(32));
  let saves = 0;
  const poll = oneAtATime(async () => {
    await session.request('sorties/x/events?after=0');
    saves++;
  });
  const polls = Array.from({ length: 20 }, () => poll());
  free();
  await Promise.all(polls);
  assert.equal(saves, 1);
  await poll();
  assert.equal(saves, 2, 'the next turn polls again');
});

test('B-436-T06 review: the line goes when the owner leaves the page that asked, and comes back only for the new page', async () => {
  const { session } = await busySession(3);
  const old = session.request('modules');
  await untilWaiting(session);
  session.leavePage();
  assert.equal(session.waiting(), false);
  const joined = session.request('modules');
  assert.equal(session.waiting(), true, 'the new page asks for the same');
  assert.deepEqual(await Promise.all([old, joined]), [{ ok: true }, { ok: true }]);
  assert.equal(session.waiting(), false);
});

test('B-436-T06 review: only a read is told to ask again: a write may have done part of its work', async () => {
  const store = new Store(':memory:');
  const add = async () => {
    throw new RpcFault(-32004, 'Process queue is full.');
  };
  const token = 'f'.repeat(32);
  const server = makeServer(Object.assign(store, { add }) as never, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/reminders`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      body: '{"title":"Neutral reminder","due":"2099-01-01T00:00:00Z"}',
    });
    assert.deepEqual([answer.status, await answer.json()], [400, { error: 'Process queue is full.' }]);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  }
});

test('B-436-T06: the page says what waits, in English and Italian', () => {
  assert.equal(
    waitingText('en'),
    'NERV is busy: this page waits for its turn to be read. It tries again by itself; you do not need to reload.',
  );
  assert.equal(
    waitingText('it'),
    'NERV è occupato: questa pagina aspetta il suo turno per essere letta. Riprova da sola; non serve ricaricarla.',
  );
});

test("F-130-T01 review: a 401 on a page is the caller's to decide; Session keeps the token", async () => {
  const session = new Session(deps({ fetch: reply(401, { error: 'Unauthorized' }) }));
  await session.signIn('a'.repeat(32));
  await assert.rejects(session.request('doctor'), (e) => e instanceof RequestError && e.status === 401);
  assert.equal(session.token(), 'a'.repeat(32), 'Nodo keeps an admin token after a 401, as before');
});

test('F-130-T01 review: failed reads back off up to a minute; a good read resets it', async () => {
  let fail = true;
  const fetcher: typeof fetch = async (input) => {
    if (fail) throw new TypeError('fetch failed');
    const path = String(input);
    const body = path.includes('history')
      ? { delivered: 0, pending: 0, brief: null }
      : path.includes('doctor')
        ? {}
        : [];
    return new Response(JSON.stringify(body), { status: path.includes('stream') ? 404 : 200 });
  };
  const { timers, due } = manualTimers();
  const { feed } = await feedWith(fetcher, timers);
  feed.start();
  await settle();
  const waits = () => [...due.values()].filter((d) => d.ms >= FALLBACK_POLL_MS).map((d) => d.ms);
  const seen: number[] = [];
  for (let i = 0; i < 6; i++) {
    seen.push(Math.max(...waits()));
    await feed.refresh();
    await settle();
  }
  assert.deepEqual(seen.slice(0, 5), [10_000, 20_000, 40_000, MAX_BACKOFF_MS, MAX_BACKOFF_MS]);
  fail = false;
  await feed.refresh();
  await settle();
  assert.equal(feed.problem(), null);
  assert.ok(waits().includes(FALLBACK_POLL_MS), 'back to the normal poll after a good read');
  feed.stop();
});

test('F-130-T01 review: a hidden page reads nothing and resumes when visible', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async (input) => {
    calls++;
    const path = String(input);
    const body = path.includes('history')
      ? { delivered: 0, pending: 0, brief: null }
      : path.includes('doctor')
        ? {}
        : [];
    return new Response(JSON.stringify(body), { status: path.includes('stream') ? 404 : 200 });
  };
  const { timers, due } = manualTimers();
  const { feed } = await feedWith(fetcher, timers);
  feed.start();
  await settle();
  feed.pause();
  assert.equal(due.size, 0, 'no timer left while hidden');
  assert.equal(feed.mode(), 'paused');
  const before = calls;
  await feed.refresh();
  await settle();
  assert.equal(calls, before + 4, 'an explicit refresh still reads');
  assert.equal(due.size, 0, 'but schedules nothing while hidden');
  feed.resume();
  await new Promise((done) => setTimeout(done, 10));
  assert.ok(calls > before + 4, 'visible again: it reads and reconnects');
  assert.ok(due.size > 0, 'and schedules again');
  feed.stop();
});

test('F-130-T01: sign-in rules: sessions and admin tokens in memory, pairing only installed', async () => {
  const exchanged = deps({
    fetch: async () => new Response(JSON.stringify({ token: 'session-token' }), { status: 200 }),
  });
  const a = new Session(exchanged);
  assert.equal(await a.start('a'.repeat(32)), null);
  assert.equal(a.token(), 'session-token');
  assert.equal(exchanged.app.map.size, 0, 'a dashboard session stays in memory: a reload asks again');

  const admin = deps();
  const b = new Session(admin);
  await b.signIn('x'.repeat(32));
  assert.equal(b.token(), 'x'.repeat(32));
  assert.equal(admin.app.map.size, 0, 'the admin token is never stored');

  let called = false;
  const tab = deps({ fetch: async () => ((called = true), new Response('{}')) });
  assert.equal(await new Session(tab).signIn('ABCD-2345'), 'installed-only');
  assert.equal(called, false, 'a tab refuses a pairing code before any request');

  const installed = deps({
    installed: true,
    fetch: async () => new Response(JSON.stringify({ token: 'device-token' }), { status: 200 }),
  });
  const c = new Session(installed);
  assert.equal(await c.signIn('ABCD-2345'), null);
  assert.equal(c.paired(), true);
  assert.equal(installed.app.getItem('nerv.device'), 'device-token');
  const relaunch = new Session(installed);
  await relaunch.start(null);
  assert.equal(relaunch.token(), 'device-token', 'the installed app signs itself in');

  const refused = deps({ fetch: async () => new Response('{}', { status: 400 }) });
  const d = new Session(refused);
  assert.equal(await d.start('b'.repeat(32)), 'code');
  assert.equal(d.startFailure(), 'code');
});

test('F-130-T01: the login code leaves the address before the app starts', () => {
  let replaced = '';
  const win = {
    location: { hash: '#code=' + 'c'.repeat(32), pathname: '/full', search: '' },
    history: { replaceState: (_s: unknown, _t: string, url: string) => void (replaced = url) },
  } as unknown as Pick<Window, 'location' | 'history'>;
  assert.equal(takeLoginCode(win), 'c'.repeat(32));
  assert.equal(replaced, '/full');
  assert.equal(takeLoginCode({ ...win, location: { ...win.location, hash: '#other' } } as typeof win), null);
});

test('F-130-T26: the live feed loads the sortie events of the trace from the real API, only the new ones', async () => {
  const store = new Store(':memory:');
  const token = 'f'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const http: typeof fetch = (input, init) => fetch(origin + String(input), init);
  try {
    const open = store.ledger.openSortie('owner', 'Neutral open sortie', 'trusted');
    const ended = store.ledger.openSortie('owner', 'Neutral ended sortie', 'trusted');
    store.ledger.reply(ended, 'Neutral answer');
    store.ledger.close(ended, 'done');
    const session = new Session(deps({ fetch: http }));
    await session.signIn(token);
    const feed = new LiveFeed(session, http, noTimers, '2026-11-25T00:00:00.000Z');
    await feed.refresh();
    const first = feed.trace();
    assert.ok(
      first.some((e) => e.sortieId === ended && e.kind === 'misato.reply'),
      'the first read loads the newest sorties',
    );

    await feed.refresh();
    assert.equal(feed.trace(), first, 'no new events keep the same array');

    store.ledger.reply(open, 'Still open answer');
    store.ledger.reply(ended, 'Ignored after the first read');
    await feed.refresh();
    const replies = feed
      .trace()
      .filter((e) => e.kind === 'misato.reply')
      .map((e) => e.payload);
    assert.deepEqual(
      replies.map((p) => (p as { text: string }).text),
      ['Neutral answer', 'Still open answer'],
      'later reads keep only the open sorties current, each event once',
    );

    await feed.follow(ended);
    assert.ok(
      feed.trace().some((e) => (e.payload as { text?: string }).text === 'Ignored after the first read'),
      'a followed sortie loads at once',
    );

    await feed.seen('2026-12-15T00:00:00.000Z');
    assert.equal(feed.since, '2026-12-15T00:00:00.000Z', 'Mark as read moves the visit');
  } finally {
    await new Promise((done) => {
      server.close(done);
      server.closeAllConnections();
    });
    store.close();
  }
});

test('F-130-T26 review: trace reads run side by side, the history does not wait for them, a first load is bounded', async () => {
  const long = 'aaaa0000-0000-0000-0000-000000000000';
  const short = 'bbbb0000-0000-0000-0000-000000000000';
  const asked: string[] = [];
  let inFlight = 0,
    most = 0;
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    const events = /\/api\/sorties\/([^/]+)\/events\?after=(\d+)/.exec(url);
    if (!events) {
      if (url.startsWith('/api/sorties')) {
        const sortie = (id: string) => ({ id, status: 'done', title: 'Neutral', created: '2026-12-15T09:00:00.000Z' });
        return json([sortie(long), sortie(short)]);
      }
      if (url.startsWith('/api/approvals')) return json([]);
      if (url.startsWith('/api/dashboard/history')) return json({ delivered: 0, pending: 0, brief: null });
      return json({});
    }
    asked.push(url);
    inFlight++;
    most = Math.max(most, inFlight);
    await held;
    inFlight--;
    const after = Number(events[2]);
    // The long sortie never runs out of events; the short one has one.
    if (events[1] === short)
      return json(after ? [] : [{ sequence: 1, kind: 'misato.reply', created: '', payload: {} }]);
    return json(
      Array.from({ length: 50 }, (_, i) => ({ sequence: after + i + 1, kind: 'ballot', created: '', payload: {} })),
    );
  };
  const { feed } = await feedWith(fetcher);
  const reading = feed.refresh();
  await until(() => !!feed.history());
  assert.equal(feed.trace().length, 0, 'the history is set while the trace reads wait');
  await until(() => most === 2);
  release();
  await reading;
  assert.equal(most, 2, 'both sorties are read at once');
  const longPages = asked.filter((u) => u.includes(long)).length;
  assert.ok(longPages > 1 && longPages <= 6, `a first load reads a bounded number of pages (${longPages})`);
  assert.equal(feed.trace().filter((e) => e.sortieId === short).length, 1);
});
