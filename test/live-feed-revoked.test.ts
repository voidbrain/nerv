// B-659: a browser whose sign-in is refused learns it from the stream's own 401, not at a later poll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveFeed, type FeedTimers } from '../web/src/live-feed.ts';
import { Session } from '../web/src/session.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const until = async (done: () => boolean) => {
  const end = Date.now() + 5000;
  while (!done()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((go) => setTimeout(go, 20));
  }
};

/**
 * A page that reads and has its stream open, on a NERV that then refuses its session and ends the stream. Only the
 * stream's next try runs, no poll. `next`: the session that the browser's 30 days give, or null when it was revoked.
 */
async function refused(next: string | null) {
  const first = 't'.repeat(32);
  const good = new Set([first]);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  let open: ReadableStreamDefaultController | undefined;
  const fetcher: typeof fetch = async (input, init) => {
    const path = String(input);
    if (path === '/api/session/resume' && next) {
      good.add(next);
      return json({ token: next });
    }
    const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
    if (!good.has(token)) return json({ error: 'Not signed in.' }, 401);
    if (path.startsWith('/api/dashboard/stream'))
      return new Response(new ReadableStream({ start: (c) => void (open = c) }));
    return path.includes('history') ? json({ delivered: 0, pending: 0, brief: null }) : json([]);
  };
  const waiting = new Map<number, { run: () => void; ms: number }>();
  let id = 0;
  const timers: FeedTimers = {
    set: (run, ms) => (waiting.set(++id, { run, ms }), id),
    clear: (t) => void waiting.delete(t as number),
  };
  const app = memoryStorage();
  const session = new Session({
    fetch: fetcher,
    appStorage: () => app,
    tabStorage: () => memoryStorage(),
    installed: false,
    userAgent: 'Mozilla/5.0 (Macintosh)',
  });
  await session.signIn(first);
  app.setItem('nerv.browser', 'b'.repeat(72));
  const feed = new LiveFeed(session, fetcher, timers, '2026-11-25T00:00:00.000Z');
  feed.start();
  await until(() => feed.mode() === 'stream' && feed.readAt() !== null);
  good.clear();
  open!.close();
  await until(() => feed.mode() === 'poll' && waiting.size > 1);
  // The stream tries again after 3 s; the poll comes after 5 s, and each failed try puts it off.
  [...waiting.values()].sort((a, b) => a.ms - b.ms)[0]!.run();
  return { session, feed, first };
}

test('B-659: a revoked browser is sent to the sign-in box by the stream, without waiting for a poll', async () => {
  const { session, feed } = await refused(null);
  try {
    await until(() => session.ended() !== '');
    assert.equal(session.token(), '');
  } finally {
    feed.stop();
  }
});

test('B-659: a session whose 12 hours are over goes on with the next one, and no box is shown', async () => {
  const next = 'n'.repeat(64);
  const { session, feed, first } = await refused(next);
  try {
    await until(() => session.token() !== first);
    assert.equal(session.token(), next);
    assert.equal(session.ended(), '');
  } finally {
    feed.stop();
  }
});

test('F-130-T59: once the pasted token has signed the browser in, the stream is opened anew with its session', async () => {
  const admin = 'a'.repeat(32);
  const made = 's'.repeat(64);
  const json = (body: unknown) => new Response(JSON.stringify(body));
  const streams: { token: string; signal: AbortSignal }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = String(input);
    if (path === '/api/session/remember') return json({ page: 'b'.repeat(72), token: made });
    const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
    if (path.startsWith('/api/dashboard/stream')) {
      streams.push({ token, signal: init!.signal! });
      return new Response(
        new ReadableStream({ start: (c) => init!.signal!.addEventListener('abort', () => c.error(new Error('left'))) }),
      );
    }
    return path.includes('history') ? json({ delivered: 0, pending: 0, brief: null }) : json([]);
  };
  const app = memoryStorage();
  const session = new Session({
    fetch: fetcher,
    appStorage: () => app,
    tabStorage: () => memoryStorage(),
    installed: false,
    userAgent: 'Mozilla/5.0 (Macintosh)',
  });
  const feed = new LiveFeed(session, fetcher, { set: () => 0, clear: () => {} }, '2026-11-25T00:00:00.000Z');
  await session.signIn(admin);
  // The page starts its feed as soon as somebody is signed in, and again at every later sign-in (page-feed.ts).
  feed.start();
  try {
    await until(() => feed.mode() === 'stream');
    await session.remember();
    feed.start();
    await until(() => streams.length === 2 && feed.mode() === 'stream');
    assert.deepEqual(
      streams.map((s) => [s.token, s.signal.aborted]),
      [
        [admin, true],
        [made, false],
      ],
      "NERV ends a stream when its sign-in is revoked; the admin token's stream it never ends",
    );
    feed.start();
    assert.equal(streams.length, 2, 'the same sign-in keeps its stream');
  } finally {
    feed.stop();
  }
});
