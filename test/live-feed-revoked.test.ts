// B-659: a revoked browser is sent back to the sign-in box by the stream's own 401, not at a later poll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveFeed, type FeedTimers } from '../web/src/live-feed.ts';
import { Session } from '../web/src/session.ts';

const noTimers: FeedTimers = { set: () => null, clear: () => {} };

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

test('B-659: a stream refused with 401 ends the session at once, without waiting for the next poll', async () => {
  const fetcher: typeof fetch = async (input) => {
    const path = String(input);
    if (path.startsWith('/api/dashboard/stream')) return new Response('{}', { status: 401 });
    return new Response(path.includes('history') ? '{"delivered":0,"pending":0,"brief":null}' : '[]', { status: 200 });
  };
  const app = memoryStorage();
  const session = new Session({
    fetch: fetcher,
    appStorage: () => app,
    tabStorage: () => memoryStorage(),
    installed: false,
    userAgent: 'Mozilla/5.0 (Macintosh)',
  });
  await session.signIn('t'.repeat(32));
  const feed = new LiveFeed(session, fetcher, noTimers, '2026-11-25T00:00:00.000Z');
  try {
    feed.start();
    const end = Date.now() + 5000;
    while (session.ended() !== 'session') {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((done) => setTimeout(done, 20));
    }
    assert.equal(session.token(), '');
  } finally {
    feed.stop();
  }
});
