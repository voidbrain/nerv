// @ts-check
// F-174-T46: the Coding page's layout for each set of screens, in Chrome with screens it only pretends to have (run
// `npm run build` first): the laptop alone, a second screen that comes and goes, the page on either screen, two pages at
// once, and a window that was on the second screen. English and Italian. Invented folders only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { changeSavedWindow, readTerminalLayout, saveTerminalLayout } from '../src/terminal-layout.ts';
import { FILES_IDS } from '../src/terminal-windows.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const WORDS = {
  en: { second: 'Open it on the second screen', own: 'Own window' },
  it: { second: 'Aprila sul secondo schermo', own: 'Finestra a parte' },
};
const TOKEN = 'k'.repeat(32);
const LAPTOP = '1728x1117';
const DESK = '1728x1117-extended';
const SECOND = '2560x1440-extended';
const [ONE, TWO] = /** @type {[string, string]} */ (/** @type {unknown} */ (FILES_IDS));

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-174-T46: each set of screens gets its own layout back (${language})`, { timeout: 240000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-screens-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-screens-home-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const terminals = new Terminals({
      env: { SHELL: '/bin/sh', HOME: home, PATH: '/usr/bin:/bin' },
      folders: () => [{ id: 'home', label: '~', path: home }],
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: {
        read: async (device, of) => readTerminalLayout(store.db, device, of),
        save: async (device, windows, screens) => saveTerminalLayout(store.db, device, windows, screens),
        change: async (device, id, as) => changeSavedWindow(store.db, device, id, as),
      },
      guard: (command) => command,
      hasProgram: () => true,
      startHost: () => ({ send: () => {}, stop: async () => {} }),
    });
    const server = makeServer(store, TOKEN, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      files: () => ({ home, projects: [], denied: [] }),
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    const kept = (/** @type {string} */ screens) => readTerminalLayout(store.db, 'dashboard', { screens, exact: true });
    const sets = () =>
      store.db
        .prepare('SELECT screens FROM terminal_screen_layouts ORDER BY screens')
        .all()
        .map((r) => r.screens);
    const stored = async (/** @type {string} */ what, /** @type {() => boolean} */ is) => {
      for (const end = Date.now() + 10000; Date.now() < end; await new Promise((done) => setTimeout(done, 50)))
        if (is()) return;
      throw Error(`not stored: ${what}: ${JSON.stringify([sets(), kept(LAPTOP), kept(DESK), kept(SECOND)])}`);
    };
    /** Kept before there were sets. */
    const old = [
      { id: ONE, show: /** @type {const} */ ('files'), folder: 'home', x: 0, y: 0.3, width: 0.3, height: 0.7 },
      { id: TWO, show: /** @type {const} */ ('files'), folder: 'home', x: 0.6, y: 0.3, width: 0.4, height: 0.7 },
    ];
    saveTerminalLayout(store.db, 'dashboard', old);
    try {
      await browser(
        async ({ errors, call }) => {
          const targets = async () => (await call('Target.getTargets')).targetInfos.filter((i) => i.type === 'page');
          /** A page of its own; the fixture's first one has an invented size, and with it no real screen. */
          const attach = async (/** @type {string} */ targetId) => {
            const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
            const page = (/** @type {string} */ method, params = {}) => call(method, params, sessionId);
            const evaluate = async (/** @type {string} */ expression, userGesture = false) => {
              const r = await page('Runtime.evaluate', {
                expression,
                returnByValue: true,
                awaitPromise: true,
                userGesture,
              });
              if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
              return r.result.value;
            };
            const until = async (/** @type {string} */ expression, timeoutMs = 20000) => {
              for (const end = Date.now() + timeoutMs; Date.now() < end;) {
                if (await evaluate(expression).catch(() => false)) return;
                await new Promise((done) => setTimeout(done, 50));
              }
              throw Error(`condition timed out: ${expression}`);
            };
            await page('Page.enable');
            await page('Runtime.enable');
            await page('Emulation.setFocusEmulationEnabled', { enabled: true });
            await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
            // The one call that asks for a permission.
            await page('Page.addScriptToEvaluateOnNewDocument', {
              source: `window.__asked = 0; window.getScreenDetails = async () => { window.__asked++; throw Error('no'); };`,
            });
            const { windowId } = await call('Browser.getWindowForTarget', { targetId });
            const bounds = (/** @type {object} */ b) => call('Browser.setWindowBounds', { windowId, bounds: b });
            return { targetId, page, evaluate, until, bounds };
          };
          const opens = async (/** @type {object} */ at) => {
            const p = await attach(
              (await call('Target.createTarget', { url: 'about:blank', newWindow: true })).targetId,
            );
            await p.bounds({ width: 1500, height: 1000, ...at });
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + TOKEN },
              })
            ).json();
            await p.page('Page.navigate', { url: origin + '/coding#code=' + login.code });
            await p.until(SHOWN, 30000);
            return p;
          };
          const frame = (/** @type {string} */ id) => `document.querySelector('.bx-wl-window[data-window-id="${id}"]')`;
          const SHOWN = `!!${frame(ONE)} && !!${frame(TWO)}`;
          /** Where the two windows stand on the page, in hundredths of its width. */
          const PLACES = `JSON.stringify([${frame(ONE)}, ${frame(TWO)}].map((w) => {
            const r = w.getBoundingClientRect();
            return [Math.round((r.left / innerWidth) * 100), Math.round((r.width / innerWidth) * 100)];
          }))`;
          const preset = (/** @type {string} */ name) =>
            `document.querySelector('[data-preset="${name}"] button').click()`;
          const second = (/** @type {string} */ id) =>
            `document.querySelector('.bx-wl-window[data-window-id="${id}"] [data-testid="tm-second-screen"] button')`;
          const away = (/** @type {string} */ id) =>
            `!!document.querySelector('.bx-wl-window[data-window-id="${id}"] [data-testid="ow-away"]')`;
          const same = (/** @type {string} */ places) => `${PLACES} === ${JSON.stringify(places)}`;

          // 1. The laptop alone: the layout from before there were sets, then its own.
          const coding = await opens({ left: 0, top: 0 });
          assert.equal(await coding.evaluate('screen.isExtended'), false);
          const before = await coding.evaluate(PLACES);
          assert.deepEqual(
            JSON.parse(before).map((/** @type {number[]} */ p) => Math.abs(p[0]) < 3 || Math.abs(p[0] - 60) < 3),
            [true, true],
            before,
          );
          await coding.evaluate(preset('side'));
          await stored('the laptop', () => kept(LAPTOP).length === 2);
          const laptop = await coding.evaluate(PLACES);
          const laptopKept = JSON.stringify(kept(LAPTOP));
          assert.notEqual(laptop, before);

          // 2. A second screen comes: nothing moves, and what is arranged now is the desk's.
          const added = await call('Emulation.addScreen', { left: 1728, top: 0, width: 2560, height: 1440 });
          const screenId = added.screenInfo.id;
          await coding.until('screen.isExtended');
          await stored('the desk', () => kept(DESK).length === 2);
          assert.equal(await coding.evaluate(PLACES), laptop, 'the last one stays');
          await coding.evaluate(preset('one'));
          await stored('the desk arranged', () => JSON.stringify(kept(DESK)) !== laptopKept);
          const desk = await coding.evaluate(PLACES);
          assert.notEqual(desk, laptop);
          assert.equal(JSON.stringify(kept(LAPTOP)), laptopKept);

          // 3. The size of the browser window is no other set.
          await coding.bounds({ width: 1300, height: 800 });
          await coding.until('innerWidth === 1300');
          await new Promise((done) => setTimeout(done, 1500));
          assert.deepEqual(sets(), [LAPTOP, DESK]);
          await coding.bounds({ width: 1500, height: 1000 });

          // 4. A window goes to the second screen. A reload of the page alone finds it there.
          const pops = `document.querySelector('.bx-wl-window[data-window-id="${ONE}"] [data-testid="tm-own-window"] button').click()`;
          const ownOf = async () => (await targets()).find((i) => i.url === `${origin}/coding?window=${ONE}`)?.targetId;
          const ownThere = async () => {
            for (const end = Date.now() + 20000; Date.now() < end; await new Promise((done) => setTimeout(done, 50))) {
              const id = await ownOf();
              if (id) return id;
            }
            throw Error('no own window');
          };
          await coding.evaluate(pops, true);
          const own = await attach(await ownThere());
          await own.bounds({ left: 2000, top: 50 });
          await coding.until(away(ONE));
          await stored('it is in its own window', () => kept(DESK).find((w) => w.id === ONE)?.own === true);
          await own.until(`!!document.querySelector('nerv-files-window')`, 30000);
          await coding.page('Page.reload');
          await coding.until(away(ONE), 30000);
          assert.equal(await coding.evaluate(`!!${second(ONE)}`), false);

          // 5. Everything was closed: no window opens by itself, and the page offers it.
          await coding.page('Page.navigate', { url: 'about:blank' });
          await call('Target.closeTarget', { targetId: own.targetId });
          await coding.page('Page.navigate', { url: origin + '/coding' });
          await coding.until(`!!${second(ONE)}`, 30000);
          assert.equal(await coding.evaluate(PLACES), desk);
          assert.equal(await coding.evaluate(`${second(ONE)}.textContent.trim()`), words.second);
          assert.ok((await coding.evaluate(`${second(ONE)}.getAttribute('aria-label')`)).startsWith(words.second));
          assert.equal(await coding.evaluate(`!!${second(TWO)}`), false, 'the other was never there');
          assert.equal(await ownOf(), undefined);
          const fits = `(() => {
            const b = ${second(ONE)}.getBoundingClientRect(), w = ${frame(ONE)}.getBoundingClientRect();
            return b.left >= w.left && b.right <= w.right && b.height > 0;
          })()`;
          assert.equal(await coding.evaluate(fits), true, 'the button is inside its window');
          await coding.evaluate(AXE_SOURCE);
          assert.deepEqual(
            await coding.evaluate(axeRun('nerv-terminals-panel', { '.bx-wl-title': 'measured in own-window' })),
            { violations: [], undecided: [] },
          );
          if (process.env.NERV_PICTURES) {
            await coding.evaluate(preset('side'));
            await new Promise((done) => setTimeout(done, 300));
            const { data } = await coding.page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(
              join(process.env.NERV_PICTURES, `coding-screens-${language}.png`),
              Buffer.from(data, 'base64'),
            );
            assert.equal(await coding.evaluate(fits), true, 'also in half the width');
            await coding.evaluate(preset('one'));
          }
          await coding.evaluate(`${second(ONE)}.click()`, true);
          const again = await attach(await ownThere());
          await again.until(`!!document.querySelector('nerv-files-window')`, 30000);
          await coding.until(away(ONE));
          await coding.evaluate(
            `document.querySelector('[data-testid="ow-away"] [data-testid="ow-back"] button').click()`,
          );
          await coding.until(`!(${away(ONE)})`);
          await stored('it is back', () => kept(DESK).every((w) => !w.own));
          assert.equal(await coding.evaluate(`!!${second(ONE)}`), false, 'brought back, so not offered');

          // 6. A second page on the other screen keeps a layout of its own, and neither replaces the other's.
          const other = await opens({ left: 1800, top: 20, width: 1600 });
          assert.equal(await other.evaluate('screen.width'), 2560);
          await other.evaluate(preset('side'));
          await stored('the other screen', () => kept(SECOND).length === 2);
          const wide = await other.evaluate(PLACES);
          await coding.evaluate(preset('grid'));
          await coding.until(`!(${same(desk)})`);
          await stored('both', () => JSON.stringify(kept(SECOND)) !== JSON.stringify(kept(DESK)));
          const grid = await coding.evaluate(PLACES);
          await new Promise((done) => setTimeout(done, 1500));
          for (const [p, places] of /** @type {const} */ ([
            [coding, grid],
            [other, wide],
          ])) {
            await p.page('Page.reload');
            await p.until(SHOWN, 30000);
            await p.until(same(places), 5000);
          }
          await call('Target.closeTarget', { targetId: other.targetId });

          // 7. The page moved to the other screen, back, and then the cable out: each time that set's own places.
          await coding.bounds({ left: 1800, top: 20 });
          await coding.until(same(wide), 5000);
          await coding.bounds({ left: 0, top: 0 });
          await coding.until(same(grid), 5000);
          await stored('nothing waits', () => true);
          await new Promise((done) => setTimeout(done, 1500));
          await call('Emulation.removeScreen', { screenId });
          await coding.until('!screen.isExtended');
          await coding.until(same(laptop), 5000);
          assert.deepEqual(sets(), [LAPTOP, DESK, SECOND]);

          // 8. With one screen there is no second one to offer; the plain button stays.
          saveTerminalLayout(
            store.db,
            'dashboard',
            kept(LAPTOP).map((w) => ({ ...w, own: /** @type {const} */ (true) })),
            LAPTOP,
          );
          await coding.page('Page.reload');
          await coding.until(`!!document.querySelector('[data-testid="tm-own-window"]')`, 30000);
          assert.equal(await coding.evaluate(`!!${second(ONE)}`), false);
          assert.equal(await coding.evaluate('window.__asked'), 0, 'no permission is asked for');
          assert.deepEqual(errors, [], 'no page errors');
        },
        { before: ['--screen-info={1728x1117}'] },
      );
    } finally {
      await terminals.stop();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
}
