// @ts-check
// F-267-T03: NERV's own update on an open page, end to end in Chrome (run `npm run build` first): the updater's real
// status file, the real service on one port that is really stopped and started again, and the production build. The
// page names the running step, says that NERV is off and comes back, shows no connection error meanwhile, reloads once
// when the new version answers, and never over what the owner is writing. No real update runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { UPDATE_STEPS, markUpdaterFinished, markUpdaterRunning, markUpdaterStep } from '../src/updater-status.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-update-banner');
const CLEAN = { violations: [], undecided: [] };
const RUN = { channel: 'main', revision: 'b'.repeat(40) };
/** @type {import('../src/manual-update.ts').ManualUpdateResult} */
const DONE = { outcome: 'completed', channel: 'main', revision: RUN.revision, reasons: [], recovery: [] };
const TEXT = `(document.querySelector('[data-testid="update-banner"]')?.textContent ?? '')`;
/** Before the page's own code: its repeated reads can run now instead of after 10 s to 5 minutes, and be waited for. */
const POLLS = `{
  const repeated = new Map(), set = window.setInterval, clear = window.clearInterval, get = window.fetch;
  let open = 0, last = 0;
  window.setInterval = (run, ms, ...more) => {
    const id = set.call(window, run, ms, ...more);
    if (ms >= 5000) repeated.set(id, run);
    return id;
  };
  window.clearInterval = (id) => (repeated.delete(id), clear.call(window, id));
  window.fetch = (...ask) => {
    open++;
    return get.apply(window, ask).finally(() => (open--, (last = performance.now())));
  };
  window.readAll = () => {
    last = performance.now();
    document.dispatchEvent(new Event('visibilitychange'));
    for (const run of [...repeated.values()]) run();
    return repeated.size;
  };
  window.quiet = () => !open && performance.now() - last > 500;
}`;
const says = (/** @type {string} */ text) => `${TEXT}.includes(${JSON.stringify(text)})`;

