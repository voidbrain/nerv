// @ts-check
// F-265-T05: the Apps page (/apps) in Chrome (run `npm run build` first), against the approved drawing in
// docs/design/F-265: the cards, their buttons and heights, both languages and themes, axe, 320 px; Open through the
// waiting tab, Stop with its second question; Open only where NERV is on its own machine. Neutral invented apps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { appsApi } from '../src/apps-api.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { drawnApps, troubledApps } from './fixtures/apps-rows.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { mac, posix } from './fixtures/fake-mac.ts';

const NO_FINDINGS = { violations: [], undecided: [] };
const card = (id) => `document.querySelector('[data-app="${id}"]')`;
const text = (selector) =>
  `(document.querySelector(${JSON.stringify(selector)})?.textContent ?? '').replace(/\\s+/g, ' ').trim()`;
const button = (id, act) => `${card(id)}?.querySelector('[data-act="${act}"] button')`;

/** NERV with the built page and `apps` behind /api/apps. */
async function nerv(t, apps, language = 'en') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-apps-page-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-apps-page-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  const token = 'k'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', apps });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  t.after(async () => {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const open = async (page, at = origin) => {
    const headers = { authorization: 'Bearer ' + token };
    const { code } = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
    await page('Page.navigate', { url: 'about:blank' });
    await page('Page.navigate', { url: `${at}/apps#code=${code}` });
  };
  return { origin, open };
}
const size = (page, width) =>
  page('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 641 });
/** A click as a person's: only then may a page open a tab. */
const tap = (page, expression) => page('Runtime.evaluate', { expression: `${expression}.click()`, userGesture: true });

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-265-T05: the Apps page is the approved drawing (${language})`, { timeout: 180000 }, async (t) => {
    let apps = drawnApps();
    const service = await nerv(
      t,
      async () => ({ status: 200, body: { mac: true, local: 'http://127.0.0.1:4317', apps } }),
      language,
    );
    const words =
      language === 'it'
        ? { running: 'In funzione', always: 'Sempre accesa', update: 'Da aggiornare' }
        : { running: 'Running', always: 'Always on', update: 'Needs an update' };
    await browser(async ({ page, evaluate, until, errors }) => {
      await service.open(page);
      await until(`document.querySelectorAll('[data-app]').length === 7`, 30000);
      await until(`${text('[data-app="atlas"] bx-badge')} === ${JSON.stringify(words.running)}`, 10000);
      assert.match(await evaluate(text('[data-app="atlas"]')), new RegExp(words.always));
      assert.equal(
        await evaluate(text('[data-app="atlas"] h3')),
        '🗺️ Atlas',
        'name and icon come from the registration',
      );
      assert.equal(await evaluate(text('[data-app="hangar"] bx-badge')), words.update);
      const buttons = (id) =>
        evaluate(
          `[...${card(id)}.querySelectorAll('[data-act]')].map((b) => b.dataset.act + (b.querySelector('button').disabled ? ' off' : '')).join()`,
        );
      assert.deepEqual(
        [
          await buttons('atlas'),
          await buttons('chalk'),
          await buttons('plans'),
          await buttons('spots'),
          await buttons('tent'),
        ],
        ['open,stop', 'open', 'open off,stop', 'open', ''],
      );
      // Every card of a row is as high as the others, about the drawing's 118 px.
      const boxes = () =>
        evaluate(
          `[...document.querySelectorAll('[data-app] > section')].map((s) => { const r = s.getBoundingClientRect(); return { y: Math.round(r.y), h: Math.round(r.height) }; })`,
        );
      /** @type {Map<number, { y: number, h: number }[]>} */
      const rows = new Map();
      for (const box of await boxes()) rows.set(box.y, [...(rows.get(box.y) ?? []), box]);
      assert.equal(rows.size, 2);
      for (const row of rows.values()) assert.equal(new Set(row.map((b) => b.h)).size, 1, JSON.stringify(row));
      for (const { h } of await boxes()) assert.ok(h >= 100 && h <= 130, `${h} px high`);

      apps = [...drawnApps(), ...troubledApps()];
      await service.open(page);
      await until(`document.querySelectorAll('[data-app]').length === 11`, 30000);
      assert.match(await evaluate(text('[data-app="taken"]')), /4392.*python/);
      const wide = `document.documentElement.scrollWidth - document.documentElement.clientWidth`;
      await evaluate(AXE_SOURCE);
      for (const [theme, mode] of [
        ['simple', 'dark'],
        ['simple', 'light'],
        ['eva', 'dark'],
      ]) {
        for (const [at, value] of [
          [1, theme],
          [2, mode],
        ])
          await evaluate(
            `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${at}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
          );
        for (const width of [1440, 320]) {
          await size(page, width);
          await new Promise((done) => setTimeout(done, 200));
          assert.deepEqual(
            await evaluate(axeRun('nerv-dashboard main')),
            NO_FINDINGS,
            `axe: ${theme} ${mode} ${width}`,
          );
          assert.ok((await evaluate(wide)) <= 0, `no sideways scroll: ${theme} ${width}`);
          const cut = `[...document.querySelectorAll('[data-app] > section')].filter((s) => s.scrollWidth > s.clientWidth).length`;
          assert.equal(await evaluate(cut), 0, `nothing cut in a card: ${theme} ${width}`);
        }
      }
      // On the phone every button is a finger's size, beside the text.
      await size(page, 390);
      await until(`document.querySelector('[data-app] [data-act] button').getBoundingClientRect().height >= 44`, 5000);
      const small = `[...document.querySelectorAll('[data-app] [data-act] button')].filter((b) => { const r = b.getBoundingClientRect(); return Math.min(r.width, r.height) < 44; }).length`;
      assert.equal(await evaluate(small), 0);
      const chalk = (await boxes())[1];
      assert.ok(chalk.h >= 80 && chalk.h <= 110, `${chalk.h} px high on the phone`);
      assert.deepEqual(errors, []);
    });
  });
}

