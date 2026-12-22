// F-267-T03: every open page says that NERV is updating, waits while NERV is off and comes back by itself. The join is
// real: the updater's status file, GET /api/update/status, the page's session and what the banner says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DashboardFeed } from '../src/dashboard-feed.ts';
import { readStream } from '../src/dashboard-view.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { updateBanner } from '../src/update-banner.ts';
import { UPDATE_STEPS, markUpdaterFinished, markUpdaterRunning, markUpdaterStep } from '../src/updater-status.ts';
import { RequestError, Session } from '../web/src/session.ts';
import { UpdateWatch } from '../web/src/update-watch.ts';

const B = 'b'.repeat(40);
const TOKEN = 'u'.repeat(32);
const RUN = { channel: 'main', revision: B };

function storage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

/** A base with its status file, and pages opened on it; `off` and `on` stop and start its real server. */
async function base() {
  const home = mkdtempSync(join(tmpdir(), 'nerv-f267-'));
  const store = new Store(':memory:');
  const make = () => makeServer(store, TOKEN, { updaterHome: home });
  let server = make();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const off = () =>
    new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  const on = async () => {
    server = make();
    await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  };
  const kept = storage();
  const open = async () => {
    const page = { now: Date.now(), writing: false, reloads: 0 };
    const session = new Session({
      fetch: (input, init) => fetch(`http://127.0.0.1:${port}${String(input)}`, init),
      appStorage: () => undefined,
      tabStorage: () => undefined,
      installed: false,
      userAgent: 'test',
      pause: () => new Promise((done) => setTimeout(done, 5)),
    });
    await session.signIn(TOKEN);
    const watch = new UpdateWatch(session, {
      storage: () => kept,
      now: () => page.now,
      writing: () => page.writing,
      prepare: async () => {},
      reload: () => void page.reloads++,
    });
    const says = (language: 'en' | 'it' = 'en') => {
      const b = updateBanner(watch.seen(), page.now, language);
      return b && [b.text, ...b.lines, b.command ?? ''].join('\n');
    };
    return { page, session, watch, says };
  };
  const close = async () => {
    await off();
    store.close();
    rmSync(home, { recursive: true, force: true });
  };
  return { home, off, on, open, close, kept };
}

test('F-267-T03: a page says the running step, waits while NERV is off and reloads once when the new version answers', async () => {
  const b = await base();
  try {
    const { page, session, watch, says } = await b.open();
    await watch.look();
    assert.equal(says(), null, 'no update: nothing is said');

    markUpdaterRunning(b.home, RUN);
    markUpdaterStep(b.home, UPDATE_STEPS.en.stop);
    await watch.look();
    assert.match(says()!, /^NERV is updating to bbbbbbb: Stopping the service\n/);

    await b.off();
    await watch.look();
    assert.match(says()!, /^NERV is off while it updates\. It restarts and comes back by itself\./);
    assert.match(says()!, /Last step: Stopping the service/);
    assert.match(says('it')!, /^NERV è spento mentre si aggiorna\. Si riavvia e torna da solo\./);
    // A panel's read waits for NERV instead of failing, and is answered when NERV is back.
    let answered = false;
    const read = session.request('update/status').then(() => (answered = true));
    await new Promise((done) => setTimeout(done, 40));
    assert.equal(answered, false);
    // A write is never repeated: it fails at once and says so.
    await assert.rejects(session.request('update/status/dismiss', { method: 'POST' }), RequestError);

    page.now += 3 * 60_000;
    await watch.look();
    assert.match(says()!, /^NERV has not answered for 3 minutes/);
    assert.match(says()!, /tail -n 50 ~\/\.nerv\/updater\.log/);

    markUpdaterStep(b.home, UPDATE_STEPS.en.verify);
    await b.on();
    await read;
    await watch.look();
    assert.match(says()!, /^NERV is updating to bbbbbbb: Checking that NERV answers\n/, 'back, not finished yet');
    assert.equal(page.reloads, 0);

    markUpdaterFinished(b.home, { outcome: 'completed', ...RUN } as never);
    await watch.look();
    await watch.look();
    assert.equal(page.reloads, 1);
    // The reloaded page finds the same outcome and does not reload again.
    const again = await b.open();
    await again.watch.look();
    await again.watch.look();
    assert.equal(again.page.reloads, 0);
    assert.equal(again.says(), null);
  } finally {
    await b.close();
  }
});