test(
  'F-267-T03: an open page follows the update, waits while NERV is off and reloads once, never over typed text',
  { timeout: 240000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-f267-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-f267-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    // A well base: what is red in this test, the update made red.
    let brainAlive = true;
    let saved = 'en';
    const doctor = store.doctor.bind(store);
    Object.assign(store, {
      doctor: () => ({ ...doctor(), processes: { nervous: true, brainAlive }, degraded: [] }),
      agenda: () => {
        if (!brainAlive) throw new Error('nervous agenda timed out after 5000 ms; outcome may be unknown.');
        return { state: 'off' };
      },
      modelUsage: async (/** @type {any} */ before, /** @type {any} */ limit) => store.usage.page(before, limit),
      // F-267-T04: kept, as NERV keeps it: after a choice the page reads the saved language again.
      languageSettings: async () => ({ language: saved }),
      setLanguage: async (/** @type {string} */ language) => ({ language: (saved = language) }),
    });
    const token = 'u'.repeat(32);
    let port = 0;
    /** @type {import('node:http').Server} */
    let server;
    const start = async () => {
      server = makeServer(store, token, {
        webRoot: root,
        language: 'en',
        timeZone: 'Europe/Rome',
        updaterHome: home,
        sessionFile: join(home, 'sessions.json'),
      });
      await new Promise((done) => server.listen(port, '127.0.0.1', () => done(undefined)));
      port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    };
    const stop = () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
    await start();
    const origin = `http://127.0.0.1:${port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const shot = async (/** @type {string} */ name) => {
          if (!process.env.NERV_SHOT_DIR) return;
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(process.env.NERV_SHOT_DIR, name + '.png'), Buffer.from(data, 'base64'));
        };
        const open = async (/** @type {string} */ path) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: `${origin}${path}#code=${login.code}` });
        };
        /** Every section reads once more, and has its answer. */
        const readAll = async () => {
          assert.ok((await evaluate(`readAll()`)) >= 5, 'the sections read by themselves');
          await until(`quiet()`, 15000);
        };
        const noError = async () => {
          const text = await evaluate(`document.body.innerText`);
          assert.doesNotMatch(
            text,
            /not reached|Internal error|Request failed|could not|unreachable|timed out|process is down/i,
          );
        };
        const width = (/** @type {number} */ w, /** @type {number} */ h) =>
          page('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 500 });

        // The dashboard: started from a terminal, so nothing on the page asked for it.
        await page('Page.addScriptToEvaluateOnNewDocument', { source: POLLS });
        await open('/full');
        await until(`document.body.innerText.toLowerCase().includes('connected · live')`, 30000);
        await evaluate(`window.before = true`);
        assert.equal(await evaluate(TEXT), '');
        markUpdaterRunning(home, RUN);
        // As the updater leaves it once the install folder has the new version and it begins the stop (withUpdaterSteps).
        const file = join(home, 'updater-status.json');
        writeFileSync(
          file,
          JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), release: '1.1748', down: true }),
        );
        markUpdaterStep(home, UPDATE_STEPS.en.stop);
        // The stream says it: far sooner than the 30 s look.
        await until(says('NERV is updating to v1.1748: Stopping the service'), 10000);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), CLEAN, 'axe on the running step');
        const colour = `getComputedStyle(document.querySelector('[data-testid="update-banner"]')).borderTopColor`;
        const ring = `getComputedStyle(document.querySelector('nerv-update-banner .bx-spinner-ring'))`;
        assert.equal(await evaluate(`${ring}.borderTopStyle`), 'solid', 'the spinner is drawn');
        const calm = await evaluate(colour);
        await shot('1440-1-running');

        // The brain goes first: every section reads a base that is stopping.
        brainAlive = false;
        await readAll();
        await noError();
        await stop();
        await until(says('NERV is off while it updates'), 15000);
        // Every section's own poll meets a NERV that is off, and so does the stream's stand-in, which reads every 5 s.
        await readAll();
        await new Promise((done) => setTimeout(done, 6000));
        assert.ok(await evaluate(says('Last step: Stopping the service')));
        await noError();
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="service-waiting"]')`), false, 'one line');
        await shot('1440-2-off');
        await evaluate(`{ const now = Date.now; Date.now = () => now() + 180000; }`);
        await until(says('NERV has not answered for 3 minutes'), 5000);
        assert.ok(await evaluate(says('tail -n 50 ~/.nerv/updater.log')));
        assert.deepEqual(await evaluate(AXE), CLEAN, 'axe on the late line');
        assert.notEqual(await evaluate(colour), calm, 'late does not look like a normal step');
        await shot('1440-3-late');

        markUpdaterStep(home, UPDATE_STEPS.en.verify);
        await start();
        await until(says('Checking that NERV answers'), 15000);
        // The sections read a base whose brain has not started yet.
        await readAll();
        await noError();
        brainAlive = true;
        markUpdaterFinished(home, DONE);
        await until(
          `window.before === undefined && document.body.innerText.toLowerCase().includes('connected')`,
          30000,
        );
        await evaluate(`window.after = true`);
        await until(`document.body.innerText.toLowerCase().includes('connected · live')`, 30000);
        await readAll();
        assert.equal(await evaluate(`window.after`), true, 'reloaded once');
        assert.equal(await evaluate(TEXT), '');
        await shot('1440-4-back');

        // The phone, on Home, with a message half written.
        await width(390, 844);
        await open('/');
        const field = `document.querySelector('main textarea, main input[type="text"], main input:not([type])')`;
        await until(`!!${field}`, 30000);
        await evaluate(`${field}.focus()`);
        await page('Input.insertText', { text: 'A half-written note' });
        await evaluate(`scrollTo(0, 0); window.before = true`);
        markUpdaterRunning(home, RUN);
        markUpdaterStep(home, UPDATE_STEPS.en.plan);
        // Shown again, the page looks at once.
        await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
        await until(says('Checking the update plan'), 10000);
        await shot('390-1-running');
        await stop();
        await until(says('NERV is off while it updates'), 15000);
        await noError();
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, 'fits a phone');
        await shot('390-2-off');
        markUpdaterFinished(home, DONE);
        await start();
        await until(says('NERV is updated'), 20000);
        await until(says('Something on this page is not finished'), 15000);
        assert.equal(await evaluate(`window.before`), true, 'no reload over what is written');
        assert.equal(await evaluate(`${field}.value`), 'A half-written note');
        assert.deepEqual((await evaluate(AXE_SOURCE), await evaluate(AXE)), CLEAN, 'axe on the offer');
        await shot('390-3-offer');
        await evaluate(`document.querySelector('nerv-update-banner bx-button button').click()`);
        await until(`window.before === undefined && !!${field}`, 30000);

        // An update that did not complete says why, in the page's language, until it is closed.
        await until(`!!document.querySelector('nerv-home-chat')`, 15000);
        await evaluate(
          `{ const s = document.querySelector('nerv-language-control select'); s.value = 'it'; s.dispatchEvent(new Event('change')); }`,
        );
        markUpdaterRunning(home, RUN);
        await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
        await until(says('NERV si aggiorna: avviato'), 10000);
        markUpdaterFinished(home, { ...DONE, outcome: 'refused', reasons: ['An invented reason.'] });
        await until(says('An invented reason.'), 10000);
        await shot('390-4-refused');
        await evaluate(`document.querySelector('nerv-update-banner bx-button button').click()`);
        await until(`${TEXT} === ''`, 5000);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await stop();
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
