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
  /** The page's address with a sign-in code of its own. */
  const link = async (at = origin) => {
    const headers = { authorization: 'Bearer ' + token };
    const { code } = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
    return `${at}/apps#code=${code}`;
  };
  const open = async (page, at = origin) => {
    const url = await link(at);
    await page('Page.navigate', { url: 'about:blank' });
    await page('Page.navigate', { url });
  };
  return { origin, open, link };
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
      // With the wider letters of other systems one Italian line wraps: one line more.
      const most = process.platform === 'darwin' ? 130 : 140;
      for (const { h } of await boxes()) assert.ok(h >= 100 && h <= most, `${h} px high`);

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
      // The chat with Misato names this page, not the Dashboard.
      await evaluate(`document.querySelector('nerv-workshop-chat .bx-chat-fab').click()`);
      await until(
        `/ ${language === 'it' ? 'App' : 'Apps'}$/.test(${text('nerv-workshop-chat .bx-chat-context')})`,
        10000,
      );
      assert.deepEqual(errors, []);
    });
  });
}

test('F-265-T05: Open and Stop, from the tap to the app and back', { ...posix, timeout: 180000 }, async (t) => {
  /** @type {{ url?: string, referer?: string }[]} */
  const asked = [];
  const app = createServer((req, res) => {
    asked.push({ url: req.url, referer: req.headers.referer });
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Stand-in</title><p>The app</p>');
  });
  await new Promise((done) => app.listen(0, '127.0.0.1', () => done(undefined)));
  t.after(() => {
    app.closeAllConnections();
    return new Promise((done) => app.close(() => done(undefined)));
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (app.address());
  const address = `http://127.0.0.1:${port}/`;
  const m = mac(t, 'on-demand', port);
  const real = appsApi(m.runner, 'darwin');
  /** The next request that ends in `path` is held: a read with the answer of its own moment, a start before it begins. */
  let gate = /** @type {null | { path: string, held: () => void, free: Promise<unknown> }} */ (null);
  const hold = (path) => {
    let release = () => {};
    const free = new Promise((done) => (release = () => done(undefined)));
    const held = new Promise((done) => {
      gate = { path, held: () => done(undefined), free };
    });
    return { held, release: () => release() };
  };
  const { origin, open, link } = await nerv(t, async (req, url) => {
    const mine = gate && url.pathname.endsWith(gate.path) ? gate : null;
    if (!mine) return real(req, url);
    gate = null;
    const read = req.method === 'GET' ? await real(req, url) : null;
    mine.held();
    await mine.free;
    return read ?? real(req, url);
  });
  await browser(async ({ page, evaluate, until, errors, call }) => {
    const tabs = async () =>
      (await call('Target.getTargets')).targetInfos.filter((i) => i.type === 'page' && !/^(about|chrome):/.test(i.url));
    const tab = async (start) => {
      for (const end = Date.now() + 30000; Date.now() < end; await new Promise((done) => setTimeout(done, 100))) {
        const found = (await tabs()).find((i) => i.url.startsWith(start));
        if (found) return found;
      }
      throw Error(`no tab at ${start}: ` + JSON.stringify((await tabs()).map((i) => i.url)));
    };
    const inTab = async (targetId, expression) => {
      const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
      const { result } = await call(
        'Runtime.evaluate',
        { expression, returnByValue: true, userGesture: true },
        sessionId,
      );
      return result.value;
    };
    /** Closed only once it is off the list: until then `tab` would find it again in place of the next one. */
    const closeTab = async (targetId) => {
      await call('Target.closeTarget', { targetId });
      for (let i = 0; i < 300 && (await tabs()).some((other) => other.targetId === targetId); i++)
        await new Promise((done) => setTimeout(done, 50));
    };
    const waiting = origin + '/apps/open?';
    const [openIt, stopIt] = [button('standin', 'open'), button('standin', 'stop')];
    const canOpen = `!!${openIt} && !${openIt}.disabled`;
    const badge = text('[data-app="standin"] bx-badge');
    const verbs = () => m.changes.map(([verb]) => verb);
    /** The page begins a read now, as when its tab comes back into view. */
    const readNow = `document.dispatchEvent(new Event('visibilitychange'))`;
    await open(page);
    await until(canOpen, 30000);

    // Off: the waiting tab opens at the tap and goes on to the app. No sign-in, opener or referrer goes with it.
    // A read that began before the start still says "off": it must not end the wait.
    const early = hold('/apps');
    await evaluate(readNow);
    await early.held;
    await tap(page, openIt);
    for (let i = 0; i < 100 && !m.changes.length; i++) await new Promise((done) => setTimeout(done, 50));
    await new Promise((done) => setTimeout(done, 500)); // the page has the start's answer
    early.release();
    const there = await tab(address);
    assert.equal(there.url, address);
    assert.equal(
      await inTab(there.targetId, 'window.opener === null && document.referrer === "" && history.length'),
      1,
    );
    assert.deepEqual(
      asked.filter((a) => a.url === '/'),
      [{ url: '/', referer: undefined }],
    );
    assert.deepEqual(verbs(), ['bootstrap']);
    await closeTab(there.targetId);

    // Running: the app's own address at once, with nothing started again.
    await until(canOpen);
    await tap(page, openIt);
    const again = await tab(address);
    assert.equal(await inTab(again.targetId, 'window.opener === null && document.referrer'), '');
    await closeTab(again.targetId);
    assert.equal(m.changes.length, 1);

    // Busy: the owner is asked once more; Cancel stops nothing and gives the focus back.
    m.busy = true;
    await evaluate(`${stopIt}.focus()`);
    await tap(page, stopIt);
    await until(`document.querySelector('nerv-apps-page dialog')?.open === true`);
    assert.match(await evaluate(text('nerv-apps-page dialog')), /Stand-in has something unsaved\. Stop anyway\?/);
    await evaluate(AXE_SOURCE);
    assert.deepEqual(await evaluate(axeRun('nerv-apps-page dialog')), NO_FINDINGS);
    await tap(page, `document.querySelector('nerv-apps-page dialog [bx-dialog-actions] button')`);
    await until(`document.querySelector('nerv-apps-page dialog')?.open !== true`);
    assert.equal(m.changes.length, 1);
    await until(`document.activeElement === ${stopIt}`, 5000);
    // The dialog's own close event comes a frame later, and would close one opened before it.
    await evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
    await tap(page, stopIt);
    await until(`document.querySelector('nerv-apps-page dialog')?.open === true`);
    // A read that began before the stop still says "running": the card must not.
    const late = hold('/apps');
    await evaluate(readNow);
    await late.held;
    await tap(page, `document.querySelector('[data-testid="apps-yes"] button')`);
    for (let i = 0; i < 100 && m.changes.length < 2; i++) await new Promise((done) => setTimeout(done, 50));
    await new Promise((done) => setTimeout(done, 500));
    late.release();
    await until(
      `/is off\\. If its page is still open with something unsaved/.test(${text('[data-testid="apps-notice"]')})`,
    );
    assert.equal(await evaluate(badge), 'Off');
    assert.equal(await evaluate(`document.activeElement?.dataset.testid`), 'apps-notice', 'the focus is not lost');
    assert.deepEqual(verbs(), ['bootstrap', 'bootout']);

    // A second Apps page that opened the app before keeps its old answers to itself.
    m.busy = false;
    const second = (await call('Target.createTarget', { url: await link() })).targetId;
    for (let i = 0; i < 300 && !(await inTab(second, canOpen)); i++) await new Promise((done) => setTimeout(done, 100));
    await inTab(second, `${openIt}.click()`);
    await closeTab((await tab(address)).targetId);
    await page('Page.bringToFront');
    await evaluate(readNow);
    await until(`!!${stopIt}`);
    await tap(page, stopIt);
    await until(`${badge} === 'Off' && ${canOpen}`);
    await evaluate(`(() => {
      window.heard = [];
      new BroadcastChannel('nerv-apps').onmessage = (e) => window.heard.push(e.data);
    })()`);
    const slow = hold('/start');
    await tap(page, openIt);
    await slow.held;
    const patient = await tab(waiting);
    await new Promise((done) => setTimeout(done, 2500)); // it has asked at least twice
    const heard = await evaluate('window.heard');
    // The second page may still answer for its own tap; for this one nothing but "waiting" may come before the start.
    const mine = new URL(patient.url).searchParams.get('tap');
    assert.ok(mine);
    const answers = heard.filter((h) => h.tap === mine && h.state !== 'waiting');
    assert.deepEqual(answers, [], 'no other page answers for this tap');
    assert.ok(heard.filter((h) => h.ask === mine).length >= 2, JSON.stringify(heard));
    assert.ok(!(await tabs()).some((i) => i.url === address), 'it does not go on before the app has started');
    assert.match(await inTab(patient.targetId, 'document.body.innerText'), /Stand-in/);
    slow.release();
    await closeTab((await tab(address)).targetId);
    await closeTab(second);
    await until(`!!${stopIt}`);
    await tap(page, stopIt);
    await until(`${badge} === 'Off' && ${canOpen}`);

    // It does not answer: the waiting tab says so, and stays.
    m.mute = true;
    await tap(page, openIt);
    const waits = await tab(waiting);
    for (let i = 0; i < 100 && !/Did not start/.test(await inTab(waits.targetId, 'document.body.innerText')); i++)
      await new Promise((done) => setTimeout(done, 100));
    assert.match(await inTab(waits.targetId, 'document.body.innerText'), /Did not start · log: .*app\.log/);
    await until(`/did not start/.test(${text('[data-testid="apps-notice"]')})`);
    const old = new URL(waits.url).search;
    await closeTab(waits.targetId);

    // The waiting page opened by a link, with no tap on an Apps page that is still there, starts nothing.
    const before = m.changes.length;
    for (const search of ['?app=standin', old]) {
      await page('Page.navigate', { url: `${origin}/apps/open${search}` });
      await until(`/started from the Apps page/.test(${text('[data-testid="opening"]')})`, 15000);
    }
    await evaluate(AXE_SOURCE);
    assert.deepEqual(await evaluate(axeRun('nerv-app-opening')), NO_FINDINGS);
    assert.equal(m.changes.length, before);
    assert.deepEqual(errors, []);
  });
});

test(
  'F-265-T05: two taps on Open before the page is drawn again start the app once',
  { timeout: 120000 },
  async (t) => {
    /** @type {string[]} */
    const asked = [];
    const service = await nerv(t, async (req, url) => {
      if (req.method === 'POST') asked.push(url.pathname);
      return { status: 200, body: { mac: true, apps: drawnApps() } };
    });
    await browser(async ({ page, evaluate, until, errors }) => {
      await service.open(page);
      const openIt = button('chalk', 'open');
      await until(`!!${openIt} && !${openIt}.disabled`, 30000);
      await evaluate(`(() => {
      window.opened = [];
      window.open = (url) => void window.opened.push(url);
    })()`);
      await evaluate(`(() => { const b = ${openIt}; b.click(); b.click(); })()`);
      await new Promise((done) => setTimeout(done, 500));
      assert.equal(await evaluate('window.opened.length'), 1, 'one waiting tab');
      assert.deepEqual(asked, ['/api/apps/chalk/start']);
      assert.deepEqual(errors, []);
    });
  },
);

test('F-265-T07: a Stop on its way holds back a second tap on the same app only', { timeout: 120000 }, async (t) => {
  /** @type {string[]} */
  const asked = [];
  let free = () => {};
  const slow = new Promise((done) => (free = () => done(undefined)));
  const service = await nerv(t, async (req, url) => {
    if (req.method === 'POST') {
      asked.push(url.pathname);
      await slow;
    }
    return { status: 200, body: { mac: true, apps: drawnApps() } };
  });
  await browser(async ({ page, until, errors }) => {
    await service.open(page);
    await until(`!!${button('plans', 'stop')}`, 30000);
    for (const id of ['atlas', 'atlas', 'plans']) await tap(page, button(id, 'stop'));
    for (const id of ['atlas', 'plans']) await until(`${button(id, 'stop')}?.textContent.trim() === 'Stopping…'`, 5000);
    // The button changes before its request reaches the service: wait for both, then a little for one too many.
    for (const end = Date.now() + 5000; asked.length < 2 && Date.now() < end;)
      await new Promise((done) => setTimeout(done, 20));
    await new Promise((done) => setTimeout(done, 300));
    // B-662: two requests sent together may arrive in either order; one of each is what counts.
    assert.deepEqual(asked.toSorted(), ['/api/apps/atlas/stop', '/api/apps/plans/stop']);
    free();
    await until(`${button('plans', 'stop')}?.textContent.trim() === 'Stop'`);
    assert.deepEqual(errors, []);
  });
});

test('F-265-T07: Update and Put back say what they do, and how it ended', { timeout: 180000 }, async (t) => {
  const apps = [drawnApps()[3], troubledApps()[3]];
  const [late, halfway] = apps;
  /** @type {string[]} */
  const asked = [];
  const service = await nerv(t, async (req, url) => {
    if (req.method === 'POST') {
      asked.push(url.pathname);
      const app = url.pathname.includes('hangar') ? late : halfway;
      late.busy = asked.length === 1;
      if (late.busy) return { status: 409, body: { error: 'Hangar has something unsaved.' } };
      app.state = 'updating';
      app.buttons = [];
      return { status: 202, body: { app } };
    }
    return { status: 200, body: { mac: true, apps } };
  });
  const yes = `document.querySelector('[data-testid="apps-yes"] button')`;
  const dialog = `document.querySelector('nerv-apps-page dialog')`;
  const notice = text('[data-testid="apps-notice"]');
  await browser(async ({ page, evaluate, until, errors }) => {
    const answer = async (id, act) => {
      await tap(page, button(id, act));
      await until(`${dialog}?.open === true`);
      const said = await evaluate(text('nerv-apps-page dialog'));
      await tap(page, yes);
      await until(`${dialog}?.open !== true`);
      return said;
    };
    await service.open(page);
    await until(`!!${button('hangar', 'update')}`, 30000);
    // Cancel asks NERV nothing.
    await tap(page, button('hangar', 'update'));
    await until(`${dialog}?.open === true`);
    await evaluate(AXE_SOURCE);
    assert.deepEqual(await evaluate(axeRun('nerv-apps-page dialog')), NO_FINDINGS);
    await tap(page, `document.querySelector('nerv-apps-page dialog [bx-dialog-actions] button')`);
    await until(`${dialog}?.open !== true`);
    await evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
    assert.deepEqual(asked, []);

    assert.match(await answer('hangar', 'update'), /Update Hangar\?.*Installed: 0123456.*89abcde.*keep that tab/);
    await until(`${notice} === 'Hangar: Not updated: it had something unsaved'`);
    await answer('hangar', 'update');
    await until(`${text('[data-app="hangar"] bx-badge')} === 'Updating'`);
    assert.match(await evaluate(notice), /Hangar is being updated/);
    assert.equal(await evaluate(`document.activeElement?.dataset.testid`), 'apps-notice', 'the focus is not lost');
    Object.assign(late, { state: 'running', buttons: ['open', 'stop'], version: '1.3.0', update: undefined });
    await until(`${notice} === 'Hangar now has version 1.3.0.'`, 5000);

    assert.match(await answer('halfway', 'back'), /Back to version 1\.2\.0\. What was saved since .* put aside in/);
    await until(`${text('[data-app="halfway"] bx-badge')} === 'Updating'`);
    Object.assign(halfway, { state: 'unfinished', buttons: ['back'], failed: { why: 'stop' } });
    await until(`/^Halfway: .*it did not stop$/.test(${notice})`, 5000);
    assert.deepEqual(asked, ['/api/apps/hangar/update', '/api/apps/hangar/update', '/api/apps/halfway/back']);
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

test('F-011-T10: a paired panel has its card, and Open leads to its own page', { timeout: 180000 }, async (t) => {
  let panels = [{ id: 'p1', name: 'Desk panel', host: 'desk-1', address: 'http://desk-1.local/nerv' }];
  const service = await nerv(t, async () => ({ status: 200, body: { mac: true, apps: [], panels } }));
  await browser(async ({ page, evaluate, until, errors }) => {
    await service.open(page);
    await until(`!!${button('panel-p1', 'open')}`, 30000);
    assert.equal(await evaluate(text('[data-app="panel-p1"] h3')), '📟 Desk panel');
    assert.equal(await evaluate(`!!document.querySelector('[data-app="panel-p1"] bx-badge')`), false, 'no state shown');
    assert.doesNotMatch(await evaluate(text('nerv-apps-page')), /No app yet/);
    await evaluate(`window.open = (...given) => { window.opened = given; return null; }; 0`);
    await tap(page, button('panel-p1', 'open'));
    assert.deepEqual(await evaluate('window.opened'), [panels[0].address, '_blank', 'noopener,noreferrer']);
    await evaluate(AXE_SOURCE);
    for (const width of [1440, 320]) {
      await size(page, width);
      await until(`innerWidth === ${width}`, 10000);
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, `${width} px`);
      assert.deepEqual(await evaluate(axeRun('nerv-apps-page')), NO_FINDINGS);
    }
    panels = [];
    await until(`!${card('panel-p1')}`, 20000);
    assert.deepEqual(errors, []);
  });
});
