// F-130-T01: a change made while a page connects is shown at once, not at the safety read 30 s later. The stream says
// "read everything" once, and the page takes that for its own first read, so the two have to be one moment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { DashboardFeed } from '../src/dashboard-feed.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { LiveFeed } from '../web/src/live-feed.ts';
import { Session } from '../web/src/session.ts';

const until = async (done: () => boolean, what: string) => {
  const end = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > end) throw new Error('waited for ' + what);
    await new Promise((go) => setTimeout(go, 20));
  }
};
const storage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
};

test('a card made while the stream is still on its way is shown', async () => {
  const store = new Store(':memory:');
  const token = 'f'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let arrive = () => {};
  const way = new Promise<void>((done) => (arrive = done));
  let asked = false;
  /** What the page reads without waiting for the stream. */
  const reads: Promise<unknown>[] = [];
  const http: typeof fetch = async (input, init) => {
    if (String(input).startsWith('/api/dashboard/stream')) {
      asked = true;
      await way;
      return fetch(origin + String(input), init);
    }
    const answer = fetch(origin + String(input), init);
    reads.push(answer);
    return answer;
  };
  const session = new Session({
    fetch: http,
    appStorage: storage,
    tabStorage: storage,
    installed: false,
    userAgent: 'Mozilla/5.0 (Macintosh)',
  });
  await session.signIn(token);
  // No timers: neither the safety read nor the poll can show it by accident.
  const feed = new LiveFeed(session, http, { set: () => 0, clear: () => {} }, '2026-11-25T00:00:00.000Z');
  try {
    feed.start();
    await until(() => asked, 'the stream to be asked for');
    await Promise.all(reads);
    store.runAction(store.ledger.openSortie('owner', 'Neutral errand', 'trusted'), {
      tool: 'reminders.add',
      args: { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' },
      stage: 'prototype',
    });
    arrive();
    await until(() => feed.approvals().length === 1, 'the card on the page');
  } finally {
    feed.stop();
    server.closeAllConnections();
    server.close();
    store.close();
  }
});

test('the stream answers only once it has the state it compares with', async () => {
  let known = (_: string) => {};
  const revision = new Promise<string>((done) => (known = done));
  const written: string[] = [];
  const res = {
    writableLength: 0,
    setHeader: () => {},
    setTimeout: () => {},
    once: () => {},
    destroy: () => {},
    write: (text: string) => written.push(text) > 0,
  } as unknown as ServerResponse;
  // An update that finished some time ago is still on file: it is said on every new stream.
  const feed = new DashboardFeed(
    () => revision,
    undefined,
    () => ({ state: 'done' }),
  );
  try {
    assert.ok(feed.connect(res, () => true));
    // The first look runs as the client connects, up to its wait for the revision.
    assert.equal(written.length, 0, 'a first byte here sends the page to read before the stream knows where it stands');
    known('1:1');
    await until(() => written.some((w) => w.startsWith('event: updater')), 'the word about the update');
    assert.match(written[0]!, /^event: refresh/);
  } finally {
    feed.close();
  }
});
