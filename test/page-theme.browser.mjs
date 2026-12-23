// @ts-check
// B-588: the lines above the page (NERV is busy, a base is off, an update) stand outside the page's shell and still
// look as the page does, in Chrome against the real service and the production build (run `npm run build` first): in
// every theme, mode and colour, right after a change, on every page, and from the first paint. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ACCENTS, palette } from '../src/dashboard-theme.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { markUpdaterFinished, markUpdaterRunning } from '../src/updater-status.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const OTHER = 'https://nerv-02.tail1234.ts.net';
const CLEAN = { violations: [], undecided: [] };
const RUN = { channel: /** @type {const} */ ('main'), revision: 'b'.repeat(40) };
/** @typedef {import('../src/dashboard-theme.ts').ThemeChoice} Choice */
/** @type {Choice} */
const PLAIN = { theme: 'simple', mode: 'dark', accent: 'orange' };
/** @type {Choice[]} */
const CHOICES = /** @type {const} */ (['simple', 'eva']).flatMap((theme) =>
  /** @type {const} */ (['dark', 'light']).flatMap((mode) =>
    /** @type {Choice['accent'][]} */ (Object.keys(ACCENTS)).map((accent) => ({ theme, mode, accent })),
  ),
);
const PAGES = {
  '/': 'nerv-nodo',
  '/full': 'nerv-dashboard',
  '/workshop': 'nerv-dashboard',
  '/coding': 'nerv-dashboard',
};

/**
 * Each alert above the page: its tone, and its colours, font, icon and frame beside what the same declarations give
 * inside the page.
 * @param {string} host
 */
const look = (host) => `(() => {
  const page = document.querySelector('${host}'), probe = document.createElement('div');
  page.append(probe);
  const inPage = (name, value) => (probe.style.setProperty(name, value), getComputedStyle(probe).getPropertyValue(name));
  const seen = [...document.querySelectorAll('nerv-update-banner bx-alert, nerv-base-offer bx-alert, nerv-service-waiting bx-alert')].map((a) => {
    const s = getComputedStyle(a), tone = 'var(--' + a.dataset.tone + ')';
    return {
      id: a.dataset.testid,
      tone: a.dataset.tone,
      same: {
        frame: [s.borderTopColor, inPage('color', tone)],
        fill: [s.backgroundColor, inPage('background-color', 'color-mix(in srgb, ' + tone + ' 10%, var(--panel))')],
        text: [s.color, inPage('color', 'var(--text)')],
        font: [s.fontFamily, getComputedStyle(page).fontFamily],
        strip: [getComputedStyle(document.documentElement).backgroundColor, inPage('background-color', 'var(--bg)')],
      },
      framed: s.borderTopStyle === 'solid' && parseFloat(s.borderTopWidth) > 0,
      icon: !!a.querySelector('.bx-alert-icon svg'),
      left: a.getBoundingClientRect().left,
    };
  });
  const warn = getComputedStyle(page).getPropertyValue('--warn').trim();
  probe.remove();
  return { seen, warn };
})()`;

