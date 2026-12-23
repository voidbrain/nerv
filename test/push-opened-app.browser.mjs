// @ts-check
// F-130-T44: B-170 on the new app. End to end in Chrome against the real service (makeServer) serving the built web
// root (run `npm run build` first): the app's own worker receives a push, shows it and keeps its receipt; the page
// reports a receipt from ?opened= and a kept one once its notification is gone, never one still shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { fakePushService } from './fixtures/delivery-fakes.ts';
import { browser } from './fixtures/browser.mjs';

test(
  'F-130-T44: the new app reports tapped pushes from its page too',
  { timeout: 180000 },
  async () => {
    const push = await fakePushService(201);
    const store = new Store(':memory:');
    store.savePushSubscription(push.subscription);
    // The adapters the dashboard's poll reads, as test/angular.browser.mjs sets them.
    const adapters = /** @type {any} */ (store);
    adapters.modelUsage = async (/** @type {number} */ before, /** @type {number} */ limit) =>
      store.usage.page(before, limit);
    adapters.lilith = { list: async () => store.memory.list(), episodes: async () => store.memory.episodes() };
    const token = 'o'.repeat(32);
    const server = makeServer(store, token, {
      // B-266: the built dashboard, as the service serves it (dates.js exists only there; run `npm run build` first).
      webRoot: resolve('dist/web/browser'),
      language: 'en',
      timeZone: 'Europe/Rome',
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const due = async (/** @type {string} */ title) => {
      const before = push.received.length;
      store.add(title, new Date(Date.now() + 30).toISOString());
      await new Promise((d) => setTimeout(d, 50));
      store.tick();
      for (let i = 0; push.received.length === before; i++) {
        assert.ok(i < 200, 'the push never left');
        await new Promise((d) => setTimeout(d, 25));
      }
      const id = store.inboxPage(0, 20).items.find((i) => i.message.includes(title))?.id ?? '';
      return { id, payload: /** @type {{ notification: { data: Record<string, unknown> } }} */ (push.received.at(-1)) };
    };
    const state = (/** @type {string} */ id) => store.deliveryState(id).push?.state;
    const waitFor = async (/** @type {() => boolean} */ check, /** @type {string} */ what) => {
      for (let i = 0; !check(); i++) {
        assert.ok(i < 400, 'timed out: ' + what);
        await new Promise((d) => setTimeout(d, 25));
      }
    };
    try {
      await browser(async ({ page, evaluate, until, errors, on }) => {
        await page('Browser.grantPermissions', { origin, permissions: ['notifications'] });
        let registration = '';
        on(
          'ServiceWorker.workerRegistrationUpdated',
          (/** @type {{ registrations: { registrationId: string, scopeURL: string }[] }} */ e) => {
            registration = e.registrations.find((r) => r.scopeURL === origin + '/')?.registrationId ?? registration;
          },
        );
        await page('ServiceWorker.enable');
        const signIn = async (/** @type {string} */ suffix) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/' + suffix + '#code=' + login.code });
        };
        // 1. The tap opened /?opened=<receipt> (the worker's request was lost): the page reports it, signed in or not.
        const a = await due('Bere acqua');
        await signIn('?opened=' + a.payload.notification.data.receipt);
        await waitFor(() => state(a.id) === 'opened', 'the ?opened= receipt is reported');
        await until(`location.search === ''`);

        // 2. The app's own worker gets a real push (CDP delivers it), shows it and keeps its receipt; no click event
        // ever fires: the page reports it only once its notification is gone.
        await until(`navigator.serviceWorker.getRegistration('/').then((r) => !!r?.active)`, 60000);
        await page('Page.reload');
        await until(`!!navigator.serviceWorker.controller`, 30000);
        await waitFor(() => !!registration, 'the worker is registered');
        const b = await due('Bere latte');
        const receipt = b.payload.notification.data.receipt;
        await page('ServiceWorker.deliverPushMessage', {
          origin,
          registrationId: registration,
          data: JSON.stringify(b.payload),
        });
        await until(
          `caches.open('nerv-push-app').then((c) => c.match('/push-kept/${receipt}')).then((r) => r?.text()).then((t) => t === 'listed')`,
          15000,
        );
        await page('Page.reload');
        await until(`!!document.querySelector('nerv-app')?.children.length`, 30000);
        await new Promise((d) => setTimeout(d, 500));
        assert.equal(state(b.id), 'sent', 'a notification still shown is not reported');
        await evaluate(
          `navigator.serviceWorker.getRegistration('/').then((r) => r.getNotifications()).then((ns) => { ns.forEach((n) => n.close()); return true; })`,
        );
        await page('Page.reload');
        await waitFor(() => state(b.id) === 'opened', 'the kept receipt is reported once its notification is gone');
        await until(`caches.open('nerv-push-app').then((c) => c.keys()).then((k) => k.length === 0)`);
        assert.deepEqual(errors, []);
      });
    } finally {
      await new Promise((done) => server.close(() => done(undefined)));
      await push.close();
      store.close();
    }
  },
);