test('F-267-T03: while the owner is writing the page offers Reload instead', async () => {
  const b = await base();
  try {
    markUpdaterRunning(b.home, RUN);
    const { page, watch, says } = await b.open();
    await watch.look();
    page.writing = true;
    markUpdaterFinished(b.home, { outcome: 'completed', ...RUN } as never);
    await watch.look();
    await watch.look();
    assert.equal(page.reloads, 0);
    assert.match(says()!, /^NERV is updated to bbbbbbb\./);
    assert.equal(updateBanner(watch.seen(), page.now, 'en')?.action, 'reload');
    await watch.reload();
    assert.equal(page.reloads, 1, 'the owner presses Reload');
  } finally {
    await b.close();
  }
});

test('F-267-T03: an update that ends without the new version says so until it is closed, and reloads nothing', async () => {
  const b = await base();
  try {
    markUpdaterRunning(b.home, RUN);
    const { page, watch, says } = await b.open();
    await watch.look();
    markUpdaterFinished(b.home, {
      outcome: 'refused',
      ...RUN,
      reasons: ['An invented reason.'],
      recovery: [],
    } as never);
    await watch.look();
    await watch.look();
    assert.match(says()!, /^Update refused · bbbbbbb\nAn invented reason\./);
    assert.equal(page.reloads, 0);
    watch.close();
    await watch.look();
    assert.equal(says(), null);
  } finally {
    await b.close();
  }
});

test('F-267-T03: a page that missed the start reloads too, and one opened while NERV is off still knows', async () => {
  const b = await base();
  try {
    const missed = await b.open();
    await missed.watch.look();
    markUpdaterRunning(b.home, RUN);
    const saw = await b.open();
    await saw.watch.look();
    await b.off();
    await missed.watch.look();
    assert.equal(missed.says(), null, 'off for a reason it does not know: said as today');
    const opened = await b.open();
    await opened.watch.look();
    assert.match(opened.says()!, /^NERV is off while it updates/);
    markUpdaterFinished(b.home, { outcome: 'completed', ...RUN } as never);
    await b.on();
    for (const p of [missed, opened]) {
      await p.watch.look();
      assert.equal(p.page.reloads, 1);
    }
    assert.equal(b.kept.map.size, 0, 'nothing is kept once the update ended');
  } finally {
    await b.close();
  }
});

test('F-267-T03: a page behind a proxy that answers 502 while NERV is off waits too', async () => {
  let status = 200;
  const session = new Session({
    fetch: async () =>
      status === 200
        ? Response.json({ updater: { state: 'running', ...RUN, at: new Date().toISOString(), step: 'A step' } })
        : new Response('Bad Gateway', { status }),
    appStorage: () => undefined,
    tabStorage: () => undefined,
    installed: false,
    userAgent: 'test',
  });
  await session.signIn(TOKEN);
  const watch = new UpdateWatch(session, {
    storage: () => undefined,
    now: () => Date.now(),
    writing: () => false,
    prepare: async () => {},
    reload: () => {},
  });
  await watch.look();
  status = 502;
  await watch.look();
  assert.match(updateBanner(watch.seen(), Date.now(), 'en')!.text, /^NERV is off while it updates/);
});

test('F-267-T03: the dashboard stream says when the update moves, so no page has to ask more often', async () => {
  let state: unknown = null;
  const feed = new DashboardFeed(
    () => '1:1',
    undefined,
    () => state,
  );
  const writes: string[] = [];
  const res = {
    writableLength: 0,
    setHeader() {},
    setTimeout() {},
    once() {},
    destroy() {},
    write: (text: string) => !!writes.push(text),
  };
  feed.connect(res as never, () => true);
  const moved = () => writes.filter((w) => w.startsWith('event: updater')).length;
  const tick = () => new Promise((done) => setTimeout(done, 700));
  try {
    await tick();
    assert.equal(moved(), 0);
    state = { state: 'running', step: 'one' };
    await tick();
    assert.equal(moved(), 1);
    await tick();
    assert.equal(moved(), 1, 'unchanged: nothing is sent');
    const read = readStream(
      '',
      writes.find((w) => w.startsWith('event: updater'))!,
    );
    assert.deepEqual(read, { pending: '', parts: [], updater: true });
  } finally {
    feed.close();
  }
});
