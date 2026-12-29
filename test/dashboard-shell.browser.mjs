// @ts-check
// F-130-T01: the workspace dashboard shell end to end in Chrome against the real service (makeServer) and the
// production build (run `npm run build` first): a login code signs in on /full, the keyed rows keep their DOM nodes
// across an unchanged poll and update in place on a change (B-144), both layouts link to each other, every
// Theme · Mode passes axe, and the layout holds at phone width.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { RpcFault } from '../src/rpc.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { tokenStyle } from '../src/dashboard-theme.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, SEPHIROT_TEXT } from './fixtures/axe.mjs';

const axe = AXE_SOURCE;
/** B-154: violations and colour contrast axe could not decide, both empty. */
const AXE = axeRun('nerv-dashboard', SEPHIROT_TEXT);
const NO_FINDINGS = { violations: [], undecided: [] };
const DARK_BG = tokenStyle({ theme: 'simple', mode: 'dark', accent: 'orange' })['--bg'];
const LIGHT_BG = tokenStyle({ theme: 'simple', mode: 'light', accent: 'orange' })['--bg'];

/** The header selects, in order: language, theme, mode, colour. */
const SELECT = { lang: 0, theme: 1, mode: 2, accent: 3 };
async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 100));
}

test(
  'F-130-T01: the workspace dashboard shell signs in, keeps unchanged rows and passes axe',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-f130-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    // F-167-T01: the header's language select saves NERV's language; this service keeps it in memory.
    Object.assign(store, { setLanguage: async (language) => ({ language }) });
    const first = store.ledger.openSortie('owner', 'Neutral sortie one', 'trusted');
    store.ledger.openSortie('owner', 'Neutral sortie two', 'trusted');
    const token = 'w'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        // Not signed in: the sign-in box passes axe in the plain and the EVA theme, and speaks Italian when chosen.
        await page('Page.navigate', { url: origin + '/full' });
        await until(`!!document.querySelector('nerv-sign-in input#signin-value')`, 30000);
        await evaluate(axe);
        await choose(evaluate, SELECT.theme, 'simple');
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe sign-in · simple');
        await choose(evaluate, SELECT.theme, 'eva');
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe sign-in · eva');
        await choose(evaluate, SELECT.lang, 'it');
        await until(`document.querySelector('nerv-sign-in h2').textContent.trim() === 'Accedi'`);
        assert.equal(await evaluate(`document.documentElement.lang`), 'it');
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe sign-in · Italian');
        await choose(evaluate, SELECT.lang, 'en');
        await choose(evaluate, SELECT.theme, 'simple');

        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        await until(`document.querySelectorAll('nerv-dashboard [data-key]').length === 2`, 30000);
        assert.equal(await evaluate('location.hash'), '', 'the login code left the address');
        // B-195 changed this expectation on purpose: the swapped dashboard session now rides the tab's sessionStorage
        // (12 h) so a refresh keeps the sign-in; the admin token stays memory-only, tested in session-refresh.test.ts.
        assert.deepEqual(
          await evaluate(`(() => {
            const raw = sessionStorage.getItem('nerv.session');
            if (!raw) return null;
            try {
              const v = JSON.parse(raw);
              return { keys: sessionStorage.length, swapped: typeof v.token === 'string' && v.token.length === 64, future: v.expires > Date.now() };
            } catch {
              return 'broken';
            }
          })()`),
          { keys: 1, swapped: true, future: true },
          'the dashboard session is kept for this tab',
        );
        await until(`document.querySelector('nerv-dashboard [role=status]').textContent.trim() === 'Connected · live'`);

        // B-144: mark every row node, then change something the rows do not show (a new reminder). The stream says
        // refresh, the feed re-reads every page, the strip's Coming up tile names it, and no row node is replaced.
        // F-130-T05 changed this expectation on purpose: the old page's strip (needs, away, coming up, health)
        // replaced the first strip, whose Reminders tile counted the pending ones.
        await evaluate(`document.querySelectorAll('nerv-dashboard [data-key]').forEach(n => n.__mark = 1)`);
        const added = await fetch(origin + '/api/reminders', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Neutral reminder', due: '2099-01-01T08:00:00.000Z' }),
        });
        assert.equal(added.status, 201);
        const remindersStat = `document.querySelector('nerv-dashboard [data-tile="next"] bx-stat')`;
        await until(`${remindersStat}?.textContent.includes('Neutral reminder')`, 15000);
        // F-130-T18: the bricks stat keeps the workspace look (padding, corners, line height of the old stat).
        assert.deepEqual(
          await evaluate(
            `(() => { const s = ${remindersStat}; const c = getComputedStyle(s); return [c.paddingTop, c.paddingLeft, c.borderTopLeftRadius, getComputedStyle(s.querySelector('.bx-stat-label')).lineHeight, s.getAttribute('role')]; })()`,
          ),
          ['10px', '12px', '6px', 'normal', 'group'],
        );
        assert.equal(
          await evaluate(`[...document.querySelectorAll('nerv-dashboard [data-key]')].every(n => n.__mark === 1)`),
          true,
          'an unchanged poll leaves every row in place',
        );
        store.ledger.close(first, 'done');
        await until(
          `document.querySelector('nerv-dashboard [data-key="${first}"] [data-state]')?.textContent === 'done'`,
          15000,
        );
        assert.equal(
          await evaluate(`document.querySelector('nerv-dashboard [data-key="${first}"]').__mark`),
          1,
          'a changed row is updated in place, not rebuilt',
        );

        await evaluate(axe);
        for (const theme of ['simple', 'eva'])
          for (const mode of ['dark', 'light']) {
            await choose(evaluate, SELECT.theme, theme);
            await choose(evaluate, SELECT.mode, mode);
            await until(`document.querySelector('nerv-dashboard').dataset.theme === '${theme}'`);
            assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe ${theme} · ${mode}`);
          }
        // Every EVA colour, dark and light (the accent tints text and borders).
        for (const mode of ['dark', 'light'])
          for (const accent of ['orange', 'blue', 'green', 'violet', 'ochre']) {
            await choose(evaluate, SELECT.mode, mode);
            await choose(evaluate, SELECT.accent, accent);
            assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe eva · ${mode} · ${accent}`);
          }
        // F-194-T01: Mono in both themes, dark and light: greys only, Bricks' status tokens included, and axe clean.
        for (const theme of ['simple', 'eva'])
          for (const mode of ['dark', 'light']) {
            await choose(evaluate, SELECT.theme, theme);
            await choose(evaluate, SELECT.mode, mode);
            await choose(evaluate, SELECT.accent, 'mono');
            await until(`document.querySelector('nerv-dashboard').dataset.accent === 'mono'`);
            const tones = await evaluate(
              `(() => { const s = getComputedStyle(document.querySelector('nerv-dashboard')); return ['--ok', '--danger', '--accent', '--eva01', '--bx-ok', '--bx-series-blue'].map((k) => s.getPropertyValue(k).trim()); })()`,
            );
            for (const tone of tones)
              assert.match(
                tone,
                /^#([0-9a-f]{2})\1\1$|^#([0-9a-f])\2\2$/i,
                `${theme} · ${mode} · mono: ${tone} is a grey`,
              );
            assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe ${theme} · ${mode} · mono`);
          }

        // A hidden page pauses the feed; visible again, it reconnects.
        await evaluate(
          `Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))`,
        );
        await until(`document.querySelector('nerv-dashboard [role=status]').textContent.includes('paused')`);
        await evaluate(
          `Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange'))`,
        );
        await until(`document.querySelector('nerv-dashboard [role=status]').textContent.trim() === 'Connected · live'`);
        assert.equal(
          await evaluate(`JSON.parse(localStorage.getItem('nerv.workspace.theme')).theme`),
          'eva',
          'choice kept',
        );
        // B-215: after a reload the page and every menu show the stored choice (the colour menu read Orange).
        await choose(evaluate, SELECT.accent, 'green');
        const accentBefore = await evaluate(
          `getComputedStyle(document.querySelector('nerv-dashboard')).getPropertyValue('--accent').trim()`,
        );
        await page('Page.reload', {});
        await until(`document.querySelectorAll('nerv-dashboard select').length >= 4`, 30000);
        await new Promise((done) => setTimeout(done, 300));
        assert.deepEqual(
          await evaluate(`[...document.querySelectorAll('nerv-dashboard select')].slice(1, 4).map((s) => s.value)`),
          ['eva', 'light', 'green'],
          'the menus show the stored choice after a reload',
        );
        assert.equal(
          await evaluate(
            `getComputedStyle(document.querySelector('nerv-dashboard')).getPropertyValue('--accent').trim()`,
          ),
          accentBefore,
          'the page keeps the stored colour after a reload',
        );
        await evaluate(AXE_SOURCE);

        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 800,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 200));
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= 320'),
          true,
          'no horizontal scroll at 320 px',
        );
        // B-631-T02: the title of Eva's header under the brand, its text inside the header's frame.
        assert.deepEqual(
          await evaluate(`(() => {
            const box = (e) => e.getBoundingClientRect();
            const text = document.createRange();
            text.selectNodeContents(document.querySelector('.dash-title'));
            return {
              inside: box(text).right <= box(document.querySelector('.dash-head')).right,
              under: box(document.querySelector('.dash-title')).top >= box(document.querySelector('.dash-brand')).bottom,
            };
          })()`),
          { inside: true, under: true },
          'the title at 320 px',
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at phone width');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });

        // Home and the full dashboard link to each other; the session carries over.
        await evaluate(`document.querySelector('nerv-dashboard :is(nav, nerv-eva-links) a[href="/"]').click()`);
        await until(`!!document.querySelector('nerv-home header a[href="/full"]')`);
        await until(`!!document.querySelector('nerv-home nerv-home-chat')`, 15000);
        await evaluate(`document.querySelector('nerv-home header a[href="/full"]').click()`);
        await until(`document.querySelectorAll('nerv-dashboard [data-key]').length === 2`, 15000);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  'F-178-T05: Mode Auto, the default on a new device, follows the device light or dark setting',
  { timeout: 120000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-f178-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    Object.assign(store, { setLanguage: async (language) => ({ language }) });
    const server = makeServer(store, 'a'.repeat(32), { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const bg = `getComputedStyle(document.querySelector('nerv-dashboard')).getPropertyValue('--bg').trim()`;
    const mode = `document.querySelectorAll('nerv-dashboard select')[${SELECT.mode}]`;
    const device = (value) =>
      page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    /** @type {(method: string, params?: object) => Promise<unknown>} */
    let page = async () => undefined;
    try {
      await browser(async (b) => {
        page = b.page;
        const { evaluate, until, errors } = b;
        await device('light');
        await page('Page.navigate', { url: origin + '/full' });
        await until(`!!document.querySelector('nerv-sign-in input#signin-value')`, 30000);
        await evaluate(axe);
        assert.equal(await evaluate(`${mode}.value`), 'auto', 'a new device starts on Auto');
        assert.deepEqual(await evaluate(`[...${mode}.options].map((o) => o.value + ' ' + o.textContent.trim())`), [
          'auto Auto',
          'dark Dark',
          'light Light',
        ]);
        await until(`${bg} === '${LIGHT_BG}'`);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe auto · light device');
        // The device turns dark: the page follows at once, no reload.
        await device('dark');
        await until(`${bg} === '${DARK_BG}'`);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe auto · dark device');
        // Light chosen by hand stays light on a dark device; Auto again follows it.
        await choose(evaluate, SELECT.mode, 'light');
        await until(`${bg} === '${LIGHT_BG}'`);
        await choose(evaluate, SELECT.mode, 'auto');
        await until(`${bg} === '${DARK_BG}'`);
        assert.equal(await evaluate(`JSON.parse(localStorage.getItem('nerv.workspace.theme')).mode`), 'auto');
        await choose(evaluate, SELECT.lang, 'it');
        await until(`${mode}.options[0].textContent.trim() === 'Automatico'`);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe auto · Italian');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  'B-436-T06: a Workshop whose read meets a full queue says what waits and fills in by itself',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-b436-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    let full = true;
    const busy = () => {
      throw new RpcFault(-32004, 'Process queue is full.');
    };
    Object.assign(store, {
      setLanguage: async (language) => ({ language }),
      modules: async () => (full ? busy() : []),
      // B-546-T01 changed this expectation on purpose: /workshop no longer waits on /api/modules with "Reading the
      // modules…", so the graph read holds the page in its loading skeleton while the queue is full.
      liveIndexGraph: async () => (full ? busy() : { state: 'not-set-up', commands: ['nerv setup'] }),
    });
    const token = 'w'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const line = `document.querySelector('[data-testid="service-waiting"]')`;
        await until(`${line}?.textContent.includes('NERV is busy: this page waits for its turn')`, 30000);
        assert.equal(await evaluate(`document.body.textContent.includes('Process queue is full')`), false);
        // B-546-T01 changed this expectation on purpose: the Workshop draws first instead of waiting behind
        // "Reading the modules…", so its skeleton is the loading state while the queue is full.
        assert.equal(
          await evaluate(`!!document.querySelector('nerv-live-index-card bx-skeleton')`),
          true,
          'still loading',
        );
        await evaluate(axe);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 700,
          deviceScaleFactor: 1,
          mobile: true,
        });
        assert.equal(await evaluate(`${line}.getBoundingClientRect().right <= innerWidth`), true, 'fits a phone');
        await page('Emulation.clearDeviceMetricsOverride');
        if (process.env.NERV_SHOT)
          writeFileSync(
            process.env.NERV_SHOT,
            Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
          );
        await choose(evaluate, SELECT.lang, 'it');
        await until(`${line}?.textContent.includes('NERV è occupato: questa pagina aspetta il suo turno')`);
        full = false;
        await until(
          `!${line} && !!document.querySelector('nerv-live-index-card') && !document.querySelector('nerv-live-index-card bx-skeleton')`,
          30000,
        );
        // Leaving the page: a read only the Workshop makes still waits, and the home page, which waits for nothing,
        // does not say it.
        await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `{
            const real = window.fetch;
            window.refused = 0;
            window.fetch = (input, init) =>
              new URL(input instanceof Request ? input.url : input, location.href).pathname === '/api/live-index'
                ? (window.refused++, Promise.resolve(Response.json({ error: 'Process queue is full.', waiting: true }, { status: 503 })))
                : real(input, init);
          }`,
        });
        await page('Page.navigate', { url: origin + '/workshop' });
        await until(`!!${line} && window.refused > 0`, 30000);
        await evaluate(`document.querySelector('nerv-page-header a.bx-app-header-brand').click()`);
        await until(
          `location.pathname === '/' && !!document.querySelector('nerv-home header nav a[href="/full"]')`,
          30000,
        );
        const before = await evaluate('window.refused');
        await until(`window.refused > ${before}`, 30000);
        assert.equal(await evaluate(`!!${line}`), false, 'the home page does not say what the Workshop waits for');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('F-130-T01: the old dashboard header links to the workspace dashboard', () => {
  assert.match(
    readFileSync('web/public/dashboard/index.html', 'utf8'),
    /<a class="btn sm" id="go-workspace" href="\/full">/,
  );
});