test(
  'B-588: the lines above the page have the page’s theme, on every page and in every theme',
  { timeout: 300000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-b588-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-b588-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = /** @type {any} */ (new Store(':memory:'));
    Object.assign(store, {
      setLanguage: async (/** @type {string} */ language) => ({ language }),
      dashboards: () => ({ self: 'NERV-01', origins: [OTHER] }),
    });
    const token = 't'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: root,
      language: 'en',
      timeZone: 'Europe/Rome',
      updaterHome: home,
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors, on }) => {
        // This base does not answer the up check, the other one does; some reads meet a full queue (server.ts answers so).
        let busy = true,
          scripts = true,
          stopped = 0;
        // A request whose page has gone takes no answer.
        const reply = (/** @type {string} */ method, /** @type {object} */ params) =>
          page(method, params).catch(() => undefined);
        on('Fetch.requestPaused', (/** @type {any} */ { requestId, request }) => {
          const url = new URL(request.url);
          const answer = (/** @type {number} */ code, /** @type {unknown} */ body) =>
            reply('Fetch.fulfillRequest', {
              requestId,
              responseCode: code,
              responseHeaders: [
                { name: 'Content-Type', value: 'application/json' },
                { name: 'Access-Control-Allow-Origin', value: '*' },
              ],
              body: Buffer.from(JSON.stringify(body)).toString('base64'),
            });
          if (url.origin === OTHER) return void answer(200, { ok: true, base: 'NERV-02' });
          if (url.pathname === '/api/alive') return void answer(503, {});
          if (/^\/api\/(doctor|modules|coding\/jobs)$/.test(url.pathname) && busy)
            return void answer(503, { error: 'The service is busy.', waiting: true });
          if (/^\/main.*\.js$/.test(url.pathname) && !scripts) {
            stopped++;
            return void reply('Fetch.failRequest', { requestId, errorReason: 'Failed' });
          }
          void reply('Fetch.continueRequest', { requestId });
        });
        await page('Fetch.enable', { patterns: [{ urlPattern: OTHER + '/*' }, { urlPattern: origin + '/*' }] });
        await page('Network.setBypassServiceWorker', { bypass: true });
        const known = JSON.stringify([
          { baseId: 'NERV-01', self: true },
          { baseId: 'NERV-02', dashboard: OTHER },
        ]);
        /** @param {string} path @param {Choice | null} choice */
        const open = async (path, choice) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/mark.svg' });
          await until(`location.pathname === '/mark.svg'`);
          await evaluate(`localStorage.clear(); localStorage.setItem('nerv.bases', ${JSON.stringify(known)});
            ${choice ? `localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify(choice))});` : ''}`);
          await page('Page.navigate', { url: `${origin}${path}#code=${login.code}` });
        };
        /** @param {string} host @param {Choice} choice @param {string[]} lines @param {string} at */
        const check = async (host, choice, lines, at) => {
          const { seen, warn } = await evaluate(look(host));
          assert.equal(warn, palette(choice).warn, `${at}: the page has the chosen theme`);
          assert.deepEqual(seen.map((/** @type {any} */ s) => s.id).sort(), lines, at);
          for (const line of seen) {
            for (const [what, [shown, wanted]] of Object.entries(line.same))
              assert.equal(shown, wanted, `${at}: ${line.id}, ${what}`);
            assert.ok(line.framed && line.icon, `${at}: ${line.id} has a frame and an icon, whatever its colour`);
            assert.equal(line.left, 16, `${at}: ${line.id} stands on the page's edge`);
          }
        };
        const BOTH = ['base-offer', 'service-waiting'];
        const both = `!!document.querySelector('[data-testid="service-waiting"]') && !!document.querySelector('[data-testid="base-offer"]')`;

        /** @type {[string, Choice][]} */
        const looks = [
          ['simple-dark', PLAIN],
          ['simple-light', { ...PLAIN, mode: 'light' }],
          ['mono-dark', { ...PLAIN, accent: 'mono' }],
          ['mono-light', { theme: 'simple', mode: 'light', accent: 'mono' }],
          ['eva-dark', { ...PLAIN, theme: 'eva' }],
        ];
        for (const [path, host] of Object.entries(PAGES))
          for (const [name, choice] of looks) {
            await open(path, choice);
            await until(both, 30000);
            await until(`!!document.querySelector('${host}')`);
            await check(host, choice, BOTH, `${path} ${name}`);
            await evaluate(AXE_SOURCE);
            for (const line of ['nerv-base-offer', 'nerv-service-waiting'])
              assert.deepEqual(await evaluate(axeRun(line)), CLEAN, `axe ${path} ${name} ${line}`);
          }

        // Every theme, mode and colour, chosen on the open page: the lines follow at once.
        await open('/workshop', PLAIN);
        await until(both, 30000);
        await evaluate(AXE_SOURCE);
        for (const choice of CHOICES) {
          await evaluate(`(() => {
            const s = document.querySelectorAll('nerv-dashboard select');
            ${JSON.stringify([choice.theme, choice.mode, choice.accent])}.forEach((v, i) => {
              s[i + 1].value = v;
              s[i + 1].dispatchEvent(new Event('change'));
            });
          })()`);
          await until(
            `getComputedStyle(document.querySelector('nerv-dashboard')).getPropertyValue('--bg').trim() === '${palette(choice).bg}'`,
          );
          await check('nerv-dashboard', choice, BOTH, Object.values(choice).join(' · '));
          for (const line of ['nerv-base-offer', 'nerv-service-waiting'])
            assert.deepEqual(await evaluate(axeRun(line)), CLEAN, `axe ${Object.values(choice).join(' · ')} ${line}`);
        }

        // The Simple view with its Doctor, in the same looks: every text can be read.
        busy = false;
        for (const [name, choice] of looks) {
          await open('/', choice);
          await until(`document.querySelectorAll('nerv-nodo nav button').length === 3`, 30000);
          await until(`!document.querySelector('nerv-nodo .connect')`, 30000);
          await evaluate(`document.querySelectorAll('nerv-nodo nav button')[2].click()`);
          await until(`!!document.querySelector('.doctor-check')`, 30000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-nodo')), CLEAN, `axe Simple view ${name}`);
        }

        // The update line, on its own: nothing waits.
        // It runs, then ends while the page is open: a page tells only the endings that it saw coming.
        for (const accent of /** @type {const} */ (['orange', 'mono'])) {
          const choice = { ...PLAIN, accent },
            line = `document.querySelector('[data-testid="update-banner"]')`;
          markUpdaterRunning(home, RUN);
          await open('/coding', choice);
          await until(`!!${line} && !!document.querySelector('nerv-dashboard')`, 30000);
          await check('nerv-dashboard', choice, ['update-banner'], `update runs, ${accent}`);
          markUpdaterFinished(home, { outcome: 'refused', ...RUN, reasons: ['An invented reason.'], recovery: [] });
          await until(`${line}?.textContent.includes('An invented reason.')`, 30000);
          await check('nerv-dashboard', choice, ['update-banner'], `update refused, ${accent}`);
        }

        // The first paint: no script of the app has run yet, and the background is already the chosen one.
        const background = `getComputedStyle(document.documentElement).backgroundColor`;
        for (const choice of /** @type {Choice[]} */ ([
          { theme: 'simple', mode: 'light', accent: 'mono' },
          { theme: 'eva', mode: 'dark', accent: 'green' },
        ])) {
          await open('/workshop', choice);
          await until(`!!document.querySelector('nerv-dashboard')`, 30000);
          const chosen = await evaluate(background);
          scripts = false;
          stopped = 0;
          // Past the cache, which would hand the app over without asking.
          await page('Page.reload', { ignoreCache: true });
          await until(`document.readyState === 'complete' && !document.querySelector('nerv-app')?.childElementCount`);
          assert.equal(stopped, 1, 'the app has not started');
          assert.equal(await evaluate(background), chosen, `first paint, ${Object.values(choice).join(' · ')}`);
          assert.equal(
            await evaluate(`document.querySelector('meta[name="theme-color"]').content`),
            palette(choice).bg,
            'the browser bar has the page background',
          );
          scripts = true;
        }
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
