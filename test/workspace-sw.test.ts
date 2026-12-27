// F-130-T04: a tap on a push the service sends reaches the service through the workspace worker. The real payload
// (src/push.ts) is handed to the real worker file (web/public/workspace-sw.js) in a sandbox: the tap posts the receipt
// to /api/push/opened, and the payload asks Angular's worker (ngsw) to focus or open the workspace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { reportOpenedPushes } from '../web/src/push-opened.ts';
import { formatBriefPushPayload, formatReminderPushPayload } from '../src/push.ts';

function worker() {
  const listeners = new Map<string, (e: unknown) => void>();
  const posts: { url: string; body: unknown }[] = [];
  const self = { addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn) };
  runInNewContext(readFileSync('web/public/workspace-sw.js', 'utf8'), {
    self,
    importScripts: (name: string) => assert.equal(name, 'ngsw-worker.js'),
    fetch: async (url: string, init: { body: string }) => {
      posts.push({ url, body: JSON.parse(init.body) });
      return { ok: true };
    },
  });
  const tap = async (data: unknown) => {
    const waits: Promise<unknown>[] = [];
    listeners.get('notificationclick')!({ notification: { data }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  return { tap, posts };
}

test('F-130-T04 join: a tap on a reminder or brief push posts its receipt; the payload opens the workspace', async () => {
  const receipt = 'r'.repeat(24);
  const reminder = formatReminderPushPayload(
    { id: 'rem-1', title: 'Water the basil', due: '2030-01-01T09:00:00Z' },
    receipt,
  );
  const brief = formatBriefPushPayload({ id: 'brief-1', message: 'Good morning\nTwo reminders today' }, receipt);
  for (const payload of [reminder, brief]) {
    const w = worker();
    await w.tap(payload.notification.data);
    assert.deepEqual(w.posts, [{ url: '/api/push/opened', body: { receipt } }]);
    // F-130-T44: the page it opens gets the receipt too, as the old app's did (B-170); it was '/' alone before.
    assert.deepEqual(payload.notification.data.onActionClick.default, {
      operation: 'focusLastFocusedOrOpen',
      url: '/?opened=' + receipt,
    });
  }
  // A push without a receipt posts nothing.
  const w = worker();
  await w.tap(formatReminderPushPayload({ id: 'rem-2', title: 'x', due: '2030-01-01T09:00:00Z' }).notification.data);
  assert.deepEqual(w.posts, []);
});

const RECEIPT = 'k'.repeat(24);
const push = formatReminderPushPayload({ id: 'rem-3', title: 'Neutral', due: '2030-01-01T09:00:00Z' }, RECEIPT);

/** The worker on a phone: Angular's worker shows the notification; the phone lists it, or (lists: false) never does. */
function phone(opts: { lists?: boolean; lost?: boolean } = {}) {
  const listeners = new Map<string, (e: unknown) => void>();
  const kept = new Map<string, string>();
  const posts: string[] = [];
  const windows: string[] = [];
  const shown: string[] = [];
  const self = {
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    caches: {
      open: async (name: string) => ({
        put: async (url: string, r: Response) => void kept.set(name + ' ' + url, await r.text()),
        delete: async (url: string) => kept.delete(name + ' ' + url),
      }),
    },
    registration: {
      getNotifications: async ({ tag }: { tag: string }) =>
        opts.lists === false ? [] : shown.filter((t) => t === tag).map((t) => ({ tag: t })),
    },
    clients: { openWindow: async (url: string) => void windows.push(url) },
  };
  runInNewContext(readFileSync('web/public/workspace-sw.js', 'utf8'), {
    self,
    Response,
    setTimeout: (fn: () => void) => setTimeout(fn, 0),
    importScripts: () => {},
    fetch: async (_url: string, init: { body: string }) => {
      if (opts.lost) throw new TypeError('Load failed');
      posts.push(JSON.parse(init.body).receipt);
      return { ok: true, status: 200 };
    },
  });
  const fire = async (type: string, event: object) => {
    const waits: Promise<unknown>[] = [];
    listeners.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    if (type === 'push') shown.push((push.notification as { tag?: string }).tag ?? '');
    await Promise.all(waits);
  };
  return { fire, kept, posts, windows };
}
const KEPT = 'nerv-push-app /push-kept/' + RECEIPT;
const arrives = { data: { json: () => push } };

test('F-130-T44: the receipt of a push is kept until a tap reported it, and says whether the phone listed it', async () => {
  const listed = phone();
  await listed.fire('push', arrives);
  assert.deepEqual([...listed.kept], [[KEPT, 'listed']]);
  await listed.fire('notificationclick', { notification: { data: push.notification.data } });
  assert.deepEqual([listed.posts, listed.kept.size], [[RECEIPT], 0]);

  const unlisted = phone({ lists: false });
  await unlisted.fire('push', arrives);
  assert.deepEqual([...unlisted.kept], [[KEPT, '']], 'never taken for a tap later');

  const lost = phone({ lost: true });
  await lost.fire('push', arrives);
  await lost.fire('notificationclick', { notification: { data: push.notification.data } });
  assert.equal(lost.kept.get(KEPT), 'listed', 'a lost request leaves it for the page');
});

test('F-130-T44: a tap whose data iOS dropped is known by its tag and still opens the app', async () => {
  const w = phone();
  await w.fire('push', arrives);
  const tag = (push.notification as { tag?: string }).tag;
  await w.fire('notificationclick', { notification: { data: null, tag } });
  assert.deepEqual([w.posts, w.windows], [[RECEIPT], ['/?opened=' + RECEIPT]]);
});

test('F-130-T44: the page reports the receipt in its address, and each kept one whose notification is gone', async () => {
  const run = async (kept: Record<string, string>, tags: string[], href: string, answer = 200) => {
    const store = new Map(Object.entries(kept).map(([r, v]) => ['https://nerv.test/push-kept/' + r, v]));
    const posts: string[] = [];
    const visible: (() => void)[] = [];
    let address = href;
    const cache = {
      keys: async () => [...store.keys()].map((url) => ({ url })),
      match: async (k: { url: string }) => new Response(store.get(k.url)),
      delete: async (k: { url: string }) => store.delete(k.url),
    };
    const win = {
      location: new URL(href),
      history: { replaceState: (_s: unknown, _t: string, url: string) => void (address = url) },
      caches: { open: async (name: string) => (assert.equal(name, 'nerv-push-app'), cache) },
      navigator: {
        serviceWorker: {
          getRegistration: async () => ({ getNotifications: async () => tags.map((tag) => ({ tag })) }),
        },
      },
      document: { visibilityState: 'visible', addEventListener: (_t: string, fn: () => void) => visible.push(fn) },
      fetch: async (_url: string, init: { body: string }) => {
        const b = JSON.parse(init.body);
        assert.equal(b.via, 'page');
        posts.push(b.receipt);
        return { ok: answer === 200, status: answer };
      },
    };
    await reportOpenedPushes(win as unknown as Window & typeof globalThis);
    return { posts, address, left: [...store.keys()].map((u) => u.slice(-24)), visible };
  };
  const [a, b, c] = ['a', 'b', 'c'].map((x) => x.repeat(24)) as [string, string, string];
  const opened = await run({}, [], 'https://nerv.test/?opened=' + a + '#code=x');
  assert.deepEqual([opened.posts, opened.address], [[a], '/#code=x'], 'reported, and out of the address');
  const some = await run({ [a]: 'listed', [b]: 'listed', [c]: '' }, ['nerv-push-' + b], 'https://nerv.test/');
  assert.deepEqual([some.posts, some.left], [[a], [b, c]], 'not one still shown, nor one the phone never listed');
  assert.equal(some.visible.length, 1, 'looks again when the app is opened');
  const down = await run({ [a]: 'listed' }, [], 'https://nerv.test/', 503);
  assert.deepEqual(down.left, [a], 'kept until the service has it');
});
