// @ts-check
// F-163-T01: the installed PWA's base fallback, end to end in Chrome (run `npm run build` first). Two invented bases:
// NERV-01 serves the page to a signed-in phone, then is really off (its server is closed), and the page comes from the
// service worker's cache with the headers it was cached with. The page says "NERV-01 is off, NERV-02 is up." with a
// button, and nothing switches until the tap; the tap opens NERV-02's own origin with no token or query. NERV-02 is an
// https name Chrome's requests are answered for, so the page's CSP is the real one. No real model runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { palette } from '../src/dashboard-theme.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-base-offer');
const OTHER = 'https://nerv-02.tail1234.ts.net';

test(
  'F-163-T01: with its base off the cached page offers the base that is up, and switches only on the tap',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-base-offer-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-base-offer-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
    // NERV-02 is not known yet when the phone first caches the page.
    let known = false;
    const base = (baseId, name, more) => ({ baseId, name, status: 'enrolled', self: false, online: true, ...more });
    store.bases = async () => [
      base('NERV-01', 'Neo Tokyo-3', { self: true }),
      ...(known ? [base('NERV-02', 'Tabgha', { dashboard: OTHER, accent: 'ochre' })] : []),
    ];
    store.dashboards = () => ({ self: 'NERV-01', origins: known ? [OTHER] : [] });
    const token = 'o'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const homeOrigin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const stop = () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
    /** @type {string[]} */
    const otherSeen = [];
    try {
      await browser(async ({ page, evaluate, on }) => {
        const until = async (expression, ms = 30000) => {
          for (const end = Date.now() + ms; !(await evaluate(expression).catch(() => false));) {
            assert.ok(Date.now() < end, 'Browser condition timed out: ' + expression);
            await new Promise((d) => setTimeout(d, 100));
          }
        };
        on('Fetch.requestPaused', ({ requestId, request }) => {
          const path = request.url.slice(OTHER.length);
          const auth =
            Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1] ?? 'none';
          otherSeen.push(`${request.method} ${path} auth=${auth}`);
          const alive = path.startsWith('/api/alive');
          void page('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [
              { name: 'Content-Type', value: alive ? 'application/json' : 'text/html; charset=utf-8' },
              ...(alive ? [{ name: 'Access-Control-Allow-Origin', value: homeOrigin }] : []),
            ],
            body: Buffer.from(
              alive
                ? JSON.stringify({ ok: true, base: 'NERV-02' })
                : '<!doctype html><title>NERV-02</title><link rel="icon" href="data:,"><p>NERV-02 pairing</p>',
            ).toString('base64'),
          });
        });
        await page('Fetch.enable', { patterns: [{ urlPattern: OTHER + '/*' }] });
        const signIn = async () => {
          const login = await (
            await fetch(homeOrigin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: `${homeOrigin}/#code=${login.code}` });
        };
        const cachedPolicy = `caches.keys().then(async (names) => {
          for (const n of names) {
            const hit = await (await caches.open(n)).match('/index.html');
            if (hit) return hit.headers.get('content-security-policy');
          }
          return '';
        })`;

        // The phone installs the page while NERV-01 knows no other base.
        await signIn();
        // The app registers its worker once idle, or after 30 s: a signed-in page keeps a stream open.
        await until(`navigator.serviceWorker.getRegistration().then((r) => !!r?.active)`, 60000);
        await until(`${cachedPolicy}.then((p) => p.includes("connect-src 'self';"))`);

        // Then NERV-02 is known, and the page is loaded once more while NERV-01 is up.
        known = true;
        await signIn();
        await until(
          `!!navigator.serviceWorker.controller && (localStorage.getItem('nerv.bases') ?? '').includes('NERV-02')`,
        );
        await until(`${cachedPolicy}.then((p) => p.includes(${JSON.stringify(OTHER)}))`);
        assert.equal(otherSeen.length, 0, 'NERV-02 is not asked while NERV-01 is up');

        // NERV-01 is off: only the cached page is left.
        await stop();
        await assert.rejects(fetch(homeOrigin + '/api/alive'));
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: homeOrigin + '/' });
        await until(`!!document.querySelector('[data-testid="base-offer-text"]')`);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="base-offer-text"]').textContent.trim()`),
          'NERV-01 is off, NERV-02 is up.',
        );
        // F-163-T07: each base in the line has a mark in its own colour, NERV-01's by its id.
        const mode = await evaluate('document.documentElement.style.colorScheme');
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid="base-offer-mark"]')].map((m) => [m.dataset.base, m.style.getPropertyValue('--mark'), m.getAttribute('aria-hidden')])`,
          ),
          [
            ['NERV-01', palette({ theme: 'simple', mode, accent: 'orange' }).accent, 'true'],
            ['NERV-02', palette({ theme: 'simple', mode, accent: 'ochre' }).accent, 'true'],
          ],
        );
        await new Promise((done) => setTimeout(done, 1000));
        assert.equal(await evaluate('location.origin'), homeOrigin, 'still on the first base: no switch without a tap');
        assert.ok(
          otherSeen.length && otherSeen.every((l) => l.startsWith('GET /api/alive') && l.endsWith('auth=none')),
          'NERV-02 was only asked whether it is up, with no credential: ' + otherSeen.join(' | '),
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe on the offer');

        // The tap opens NERV-02's own origin: no token, no query, no fragment.
        await evaluate(
          `(document.querySelector('nerv-base-offer bx-button button') ?? document.querySelector('nerv-base-offer bx-button')).click()`,
        );
        await until(`location.origin === ${JSON.stringify(OTHER)}`);
        assert.equal(await evaluate('location.pathname + location.search + location.hash'), '/');
        assert.ok(
          otherSeen.every((l) => (l.startsWith('GET /api/alive') || l.startsWith('GET / ')) && l.endsWith('auth=none')),
          'only the up check and the page itself reached NERV-02, with no credential: ' + otherSeen.join(' | '),
        );
      });
    } finally {
      await stop();
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
