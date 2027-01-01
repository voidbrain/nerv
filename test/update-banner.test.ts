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
import {
  UPDATE_STEPS,
  markUpdaterFinished,
  markUpdaterRunning,
  markUpdaterStep,
  readUpdaterStatus,
  withUpdaterSteps,
} from '../src/updater-status.ts';
import { outsideUpdaterDeps } from '../src/nerv-update.ts';
import { LiveFeed } from '../web/src/live-feed.ts';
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
  /** `tab`: what one browser tab keeps across its own reloads; `signedIn` false: the sign-in box. */
  const open = async (tab = storage(), signedIn = true) => {
    const page = { now: Date.now(), writing: false, reloads: 0 };
    const session = new Session({
      fetch: (input, init) => fetch(`http://127.0.0.1:${port}${String(input)}`, init),
      appStorage: () => undefined,
      tabStorage: () => undefined,
      installed: false,
      userAgent: 'test',
      pause: () => new Promise((done) => setTimeout(done, 5)),
    });
    if (signedIn) await session.signIn(TOKEN);
    const watch = new UpdateWatch(session, {
      storage: () => kept,
      tab: () => tab,
      now: () => page.now,
      writing: () => page.writing,
      prepare: async () => {},
      reload: () => void page.reloads++,
    });
    const says = (language: 'en' | 'it' = 'en') => {
      const b = updateBanner(watch.seen(), page.now, language);
      return b && [b.text, ...b.lines, b.command ?? ''].join('\n');
    };
    return { page, session, watch, says, tab };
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
    const { page, session, watch, says, tab } = await b.open();
    await watch.look();
    assert.equal(says(), null, 'no update: nothing is said');

    markUpdaterRunning(b.home, RUN);
    markUpdaterStep(b.home, UPDATE_STEPS.en.stop);
    await watch.look();
    assert.match(says()!, /^NERV is updating: Stopping the service\n/);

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
    assert.match(says()!, /^NERV is updating: Checking that NERV answers\n/, 'back, not finished yet');
    assert.equal(page.reloads, 0);

    markUpdaterFinished(b.home, { outcome: 'completed', ...RUN } as never);
    await watch.look();
    await watch.look();
    assert.equal(page.reloads, 1);
    // The reloaded page finds the same outcome and does not reload again.
    const again = await b.open(tab);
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
    assert.match(says()!, /^NERV is updated\./);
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
    tab: () => undefined,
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

test('F-267-T03: the line names the version a person knows, once the install folder can count it', async () => {
  const b = await base();
  try {
    const asked: string[] = [];
    const answers: Record<string, string> = { '--is-shallow-repository': 'false', '--count': '1748' };
    const deps = withUpdaterSteps(
      b.home,
      outsideUpdaterDeps({
        host: { context: { source: '/invented', home: b.home } } as never,
        git: async (args) => {
          asked.push(args.join(' '));
          return { status: 0, out: Object.entries(answers).find(([k]) => args.includes(k))?.[1] ?? '', err: '' };
        },
      }),
    );
    const { watch, says } = await b.open();
    markUpdaterRunning(b.home, RUN);
    await deps.fetchRevision!(B);
    markUpdaterStep(b.home, UPDATE_STEPS.en.plan);
    await watch.look();
    assert.match(says()!, /^NERV is updating to v1\.1748: Checking the update plan/);
    assert.ok(asked.includes(`rev-list --first-parent --count ${B}`));
    markUpdaterFinished(b.home, { outcome: 'refused', ...RUN, reasons: [], recovery: [] } as never);
    await watch.look();
    assert.match(says()!, /^Update refused · v1\.1748/, 'the outcome keeps it');

    answers['--is-shallow-repository'] = 'true';
    markUpdaterRunning(b.home, RUN);
    await deps.fetchRevision!(B);
    assert.equal(readUpdaterStatus(b.home)?.release, undefined, 'a shallow folder cannot count: no made-up number');
  } finally {
    await b.close();
  }
});

/** A page's feed over invented answers; `doctor` and `status` are what the service says now. */
async function feedWith(doctor: object) {
  const says = { doctor, status: 200, asked: 0 };
  const session = new Session({
    fetch: async (input) => {
      const path = String(input);
      if (path.includes('/doctor')) return Response.json(says.doctor);
      if (path.includes('/agenda')) {
        says.asked++;
        return Response.json(says.status === 200 ? { state: 'ready' } : { error: 'nervous timed out' }, {
          status: says.status,
        });
      }
      return Response.json(path.includes('/history') ? { delivered: 0, pending: 0, brief: null } : []);
    },
    appStorage: () => undefined,
    tabStorage: () => undefined,
    installed: false,
    userAgent: 'test',
    pause: () => new Promise((done) => setTimeout(done, 5)),
  });
  await session.signIn(TOKEN);
  const feed = new LiveFeed(session, fetch, { set: () => null, clear: () => {} }, '2030-01-01T00:00:00.000Z');
  await feed.refresh();
  return { says, session, feed };
}
const WELL = { processes: { nervous: true, brainAlive: true }, degraded: [] };
const DOWN = { processes: { nervous: true, brainAlive: false }, degraded: ['Brain process is not alive.'] };

test('F-267-T03: a process that stops or starts for the update is no Health issue; one that was down before stays one', async () => {
  const { says, session, feed } = await feedWith(WELL);
  assert.equal(feed.health(), 'ok');
  session.updating.set('off');
  says.doctor = DOWN;
  await feed.refresh();
  assert.equal(feed.health(), 'ok');
  assert.deepEqual(feed.degraded(), []);
  session.updating.set('');
  await feed.refresh();
  assert.equal(feed.health(), 'issue', 'still down after the update: a real issue');

  const before = await feedWith(DOWN);
  before.session.updating.set('off');
  await before.feed.refresh();
  assert.equal(before.feed.health(), 'issue');
  before.says.doctor = WELL;
  await before.feed.refresh();
  assert.equal(before.feed.health(), 'ok', 'better news is shown at once');
});

test('F-267-T03: a section whose read NERV cannot answer while it stops waits; what NERV does not have is said', async () => {
  const { says, session } = await feedWith(WELL);
  session.updating.set('off');
  says.status = 400;
  let answered: unknown;
  const read = session.request('agenda').then((r) => (answered = r));
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(answered, undefined);
  assert.ok(says.asked > 1, 'it asks again');
  says.status = 200;
  await read;
  assert.deepEqual(answered, { state: 'ready' });
  says.status = 404;
  await assert.rejects(session.request('agenda'), RequestError);
});

test('F-267-T03: nothing is said or waited for without a sign-in, or once it ends', async () => {
  const b = await base();
  try {
    markUpdaterRunning(b.home, RUN);
    const { session, watch, says } = await b.open();
    await watch.look();
    assert.ok(says());
    const stranger = await b.open(undefined, false);
    await stranger.watch.look();
    assert.equal(stranger.says(), null, 'the sign-in box, although this browser keeps a running update');
    assert.equal(stranger.session.updating(), '');
    await stranger.session.signIn(TOKEN);
    await b.off();
    await stranger.watch.look();
    assert.match(stranger.says()!, /^NERV is off/, 'signed in: the kept update says why NERV is off');

    const open = watch.look();
    session.end();
    await open;
    assert.equal(says(), null, 'the sign-in ended while a look was open');
    await watch.look();
    assert.equal(says(), null);
    assert.equal(session.updating(), '');
  } finally {
    await b.close();
  }
});

test('F-267-T03: while NERV is still up, as when it waits for a coding job, a fault is shown as ever', async () => {
  const b = await base();
  try {
    const { session, watch } = await b.open();
    markUpdaterRunning(b.home, RUN);
    markUpdaterStep(b.home, 'Waiting for 1 coding job');
    await watch.look();
    assert.equal(session.updating(), 'running');
    // The updater's own order to stop is what makes NERV go away.
    const stop = withUpdaterSteps(b.home, { applyPlan: async () => ({ state: 'completed' }) } as never).applyPlan!;
    await stop({} as never, { action: 'stop' } as never, '' as never);
    await watch.look();
    assert.equal(session.updating(), 'off');
    markUpdaterStep(b.home, UPDATE_STEPS.en.verify);
    await watch.look();
    assert.equal(session.updating(), 'off', 'until the update ends');
  } finally {
    await b.close();
  }
  const { says, session, feed } = await feedWith(WELL);
  session.updating.set('running');
  says.status = 500;
  await assert.rejects(session.request('agenda'), RequestError);
  says.doctor = DOWN;
  await feed.refresh();
  assert.equal(feed.health(), 'issue');
});

test('F-267-T03: a read with its own time limit is asked again without the limit that already passed', async () => {
  const signals: (AbortSignal | null | undefined)[] = [];
  const session = new Session({
    fetch: async (_input, init) => {
      signals.push(init?.signal);
      init?.signal?.throwIfAborted();
      return Response.json({ ok: true });
    },
    appStorage: () => undefined,
    tabStorage: () => undefined,
    installed: false,
    userAgent: 'test',
    pause: async () => {},
  });
  await session.signIn(TOKEN);
  session.updating.set('off');
  assert.deepEqual(await session.request('queues/controls', { signal: AbortSignal.abort() }), { ok: true });
  assert.equal(signals.length, 2);
  assert.equal(signals[1]?.aborted, false, 'a new limit, not the one that passed');
});

test('F-267-T03: a message still on its way counts as unfinished', async () => {
  let answer = () => {};
  const session = new Session({
    fetch: () => new Promise((done) => (answer = () => done(Response.json({})))),
    appStorage: () => undefined,
    tabStorage: () => undefined,
    installed: false,
    userAgent: 'test',
  });
  await session.signIn(TOKEN);
  assert.equal(session.sending(), false);
  const sent = session.request('chat', { method: 'POST' });
  assert.equal(session.sending(), true);
  answer();
  await sent;
  assert.equal(session.sending(), false);
});

test('F-267-T03: a second tab that still keeps the update does not make the first reload twice', async () => {
  const b = await base();
  try {
    markUpdaterRunning(b.home, RUN);
    const first = await b.open();
    await first.watch.look();
    const running = b.kept.getItem('nerv.update')!;
    markUpdaterFinished(b.home, { outcome: 'completed', ...RUN } as never);
    await first.watch.look();
    assert.equal(first.page.reloads, 1);
    b.kept.setItem('nerv.update', running); // The other tab, a moment behind.
    const again = await b.open(first.tab);
    await again.watch.look();
    await again.watch.look();
    assert.equal(again.page.reloads, 0);
    assert.equal(again.says(), null);
  } finally {
    await b.close();
  }
});

test('F-267-T03: a git that never answers does not hold the update for the version', { timeout: 20_000 }, async () => {
  const b = await base();
  try {
    markUpdaterRunning(b.home, RUN);
    const deps = withUpdaterSteps(b.home, {
      fetchRevision: async () => {},
      releaseOf: () => new Promise(() => {}),
    } as never);
    const began = Date.now();
    await deps.fetchRevision!(B);
    assert.ok(Date.now() - began < 10_000);
    assert.equal(readUpdaterStatus(b.home)?.release, undefined);
  } finally {
    await b.close();
  }
});

test('F-267-T03: a read that was late just before NERV stopped waits for the update, however long, as any other', async () => {
  let asked = 0;
  const session = new Session({
    fetch: async () => {
      if (asked === 1) session.updating.set('off');
      if (++asked === 1) return Response.json({ error: 'late', waiting: true, late: true }, { status: 503 });
      if (asked < 40) throw new TypeError('Failed to fetch');
      return Response.json({ ok: true });
    },
    appStorage: () => undefined,
    tabStorage: () => undefined,
    installed: false,
    userAgent: 'test',
    pause: async () => {},
  });
  await session.signIn(TOKEN);
  assert.deepEqual(await session.request('agenda'), { ok: true });
});

test('B-661: the time beside a step counts from its start, not from the updater’s last sign of life', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2030-01-01T00:00:00.000Z') });
  const home = mkdtempSync(join(tmpdir(), 'nerv-b661-'));
  const time = () =>
    updateBanner({ status: readUpdaterStatus(home), offSince: null, offer: false }, Date.now(), 'en')?.time;
  try {
    markUpdaterRunning(home, RUN);
    markUpdaterStep(home, 'Waiting for the lander');
    // A wait says the same step again at each look, so that Health does not take it for silent.
    for (let look = 0; look < 80; look++) {
      t.mock.timers.setTime(Date.now() + 15_000);
      markUpdaterStep(home, 'Waiting for the lander');
    }
    assert.equal(readUpdaterStatus(home)?.state, 'running', 'still heard of after 20 minutes');
    assert.equal(time(), '20:00');
    markUpdaterStep(home, UPDATE_STEPS.en.stop);
    assert.equal(time(), '0:00', 'a new step counts from its own start');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
