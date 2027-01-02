// @ts-check
// F-163-T01: the base switcher in the header of Home and the full dashboard, end to end in Chrome (run
// `npm run build` first). Three invented bases, this one up: the menu lists them all, only the one that is on can be
// chosen, nothing switches until the choice, and the choice opens that base's own address with no credential.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { DEFAULT_THEME, palette } from '../src/dashboard-theme.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const port = (server) => /** @type {import('node:net').AddressInfo} */ (server.address()).port;
const rgb = (/** @type {string} */ hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const BUTTON = `document.querySelector('[data-testid="base-switcher"] button')`;
const ITEMS = `[...document.querySelectorAll('nerv-base-switcher [role="menuitem"]')]`;

const WORDS = {
  en: { here: 'this base', off: 'off', noHttps: 'https is not switched on there' },
  it: { here: 'questa base', off: 'spenta', noHttps: 'lì https non è attivo' },
};
for (const language of /** @type {const} */ (['en', 'it']))
  test(
    `F-163-T01: the switcher lists the known bases and opens another only on the choice (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-base-switcher-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-base-switcher-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      /** @type {string[]} */
      const seen = [];
      const other = createServer((req, res) => {
        seen.push(`${req.url} auth=${req.headers.authorization ?? 'none'} referer=${req.headers.referer ?? 'none'}`);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<!doctype html><title>NERV-02</title><p>NERV-02 pairing</p>');
      });
      await new Promise((done) => other.listen(0, '127.0.0.1', () => done(undefined)));
      const otherOrigin = `http://127.0.0.1:${port(other)}`;
      const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
      const base = (baseId, name, more) => ({ baseId, name, status: 'enrolled', self: false, online: true, ...more });
      let betaOn = true;
      store.bases = async () => [
        base('NERV-01', 'Alpha', { self: true, version: '1.482' }),
        base('NERV-02', 'Beta', { online: betaOn, dashboard: otherOrigin, version: '1.401' }),
        base('NERV-03', 'Gamma', { online: false, dashboard: 'http://127.0.0.1:9' }),
        base('NERV-04', 'Delta', { addressGap: 'off' }),
      ];
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${port(server)}`;
      try {
        await browser(async ({ page, evaluate, until }) => {
          for (const path of ['/full', '/']) {
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + token },
              })
            ).json();
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: `${origin}${path}#code=${login.code}` });
            await until(`!!${BUTTON}`, 30000);
            await evaluate(`${BUTTON}.click()`);
            await until(`${ITEMS}.length === 4`, 10000);
            assert.deepEqual(
              await evaluate(
                `${ITEMS}.map((i) => [i.textContent.trim(), i.getAttribute('aria-disabled') === 'true' || !!i.disabled])`,
              ),
              [
                [`NERV-01 · Alpha · v1.482 (${WORDS[language].here})`, true],
                ['NERV-02 · Beta · v1.401', false],
                [`NERV-03 · Gamma (${WORDS[language].off})`, true],
                [`NERV-04 · Delta (${WORDS[language].noHttps})`, true],
              ],
              path,
            );
            // Each base in its own colour, as this page's theme draws it: orange, ochre, green and orange by their ids.
            assert.deepEqual(
              await evaluate(
                `${ITEMS}.map((i) => getComputedStyle(i.querySelector('.bx-menu-mark') ?? document.head).backgroundColor)`,
              ),
              ['orange', 'ochre', 'green', 'orange'].map((accent) =>
                rgb(palette({ ...DEFAULT_THEME, mode: 'dark', accent: /** @type {any} */ (accent) }).accent),
              ),
              `the colours on ${path}`,
            );
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(axeRun('nerv-base-switcher')),
              { violations: [], undecided: [] },
              `axe on ${path}`,
            );
            // F-178-T21: with every other base off nothing can be chosen; the menu itself takes the focus, and Escape
            // closes it and gives the focus back to the button, which says whether the menu is open.
            const escape = async () => {
              for (const type of ['keyDown', 'keyUp'])
                await page('Input.dispatchKeyEvent', {
                  type,
                  key: 'Escape',
                  code: 'Escape',
                  windowsVirtualKeyCode: 27,
                });
              await until(`${ITEMS}.length === 0`, 5000);
            };
            const enabled = `${ITEMS}.filter((i) => i.getAttribute('aria-disabled') !== 'true').length`;
            betaOn = false;
            await escape();
            await evaluate(`${BUTTON}.focus(), ${BUTTON}.click()`);
            await until(`${ITEMS}.length === 4 && ${enabled} === 0`, 10000); // the list is read again on opening
            await escape();
            await evaluate(`${BUTTON}.click()`);
            await until(`document.activeElement === document.querySelector('nerv-base-switcher [role="menu"]')`, 5000);
            assert.equal(await evaluate(enabled), 0, path);
            await until(`${BUTTON}.getAttribute('aria-expanded') === 'true'`, 5000);
            await escape();
            await until(`document.activeElement === ${BUTTON}`, 5000);
            await until(`${BUTTON}.getAttribute('aria-expanded') === 'false'`, 5000);
            assert.equal(await evaluate(`${BUTTON}.getAttribute('aria-haspopup')`), 'menu', path);
            betaOn = true;
            await evaluate(`${BUTTON}.click()`);
            await until(`${ITEMS}.length === 4 && ${enabled} === 1`, 10000);
            assert.equal(await evaluate('location.origin'), origin);
            assert.deepEqual(seen, [], 'nothing reached the other base before the choice');
          }
          // F-163-T10: one sign-in for the old dashboard and the new pages of a tab, both ways, and one end.
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await evaluate(`(sessionStorage.clear(), localStorage.removeItem('nerv.browser'))`);
          await page('Page.navigate', { url: origin + '/coding' });
          await until(`!!document.querySelector('nerv-sign-in')`, 30000);
          await page('Page.navigate', { url: `${origin}/dashboard/#code=${login.code}` });
          const banner = `document.querySelector('.banner')?.textContent ?? ''`;
          await until(`(${banner}).includes('LIVE ·') && !/SIGN/.test(${banner})`, 30000);
          await page('Page.navigate', { url: origin + '/coding' });
          await until(`!!${BUTTON}`, 30000);
          await page('Page.navigate', { url: origin + '/dashboard/' });
          await until(`(${banner}).includes('LIVE ·') && !/SIGN/.test(${banner})`, 30000);
          await page('Page.navigate', { url: origin + '/coding' });
          await until(`!!${BUTTON}`, 30000);
          // On a phone the header with the switcher stays inside the screen, and so does the open menu.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await until('innerWidth === 390', 5000);
          await evaluate(
            `document.querySelector('nerv-base-switcher [role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          );
          await until(`${ITEMS}.length === 0`, 5000);
          await evaluate(`${BUTTON}.click()`);
          await until(`${ITEMS}.length === 4`, 5000);
          for (const el of [BUTTON, `${ITEMS}[1]`])
            await until(`(({ left, right }) => left >= 0 && right <= 390)(${el}.getBoundingClientRect())`, 5000);
          await evaluate(`${ITEMS}[1].click()`);
          await until(`location.origin === ${JSON.stringify(otherOrigin)}`, 30000);
          assert.equal(
            await evaluate('location.pathname + location.search + location.hash'),
            '/coding',
            'the same page there',
          );
          assert.ok(
            seen.every((line) => line.includes('auth=none') && !line.includes('code=')),
            seen.join(' | '),
          );
        });
      } finally {
        for (const s of [server, other])
          await new Promise((done) => {
            s.close(done);
            s.closeAllConnections();
          });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
