// @ts-check
// F-163-T01: the installed PWA's base fallback, end to end in Chrome (run `npm run build` first). Two invented bases:
// the base that served the page (NERV-01) is off (its /api/alive does not answer as a base), NERV-02 is up. The page says
// "NERV-01 is off, NERV-02 is up." with a button, and nothing switches until the tap; the tap opens NERV-02's own origin
// with no token or query. No real model runs. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-base-offer');

test(
  'F-163-T01: with its base off the page offers the switch to the base that is up, and switches only on the tap',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-base-offer-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-base-offer-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ language: 'en' }));
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    await runtime.ready();
    /** @type {string[]} */
    const otherSeen = [];
    let homeOrigin = '';
    let otherOrigin = '';
    // NERV-02: up. Answers /api/alive to the first base's origin only; any other path is its own page.
    const other = createServer((req, res) => {
      otherSeen.push(`${req.method} ${req.url} auth=${req.headers.authorization ?? 'none'}`);
      if ((req.url ?? '').startsWith('/api/alive')) {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Vary', 'Origin');
        if (req.headers.origin === homeOrigin) res.setHeader('Access-Control-Allow-Origin', homeOrigin);
        res.end(JSON.stringify({ ok: true, base: 'NERV-02' }));
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>NERV-02</title><link rel="icon" href="data:,"><p>NERV-02 pairing</p>');
    });
    await new Promise((done) => other.listen(0, '127.0.0.1', () => done(undefined)));
    otherOrigin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (other.address()).port}`;
    // NERV-01 serves the page but knows no self entry, so its /api/alive answers 503: it is "off" for the phone. The
    // list it holds names NERV-02's origin, which its CSP then lets the page ask.
    const store = new Proxy(runtime, {
      get(target, key) {
        if (key === 'dashboards') return async () => ({ self: undefined, origins: [otherOrigin] });
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const token = 'o'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    homeOrigin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const cached = JSON.stringify([
      { baseId: 'NERV-01', name: 'Neo Tokyo-3', self: true, dashboard: homeOrigin },
      { baseId: 'NERV-02', name: 'Tabgha', dashboard: otherOrigin },
    ]);
    try {
      await browser(async ({ page, evaluate, until }) => {
        // The phone had read the base list while NERV-01 was up.
        await page('Page.navigate', { url: homeOrigin + '/' });
        await until(`!!document.querySelector('nerv-app')`, 30000);
        await evaluate(`localStorage.setItem('nerv.bases', ${JSON.stringify(cached)})`);
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: homeOrigin + '/' });

        // The offer appears, with the base names, and nothing switches by itself.
        await until(`!!document.querySelector('[data-testid="base-offer-text"]')`, 30000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="base-offer-text"]').textContent.trim()`),
          'NERV-01 is off, NERV-02 is up.',
        );
        await new Promise((done) => setTimeout(done, 1000));
        assert.equal(await evaluate('location.origin'), homeOrigin, 'still on the first base: no switch without a tap');
        assert.ok(
          otherSeen.every((line) => line.startsWith('GET /api/alive') && line.endsWith('auth=none')),
          'NERV-02 was only asked whether it is up, with no credential: ' + otherSeen.join(' | '),
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe on the offer');

        // The tap opens NERV-02's own origin: no token, no query, no fragment.
        await evaluate(
          `(document.querySelector('nerv-base-offer bx-button button') ?? document.querySelector('nerv-base-offer bx-button')).click()`,
        );
        await until(`location.origin === ${JSON.stringify(otherOrigin)}`, 30000);
        assert.equal(await evaluate('location.pathname + location.search + location.hash'), '/');
        assert.ok(
          !otherSeen.some((line) => !line.startsWith('GET /api/alive') && !line.startsWith('GET / ')) &&
            otherSeen.every((line) => line.endsWith('auth=none')),
          'only the up check and the page itself reached NERV-02, with no credential',
        );
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      await new Promise((done) => {
        other.close(done);
        other.closeAllConnections();
      });
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