test('F-265-T05: Open and Stop, from the tap to the app and back', { ...posix, timeout: 180000 }, async (t) => {
  const m = mac(t);
  const { origin, open } = await nerv(t, appsApi(m.runner, 'darwin'));
  /** @type {{ url?: string, referer?: string }[]} */
  const asked = [];
  const app = createServer((req, res) => {
    asked.push({ url: req.url, referer: req.headers.referer });
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Stand-in</title><p>The app</p>');
  });
  await new Promise((done, fail) => {
    app.once('error', fail);
    app.listen(4390, '127.0.0.1', () => done(undefined));
  });
  t.after(() => {
    app.closeAllConnections();
    return new Promise((done) => app.close(() => done(undefined)));
  });
  await browser(async ({ page, evaluate, until, errors, call }) => {
    const tabs = async () =>
      (await call('Target.getTargets')).targetInfos.filter((i) => i.type === 'page' && !/^(about|chrome):/.test(i.url));
    const tab = async (test) => {
      for (const end = Date.now() + 15000; Date.now() < end; await new Promise((done) => setTimeout(done, 100))) {
        const found = (await tabs()).find((i) => test(i.url));
        if (found) return found;
      }
      throw Error('no such tab: ' + JSON.stringify((await tabs()).map((i) => i.url)));
    };
    const inTab = async (targetId, expression) => {
      const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
      return (await call('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result.value;
    };
    await open(page);
    await until(`!!${button('standin', 'open')}`, 30000);

    // Off: the waiting tab opens at the tap and goes on to the app. No sign-in, opener or referrer goes with it.
    await tap(page, button('standin', 'open'));
    const there = await tab((url) => url.startsWith('http://127.0.0.1:4390'));
    assert.equal(there.url, 'http://127.0.0.1:4390/');
    assert.equal(
      await inTab(there.targetId, 'window.opener === null && document.referrer === "" && history.length'),
      1,
    );
    assert.deepEqual(
      asked.filter((a) => a.url === '/'),
      [{ url: '/', referer: undefined }],
    );
    assert.deepEqual(
      m.changes.map(([verb]) => verb),
      ['bootstrap'],
    );
    await call('Target.closeTarget', { targetId: there.targetId });

    // Running: the app's own address at once, with nothing started again.
    await until(`!!${button('standin', 'open')} && !${button('standin', 'open')}.disabled`);
    await tap(page, button('standin', 'open'));
    const again = await tab((url) => url.startsWith('http://127.0.0.1:4390'));
    assert.equal(await inTab(again.targetId, 'window.opener === null && document.referrer'), '');
    await call('Target.closeTarget', { targetId: again.targetId });
    assert.equal(m.changes.length, 1);

    // Busy: the owner is asked once more; Cancel stops nothing.
    m.busy = true;
    await tap(page, button('standin', 'stop'));
    await until(`document.querySelector('nerv-apps-page dialog')?.open === true`);
    assert.match(await evaluate(text('nerv-apps-page dialog')), /Stand-in has something unsaved\. Stop anyway\?/);
    await evaluate(AXE_SOURCE);
    assert.deepEqual(await evaluate(axeRun('nerv-apps-page dialog')), NO_FINDINGS);
    await tap(page, `document.querySelector('nerv-apps-page dialog [bx-dialog-actions] button')`);
    await until(`document.querySelector('nerv-apps-page dialog')?.open !== true`);
    assert.equal(m.changes.length, 1);
    await until(`!${button('standin', 'stop')}.disabled`);
    await tap(page, button('standin', 'stop'));
    await until(`document.querySelector('nerv-apps-page dialog')?.open === true`);
    await tap(page, `document.querySelector('[data-testid="apps-stop-anyway"] button')`);
    await until(
      `/is off\\. If its page is still open with something unsaved/.test(${text('[data-testid="apps-notice"]')})`,
    );
    assert.equal(await evaluate(`document.activeElement?.dataset.testid`), 'apps-notice', 'the focus is not lost');
    assert.equal(await evaluate(text('[data-app="standin"] bx-badge')), 'Off');
    assert.deepEqual(
      m.changes.map(([verb]) => verb),
      ['bootstrap', 'bootout'],
    );

    // It does not answer: the waiting tab says so, and stays.
    m.mute = true;
    await tap(page, button('standin', 'open'));
    const waits = await tab((url) => url.includes('/apps/open?app=standin'));
    for (let i = 0; i < 100 && !/Did not start/.test(await inTab(waits.targetId, 'document.body.innerText')); i++)
      await new Promise((done) => setTimeout(done, 100));
    assert.match(await inTab(waits.targetId, 'document.body.innerText'), /Did not start · log: .*app\.log/);
    await until(`/did not start/.test(${text('[data-testid="apps-notice"]')})`);
    await call('Target.closeTarget', { targetId: waits.targetId });

    // The waiting page opened by a link, with no tap on the Apps page, starts nothing.
    const before = m.changes.length;
    await page('Page.navigate', { url: `${origin}/apps/open?app=standin` });
    await until(`/started from the Apps page/.test(${text('[data-testid="opening"]')})`, 15000);
    await evaluate(AXE_SOURCE);
    assert.deepEqual(await evaluate(axeRun('nerv-app-opening')), NO_FINDINGS);
    assert.equal(m.changes.length, before);
    assert.deepEqual(errors, []);
  });
});

test('F-265-T05: by another name than its own machine’s, NERV opens websites only', { timeout: 180000 }, async (t) => {
  const service = await nerv(t, async () => ({
    status: 200,
    body: { mac: true, local: 'http://127.0.0.1:4317', apps: drawnApps() },
  }));
  await browser(async ({ page, evaluate, until, errors, on }) => {
    const away = 'https://nerv.example.org';
    /** @param {any} paused */
    const answer = async ({ requestId, request }) => {
      const {
        origin: _origin,
        referer: _referer,
        ...headers
      } = Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v]));
      const { method, postData: body } = request;
      const res = await fetch(request.url.replace(away, service.origin), { method, headers, body });
      await page('Fetch.fulfillRequest', {
        requestId,
        responseCode: res.status,
        responseHeaders: ['content-type', 'content-security-policy'].flatMap((name) => {
          const value = res.headers.get(name);
          return value ? [{ name, value }] : [];
        }),
        body: Buffer.from(await res.arrayBuffer()).toString('base64'),
      });
    };
    // The browser or NERV may be closed while the page still asks for something.
    on('Fetch.requestPaused', (/** @type {any} */ paused) => void answer(paused).catch(() => {}));
    await page('Fetch.enable', { patterns: [{ urlPattern: away + '/*' }] });
    await size(page, 390);
    await service.open(page, away);
    await until(`document.querySelectorAll('[data-app]').length === 7`, 30000);
    const open = `[...document.querySelectorAll('[data-app]:has([data-act="open"])')].map((c) => c.dataset.app).join()`;
    assert.equal(await evaluate(open), 'spots');
    assert.equal(await evaluate(`!!${button('atlas', 'stop')}`), true, 'Stop works from the phone');
    assert.match(await evaluate(text('[data-testid="apps-intro"]')), /use NERV at http:\/\/127\.0\.0\.1:4317/);
    assert.deepEqual(errors, []);
  });
});
