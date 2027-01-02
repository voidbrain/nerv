// @ts-check
// F-130-T59: one sign-in for a whole browser, in Chrome with real tabs (run `npm run build` first). Signed in on Coding,
// the Workshop in a new tab is signed in and never shows the sign-in box; so is a typed address, also as localhost;
// Sign out in one tab ends every tab, and a new one asks. The pasted token is kept nowhere. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { browser } from './fixtures/browser.mjs';

const TOKEN = 'k'.repeat(32);
/** Remembers whether the sign-in box was ever drawn, also for a moment. */
const WATCH = `new MutationObserver(() => { if (document.querySelector('#signin-value')) window.boxSeen = true; })
  .observe(document, { childList: true, subtree: true })`;
const BOX = `!!document.querySelector('#signin-value')`;
/** What only a signed-in page has in its header. */
const SIGNED_IN = `!!document.querySelector('nerv-page-header nerv-pause-all')`;

/** @param {(tools: any) => Promise<void>} work @param {{ starts?: number }} [options] how often the browser starts */
async function withNerv(work, { starts = 1 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-sign-in-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-sign-in-home-'));
  const profile = mkdtempSync(join(tmpdir(), 'nerv-eval-browser-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  const server = makeServer(store, TOKEN, {
    webRoot: root,
    language: 'en',
    timeZone: 'Europe/Rome',
    sessionFile: join(home, 'sessions.json'),
    deviceFile: join(home, 'devices.json'),
    browserFile: join(home, 'browsers.json'),
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  try {
    for (let start = 1; start <= starts; start++)
      await browser(
        async (tools) => {
          const { call } = tools;
          /** Another tab of the same browser, as a person opens one: empty first, then the address. */
          const tab = async (/** @type {string} */ url) => {
            const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
            const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
            const page = (/** @type {string} */ method, params = {}) => call(method, params, sessionId);
            const evaluate = async (/** @type {string} */ expression) =>
              (await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
            const until = async (/** @type {string} */ expression, ms = 20000) => {
              for (const end = Date.now() + ms; Date.now() < end; await new Promise((done) => setTimeout(done, 50)))
                // A page that loads again in the middle of the question has no answer yet (as `until` of the first tab).
                if (await evaluate(expression).catch(() => false)) return;
              throw Error(`${expression} at ${await evaluate('location.href')}`);
            };
            await page('Page.enable');
            await page('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
            await page('Page.navigate', { url });
            return { page, evaluate, until };
          };
          const code = async () =>
            (
              await (
                await fetch(`http://127.0.0.1:${port}/api/session/codes`, {
                  method: 'POST',
                  headers: { authorization: 'Bearer ' + TOKEN },
                })
              ).json()
            ).code;
          await work({ ...tools, start, tab, code, port, origin: `http://127.0.0.1:${port}` });
        },
        { profile },
      );
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test(
  'F-130-T59: signed in on Coding, the Workshop in a new tab is signed in; Sign out in one tab ends them all',
  { timeout: 180000 },
  () =>
    withNerv(async ({ page, evaluate, until, errors, tab, code, port, origin }) => {
      await page('Page.navigate', { url: `${origin}/coding#code=${await code()}` });
      await until(SIGNED_IN, 30000);

      // A plain click in the same tab, from each kind of Coding page.
      for (const from of ['/coding', '/coding/jobs', '/coding?window=11111111-1111-4111-8111-111111111111']) {
        await page('Page.navigate', { url: origin + from });
        if (from.includes('?')) {
          await until(`!!document.querySelector('nerv-own-window-page a')`, 30000);
          await evaluate(`document.querySelector('nerv-own-window-page a').click()`);
        }
        await until(`${SIGNED_IN} && !!document.querySelector('bx-app-header a[href="/workshop"]')`, 30000);
        await evaluate(`document.querySelector('bx-app-header a[href="/workshop"]').click()`);
        await until(`location.pathname === '/workshop' && ${SIGNED_IN}`);
        assert.equal(await evaluate(BOX), false, `the same tab stays signed in from ${from}`);
      }

      const workshop = await tab(origin + '/workshop');
      await workshop.until(`${SIGNED_IN} || ${BOX}`, 30000);
      assert.deepEqual(
        await workshop.evaluate(`[${SIGNED_IN}, !!window.boxSeen, location.href]`),
        [true, false, origin + '/workshop'],
        'the new tab is signed in, and the box was never there',
      );
      // Typed with the other name of this computer.
      const typed = await tab(`http://localhost:${port}/full`);
      await typed.until(`location.hostname === '127.0.0.1' && ${SIGNED_IN}`, 30000);
      // The older dashboard too.
      const older = await tab(`${origin}/dashboard/`);
      await older.until(`!!document.querySelector('.banner')`);
      await older.until(
        `!document.querySelector('#live-signin') && !document.querySelector('.banner').textContent.includes('SIGNING IN')`,
      );

      // Neither the session nor the cookie is where every page of this address could read it.
      const kept = await workshop.evaluate(
        `[JSON.parse(sessionStorage.getItem('nerv.session')).token, JSON.stringify({ ...localStorage }), document.cookie]`,
      );
      assert.equal(kept[1].includes(kept[0]), false, 'the session is not in localStorage');
      assert.equal(kept[2], '', 'no script reads the cookie');

      await typed.until(`!!document.querySelector('[data-testid="sb-sign-out"] button')`, 30000);
      await typed.evaluate(`document.querySelector('[data-testid="sb-sign-out"] button').click()`);
      await typed.until(BOX);
      await workshop.until(BOX, 5000);
      await until(BOX, 5000);
      await workshop.page('Page.reload');
      await workshop.until(BOX, 30000);
      const later = await tab(origin + '/coding');
      await later.until(BOX, 30000);
      assert.equal(await later.evaluate(SIGNED_IN), false, 'no tab signs in again by itself');
      assert.deepEqual(errors, [], 'no page errors');
    }),
);

test(
  'F-130-T59: the pasted token signs the browser in and is kept nowhere; a tab whose session ended goes on',
  { timeout: 120000 },
  () =>
    withNerv(async ({ page, evaluate, until, tab, origin }) => {
      await page('Page.navigate', { url: origin + '/coding' });
      await until(BOX, 30000);
      await evaluate(`(() => { const i = document.querySelector('#signin-value'); i.value = '${TOKEN}';
        i.closest('form').dispatchEvent(new Event('submit', { cancelable: true })); })()`);
      await until(`${SIGNED_IN} && !!localStorage.getItem('nerv.browser')`);
      const other = await tab(origin + '/workshop');
      await other.until(`${SIGNED_IN} || ${BOX}`, 30000);
      assert.deepEqual(await other.evaluate(`[${SIGNED_IN}, !!window.boxSeen]`), [true, false]);
      for (const at of [evaluate, other.evaluate])
        assert.equal(
          await at(`JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]).includes('${TOKEN}')`),
          false,
        );
      // Its 12 hours are over, or NERV forgot the session: the page gets the next one and nobody sees a box.
      await other.evaluate(
        `sessionStorage.setItem('nerv.session', JSON.stringify({ token: 'e'.repeat(64), expires: Date.now() + 3600000 }))`,
      );
      await other.page('Page.reload');
      await other.until(`JSON.parse(sessionStorage.getItem('nerv.session')).token !== 'e'.repeat(64) && ${SIGNED_IN}`);
      assert.equal(await other.evaluate(`!!window.boxSeen`), false);
    }),
);

test('F-130-T59: the browser closed and started again is still signed in', { timeout: 120000 }, () =>
  withNerv(
    async ({ start, page, evaluate, until, call, code, tab, origin }) => {
      if (start === 1) {
        await page('Page.navigate', { url: `${origin}/coding#code=${await code()}` });
        await until(SIGNED_IN, 30000);
        // As a person closes it: it writes what it keeps.
        await call('Browser.close').catch(() => {});
        await new Promise((done) => setTimeout(done, 1000));
        return;
      }
      const typed = await tab(origin + '/');
      await typed.until(`${SIGNED_IN} || ${BOX}`, 30000);
      assert.deepEqual(await typed.evaluate(`[${SIGNED_IN}, !!window.boxSeen]`), [true, false]);
      assert.equal(await evaluate('location.href'), 'about:blank', 'no tab of before was there to help');
    },
    { starts: 2 },
  ),
);

/** Pastes the admin token in the sign-in box of either page. */
const paste = (/** @type {string} */ field) =>
  `(() => { const i = document.querySelector('${field}'); i.value = '${TOKEN}';
    i.closest('form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); })()`;

test(
  'F-130-T59: the token pasted in the older dashboard: Sign out in another tab ends it there too',
  { timeout: 120000 },
  () =>
    withNerv(async ({ page, evaluate, until, tab, origin }) => {
      const older = await tab(`${origin}/dashboard/`);
      await older.until(`!!document.querySelector('#live-token')`);
      await older.evaluate(paste('#live-token'));
      await older.until(`!!localStorage.getItem('nerv.browser') && !!sessionStorage.getItem('nerv.session')`);
      assert.equal(await older.evaluate(`sessionStorage.getItem('nerv.session').includes('${TOKEN}')`), false);
      await page('Page.navigate', { url: origin + '/full' });
      await until(`!!document.querySelector('[data-testid="sb-sign-out"] button')`, 30000);
      await evaluate(`document.querySelector('[data-testid="sb-sign-out"] button').click()`);
      await until(BOX);
      await older.until(`!!document.querySelector('#live-token')`, 3000);
    }),
);

test('F-130-T59: the token pasted in a page: Revoke from elsewhere ends that tab', { timeout: 120000 }, () =>
  withNerv(async ({ page, evaluate, until, origin }) => {
    // The page's live connection opens as soon as the token is in, before NERV has answered with the browser's own
    // session. That answer is held until the connection is open, so that every run is that order.
    await page('Page.addScriptToEvaluateOnNewDocument', {
      source: `{ const send = window.fetch; window.fetch = async (...a) => { const r = await send(...a);
        const url = String(a[0]);
        if (url.includes('dashboard/stream')) window.streamed = true;
        if (url.includes('session/remember')) await new Promise((done) => (window.answer = done));
        return r; }; }`,
    });
    await page('Page.navigate', { url: origin + '/coding' });
    await until(BOX, 30000);
    await evaluate(paste('#signin-value'));
    await until('!!window.streamed && !!window.answer', 30000);
    await evaluate('window.answer()');
    await until(`${SIGNED_IN} && !!localStorage.getItem('nerv.browser')`);
    // Until the page asks nothing more: a read that happened to follow the revoke would tell it by accident.
    await until(
      `(() => { const n = performance.getEntriesByType('resource').length;
        if (n !== window.asked) { window.asked = n; window.askedAt = Date.now(); }
        return Date.now() - window.askedAt > 2000; })()`,
      30000,
    );
    const ask = async (/** @type {string} */ path, method = 'GET') =>
      (await fetch(`${origin}/api/${path}`, { method, headers: { authorization: 'Bearer ' + TOKEN } })).json();
    await ask('devices/' + (await ask('devices')).browsers[0].id, 'DELETE');
    await until(BOX, 20000);
    assert.equal(await evaluate(SIGNED_IN), false);
  }),
);

test('F-130-T59: closing the browser right after a renewal keeps the new half', { timeout: 120000 }, () => {
  /** How often the half was replaced, as the page keeps it. */
  const count = `parseInt((localStorage.getItem('nerv.browser') ?? '').slice(32, 40), 16)`;
  let before = 0;
  return withNerv(
    async ({ start, page, evaluate, until, call, code, origin }) => {
      await page('Page.navigate', { url: start === 1 ? `${origin}/coding#code=${await code()}` : origin + '/' });
      await until(SIGNED_IN, 30000);
      const now = await evaluate(count);
      // The older half is taken for a minute, so being signed in alone would not show that the new one was lost.
      if (start > 1) assert.equal(now, before + 1);
      before = now;
      await call('Browser.close').catch(() => {});
      await new Promise((done) => setTimeout(done, 1000));
    },
    { starts: 3 },
  );
});

test(
  'F-130-T59: a second sign-in with the same browser name is said in one line, with Revoke',
  { timeout: 120000 },
  () =>
    withNerv(async ({ page, evaluate, until, code, origin, port }) => {
      const note = `document.querySelector('[data-testid="other-sign-in"]')`;
      const signIn = async () => {
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: `${origin}/#code=${await code()}` });
        await until(SIGNED_IN, 30000);
      };
      await signIn();
      assert.equal(await evaluate(`!!${note}`), false);
      await evaluate(`localStorage.clear(), sessionStorage.clear()`);
      await page('Network.clearBrowserCookies');
      await signIn();
      await until(`!!${note}`, 10000);
      assert.ok((await evaluate(`${note}.textContent`)).includes(`127.0.0.1:${port}`));
      await evaluate(`${note}.querySelector('button').click()`);
      await until(`!${note}`, 10000);
      const list = await (
        await fetch(`${origin}/api/devices`, { headers: { authorization: 'Bearer ' + TOKEN } })
      ).json();
      assert.equal(list.browsers.length, 1);
      assert.equal(await evaluate(SIGNED_IN), true, 'the older one was revoked, not this one');
    }),
);
