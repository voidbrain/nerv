// @ts-check
// F-174-T45: opening a Coding page window in its own browser window and bringing it back, in Chrome (run `npm run build`
// first) with a stand-in terminal host: one process before/during/after, typing visible in both views, bring back,
// closing the browser window, reloading each side, blocked popup, unsaved editor text, sign-out closing both,
// English and Italian, axe clean, 1440 and 390 px. Invented names and text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WebSocket } from 'ws';
import { recordFileSave } from '../src/file-ledger.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { changeSavedWindow, readTerminalLayout, saveTerminalLayout } from '../src/terminal-layout.ts';
import { FILES_IDS } from '../src/terminal-windows.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const WORDS = {
  en: {
    ownWindow: 'Own window',
    here: 'Terminal is in its own window',
    goesOn: 'It goes on there.',
    show: 'Show it',
    back: 'Bring back',
    blocked: 'The browser blocked the new window. Allow popups for this site in the address bar, then try again.',
    saveFirst: 'Save or empty what you typed before moving this window.',
  },
  it: {
    ownWindow: 'Finestra a parte',
    here: 'Terminale è in una finestra a parte',
    goesOn: 'Continua lì.',
    show: 'Mostrala',
    back: 'Riportala qui',
    blocked:
      'Il browser ha bloccato la nuova finestra. Consenti i popup per questo sito nella barra degli indirizzi, poi riprova.',
    saveFirst: 'Salva o svuota quello che hai scritto prima di spostare questa finestra.',
  },
};
const NO_FINDINGS = { violations: [], undecided: [] };
const TOKEN = 'k'.repeat(32);

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `F-174-T45: Coding page window in its own browser window and back (${language})`,
    { timeout: 240000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-own-win-web-'));
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-own-win-home-')));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const work = join(home, 'code/relay.worktrees/fix-1');
      mkdirSync(work, { recursive: true });
      writeFileSync(join(work, 'notes.md'), 'original\n');
      mkdirSync(join(work, 'plans'));
      const store = new Store(':memory:', undefined, { home });
      /** @type {import('../src/terminals.ts').HostRequest[]} */
      const asked = [];
      /** What the host says; set once it runs. @type {(event: import('../src/terminals.ts').HostEvent) => void} */
      let says = () => {};
      /** @type {string[]} */
      const ids = [];
      const terminals = new Terminals({
        env: { SHELL: '/bin/sh', HOME: home, PATH: '/usr/bin:/bin' },
        folders: () => [
          { id: 'home', label: '~', path: home },
          { id: 'relay/fix-1', label: 'relay · fix-1', path: work, repo: join(home, 'code/relay') },
        ],
        record: { open: async () => 'sortie', close: async () => {} },
        layouts: {
          read: async (device) => readTerminalLayout(store.db, device),
          save: async (device, windows) => saveTerminalLayout(store.db, device, windows),
          change: async (device, id, as) => changeSavedWindow(store.db, device, id, as),
        },
        guard: (command) => command,
        hasProgram: () => true,
        commands: { used: async () => [], use: async () => {} },
        startHost: (hear) => (
          (says = hear),
          {
            send: (m) => {
              asked.push(m);
              if (m.type === 'open') {
                ids.push(m.id);
                queueMicrotask(() => {
                  hear({ type: 'opened', id: m.id });
                  hear({ type: 'data', id: m.id, data: Buffer.from('\x1b[?2004hready> ') });
                });
              } else if (m.type === 'input') hear({ type: 'data', id: m.id, data: Buffer.from(m.data) });
              else if (m.type === 'close') queueMicrotask(() => hear({ type: 'exit', id: m.id, code: 0 }));
            },
            stop: async () => hear({ type: 'gone' }),
          }
        ),
      });
      const server = makeServer(store, TOKEN, {
        webRoot: root,
        language,
        timeZone: 'Europe/Rome',
        terminals,
        files: () => ({ home, projects: [{ id: 'relay/fix-1', label: 'relay · fix-1', path: work }], denied: [] }),
        fileSaves: { record: async (use) => recordFileSave(store.ledger, use) },
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const words = WORDS[language];
      const openCount = () => asked.filter((m) => m.type === 'open').length;
      const closeCount = () => asked.filter((m) => m.type === 'close').length;
      try {
        await browser(async ({ page, evaluate, until, errors, call }) => {
          const tabs = async () =>
            (await call('Target.getTargets')).targetInfos.filter(
              (i) => i.type === 'page' && !/^(about|chrome):/.test(i.url),
            );
          const waitForOwn = async (/** @type {string} */ id) => {
            const expected = `${origin}/coding?window=${id}`;
            for (const end = Date.now() + 30000; Date.now() < end; await new Promise((done) => setTimeout(done, 50))) {
              const found = (await tabs()).find((i) => i.url === expected);
              if (found) return found;
            }
            throw Error(`no own window for ${id}: ${JSON.stringify((await tabs()).map((i) => i.url))}`);
          };
          const waitClosed = async (/** @type {string} */ targetId) => {
            for (const end = Date.now() + 15000; Date.now() < end; await new Promise((done) => setTimeout(done, 50))) {
              if (!(await tabs()).some((i) => i.targetId === targetId)) return;
            }
            throw Error(`window ${targetId} did not close`);
          };
          const attach = async (/** @type {string} */ targetId) => {
            const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
            const subPage = (/** @type {string} */ method, params = {}) => call(method, params, sessionId);
            const subEval = async (/** @type {string} */ expression) => {
              const r = await subPage('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
              if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
              return r.result.value;
            };
            const subUntil = async (/** @type {string} */ expression, timeoutMs = 20000) => {
              const end = Date.now() + timeoutMs;
              while (Date.now() < end) {
                try {
                  if (await subEval(expression)) return;
                } catch {}
                await new Promise((done) => setTimeout(done, 50));
              }
              throw Error(`own window condition timed out: ${expression}`);
            };
            await subPage('Page.enable');
            await subPage('Runtime.enable');
            // It is not in front here; without this its keys go nowhere.
            await subPage('Emulation.setFocusEmulationEnabled', { enabled: true });
            await subPage('Emulation.setEmulatedMedia', {
              features: [{ name: 'prefers-color-scheme', value: 'dark' }],
            });
            return { page: subPage, evaluate: subEval, until: subUntil };
          };
          const tap = (/** @type {string} */ expression) =>
            page('Runtime.evaluate', { expression: `${expression}.click()`, userGesture: true });
          const signIn = async () => {
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + TOKEN },
              })
            ).json();
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
          };

          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await signIn();
          await until(`!!document.querySelector('[data-testid="tm-open"] button:not(:disabled)')`, 30000);
          await evaluate(`document.querySelector('[data-testid="tm-open"] button').click()`);
          const screen = `(document.querySelector('[data-testid="tm-screen"] .xterm-rows')?.textContent ?? '')`;
          await until(`${screen}.includes('ready>')`, 30000);
          const termId = /** @type {string} */ (ids[0]);
          assert.equal(openCount(), 1, 'one process before');
          assert.equal(closeCount(), 0);

          const winSel = `.bx-wl-window[data-window-id="${termId}"]`;
          const popBtn = `document.querySelector('${winSel} [data-testid="tm-own-window"] button')`;
          await until(`!!${popBtn}`, 10000);
          assert.ok((await evaluate(`${popBtn}.getAttribute('aria-label')`)).startsWith(words.ownWindow));

          // 1. Blocked popup: stays in page and says how to allow popups.
          await evaluate(`(() => { window.__realOpen = window.open; window.open = () => null; })()`);
          await tap(popBtn);
          await until(
            `document.querySelector('[data-testid="tm-note"]')?.textContent.trim() === ${JSON.stringify(words.blocked)}`,
            10000,
          );
          assert.equal(await evaluate(`!!document.querySelector('${winSel} [data-testid="ow-away"]')`), false);
          assert.equal(await evaluate(`${screen}.includes('ready>')`), true, 'window stayed in the page');
          await evaluate(`(() => { window.open = window.__realOpen; delete window.__realOpen; })()`);

          // 2. Open in its own window: id-only parameter, Show it / Bring back placeholder, one process.
          await tap(popBtn);
          const target = await waitForOwn(termId);
          const own = await attach(target.targetId);
          await until(`!!document.querySelector('${winSel} [data-testid="ow-away"]')`, 10000);
          // As in the approved picture: which window it is, that it goes on, and Bring back first, as the main button.
          const place = await evaluate(`(() => {
            const box = document.querySelector('${winSel} [data-testid="ow-away"]');
            const buttons = [...box.querySelectorAll('button')];
            return {
              says: [...box.querySelectorAll('p')].map((p) => p.textContent.trim()),
              buttons: buttons.map((b) => b.textContent.trim()),
              main: buttons.map((b) => getComputedStyle(b).backgroundColor === getComputedStyle(b).borderTopColor),
              frame: getComputedStyle(box).borderTopStyle,
            };
          })()`);
          assert.deepEqual(place.says, [words.here, words.goesOn]);
          assert.deepEqual(place.buttons, [words.back, words.show]);
          assert.deepEqual(place.main, [true, false], 'Bring back is the main button');
          assert.equal(place.frame, 'dashed');
          if (process.env.NERV_PICTURES) {
            const { data: png } = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(join(process.env.NERV_PICTURES, `own-window-${language}.png`), Buffer.from(png, 'base64'));
          }
          await own.until(`${screen}.includes('ready>')`, 30000);
          assert.equal(await own.evaluate('location.search'), `?window=${termId}`);
          assert.equal(await own.evaluate('location.hash'), '');
          assert.equal(await own.evaluate('window.name'), '');
          assert.equal(openCount(), 1, 'still one process while in own window');
          assert.equal(closeCount(), 0);

          // Axe on both the Coding page (with away placeholder) and the own window.
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(
              axeRun('nerv-terminals-panel', {
                '.bx-wl-title': 'measured below',
                '[data-testid="tm-badge"]': 'measured in test/terminal-status.browser.mjs',
                '[data-testid="ow-away"]': 'measured below',
              }),
            ),
            NO_FINDINGS,
            'axe Coding page with away window',
          );
          assert.deepEqual(
            await evaluate(textContrast('nerv-terminals-panel :is(.bx-wl-title, [data-testid="ow-away"])')),
            [],
            'contrast away placeholder',
          );
          await own.evaluate(AXE_SOURCE);
          assert.deepEqual(
            await own.evaluate(
              axeRun('nerv-own-window-page', {
                '.xterm-rows': 'measured below',
                '.xterm-accessibility': 'the transparent copy of the rows for screen readers',
                '[data-testid="tm-badge"]': 'measured in test/terminal-status.browser.mjs',
              }),
            ),
            NO_FINDINGS,
            'axe own window',
          );
          assert.deepEqual(
            await own.evaluate(textContrast('nerv-own-window-page :is(.head, .xterm-rows)')),
            [],
            'contrast own window',
          );

          // 3. Type in the own window and see the text in both views (live watching view + brought-back Coding page).
          const watcherLogin = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + TOKEN },
            })
          ).json();
          const watcherSession = (
            await (
              await fetch(origin + '/api/session/exchange', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ code: watcherLogin.code }),
              })
            ).json()
          ).token;
          const { ticket } = await (
            await fetch(`${origin}/api/terminals/${termId}/ticket`, {
              method: 'POST',
              headers: { authorization: 'Bearer ' + watcherSession },
            })
          ).json();
          const watcher = new WebSocket(`${origin.replace('http', 'ws')}/terminal?ticket=${ticket}`, {
            headers: { origin },
          });
          let watched = '';
          watcher.on('message', (data, binary) => {
            if (!binary) return;
            watched += Buffer.isBuffer(data)
              ? data.toString('utf8')
              : Array.isArray(data)
                ? Buffer.concat(data).toString('utf8')
                : Buffer.from(data).toString('utf8');
          });
          await new Promise((done) => watcher.once('open', done));

          await own.evaluate(`document.querySelector('[data-testid="tm-screen"] .xterm-helper-textarea').focus()`);
          for (const key of 'dual-view 17')
            await own.page('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
          await own.until(`${screen}.includes('dual-view 17')`, 10000);
          for (let i = 0; i < 100 && !watched.includes('dual-view 17'); i++)
            await new Promise((done) => setTimeout(done, 50));
          assert.ok(watched.includes('dual-view 17'), 'the live watching view received the typed text');
          watcher.close();

          // 4. Reload the own window: stays signed in, keeps the same process, both find each other again.
          await own.page('Page.reload');
          await own.until(`${screen}.includes('dual-view 17')`, 30000);
          await until(`!!document.querySelector('${winSel} [data-testid="ow-away"]')`, 10000);
          assert.equal(openCount(), 1, 'one process after reloading own window');

          // 5. Reload the Coding page: announces and finds the open own window again, then Bring back works via channel.
          await page('Page.reload');
          await until(`!!document.querySelector('${winSel} [data-testid="ow-away"]')`, 30000);
          await evaluate(`document.querySelector('${winSel} [data-testid="ow-back"] button').click()`);
          await waitClosed(target.targetId);
          await until(`!document.querySelector('${winSel} [data-testid="ow-away"]')`, 10000);
          await until(`${screen}.includes('dual-view 17')`, 30000);
          assert.equal(openCount(), 1, 'still one process after Bring back');
          assert.equal(closeCount(), 0, 'Bring back never ends the terminal');

          // 6. Open again and close the browser window directly: returns to Coding page without ending the terminal.
          await until(`!!${popBtn}`, 10000);
          await tap(popBtn);
          const target2 = await waitForOwn(termId);
          const own2 = await attach(target2.targetId);
          await own2.until(`${screen}.includes('dual-view 17')`, 30000);
          await until(`!!document.querySelector('${winSel} [data-testid="ow-away"]')`, 10000);
          await call('Target.closeTarget', { targetId: target2.targetId });
          await waitClosed(target2.targetId);
          await until(`!document.querySelector('${winSel} [data-testid="ow-away"]')`, 10000);
          await until(`${screen}.includes('dual-view 17')`, 30000);
          assert.equal(openCount(), 1, 'still one process after closing browser window');
          assert.equal(closeCount(), 0, 'closing browser window never ends the terminal');

          // 7. Phone width (390 px): no "Own window" button, no sideways scroll, axe clean.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await until(`!!document.querySelector('nerv-terminals-panel [role="tab"]')`, 10000);
          assert.equal(
            await evaluate(`!!document.querySelector('[data-testid="tm-own-window"]')`),
            false,
            'no Own window on phone',
          );
          assert.equal(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            true,
            'no sideways scroll at 390 px',
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(
              axeRun('nerv-terminals-panel', {
                '.xterm-rows': 'measured in test/terminals.browser.mjs',
                '.xterm-accessibility': 'the transparent copy of the rows for screen readers',
                '.bx-wl-title': 'measured in test/terminals.browser.mjs',
                '[data-testid="tm-badge"]': 'measured in test/terminal-status.browser.mjs',
              }),
            ),
            NO_FINDINGS,
            'axe at 390 px',
          );

          // Back to desktop width: test unsaved editor text refuses to move.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await until(`!!${popBtn}`, 10000);
          await evaluate(`document.querySelector('[data-testid="tm-files"] button').click()`);
          const row = (/** @type {string} */ name) =>
            `[...document.querySelectorAll('[data-testid="fw-tree"] [role="treeitem"]')].find((r) => r.querySelector('.bx-sr-only').textContent === ${JSON.stringify(name)})`;
          const pick = async (/** @type {string} */ name) => {
            await until(`!!${row(name)}`, 10000);
            await evaluate(`${row(name)}.click()`);
          };
          await pick('relay · fix-1');
          await pick('notes.md');
          await until(`!!document.querySelector('[data-testid="fv-edit"] button')`, 20000);
          await evaluate(`document.querySelector('[data-testid="fv-edit"] button').click()`);
          const editorSel = '[data-testid="fv-editor"] :is(.native-edit-context, textarea.inputarea)';
          const typing = `document.querySelector('${editorSel}')`;
          await until(`!!${typing}`, 20000);
          await evaluate(`${typing}.focus()`);
          await page('Input.insertText', { text: 'unsaved ' });
          await until(`!document.querySelector('[data-testid="fv-save"] button').disabled`, 10000);
          const fileId = '00000000-0000-4000-8000-000000000002';
          const tabsBefore = (await tabs()).length;
          const fileSel = `.bx-wl-window[data-window-id="${fileId}"] [data-testid="tm-own-window"] button`;
          const filePop = `document.querySelector('${fileSel}')`;
          await tap(filePop);
          await until(
            `document.querySelector('[data-testid="tm-note"]')?.textContent.trim() === ${JSON.stringify(words.saveFirst)}`,
            10000,
          );
          assert.equal((await tabs()).length, tabsBefore, 'unsaved editor opened no browser window');
          assert.equal(
            await evaluate(`!!document.querySelector('[data-testid="fv-editor"]')`),
            true,
            'editor stayed open',
          );
          await evaluate(`document.querySelector('[data-testid="fv-cancel"] button').click()`);
          await until(`!document.querySelector('[data-testid="fv-editor"]')`, 10000);

          // 7b. Unsaved file in its own window: beforeunload asks before closing, and Bring back stays either way.
          await tap(filePop);
          const fileTarget = await waitForOwn(fileId);
          const ownFile = await attach(fileTarget.targetId);
          const fileWinSel = `.bx-wl-window[data-window-id="${fileId}"]`;
          await until(`!!document.querySelector('${fileWinSel} [data-testid="ow-away"]')`, 10000);
          await ownFile.until(`!!document.querySelector('[data-testid="fv-edit"] button')`, 20000);
          await ownFile.evaluate(`document.querySelector('[data-testid="fv-edit"] button').click()`);
          await ownFile.until(`!!${typing}`, 20000);
          await ownFile.evaluate(`${typing}.focus()`);
          await ownFile.page('Input.insertText', { text: 'own unsaved ' });
          await ownFile.until(`!document.querySelector('[data-testid="fv-save"] button').disabled`, 10000);
          assert.equal(
            await ownFile.evaluate(`!dispatchEvent(new Event('beforeunload', { cancelable: true }))`),
            true,
            'unsaved file in own window triggers beforeunload',
          );
          await ownFile.evaluate(`document.querySelector('[data-testid="ow-back"] button').click()`);
          await ownFile.until(
            `document.querySelector('[data-testid="tm-note"]')?.textContent.trim() === ${JSON.stringify(words.saveFirst)}`,
            10000,
          );
          assert.equal(
            await ownFile.evaluate(`!!document.querySelector('[data-testid="fv-editor"]')`),
            true,
            'own window stayed open on Bring back with unsaved text',
          );
          await evaluate(`document.querySelector('${fileWinSel} [data-testid="ow-back"] button').click()`);
          await until(
            `document.querySelector('[data-testid="tm-note"]')?.textContent.trim() === ${JSON.stringify(words.saveFirst)}`,
            10000,
          );
          await new Promise((done) => setTimeout(done, 300));
          assert.equal(
            (await tabs()).some((i) => i.targetId === fileTarget.targetId),
            true,
            'Coding page Bring back did not close own window holding unsaved text',
          );
          assert.equal(
            await evaluate(`!!document.querySelector('${fileWinSel} [data-testid="ow-away"]')`),
            true,
            'Coding page kept away placeholder while own window held unsaved text',
          );
          await ownFile.evaluate(`document.querySelector('[data-testid="fv-cancel"] button').click()`);
          await ownFile.until(`!document.querySelector('[data-testid="fv-editor"]')`, 10000);
          assert.equal(
            await ownFile.evaluate(`!dispatchEvent(new Event('beforeunload', { cancelable: true }))`),
            false,
            'clean file in own window allows closing',
          );
          await ownFile.evaluate(`document.querySelector('[data-testid="ow-back"] button').click()`);
          await waitClosed(fileTarget.targetId);
          await until(`!document.querySelector('${fileWinSel} [data-testid="ow-away"]')`, 10000);

          // 8. Sign-out in the Coding page closes the own window and signs out both.
          await tap(popBtn);
          const target3 = await waitForOwn(termId);
          const own3 = await attach(target3.targetId);
          await own3.until(`!!document.querySelector('[data-testid="tm-screen"]')`, 30000);
          await fetch(origin + '/api/session/revoke', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + TOKEN },
          });
          await evaluate(`(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
            document.dispatchEvent(new Event('visibilitychange'));
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
            document.dispatchEvent(new Event('visibilitychange'));
          })()`);
          await until(`!!document.querySelector('nerv-sign-in')`, 15000);
          await waitClosed(target3.targetId);

          // 9. Sign-out in the own window signs out the Coding page and closes the own window.
          await signIn();
          await until(`!!${popBtn}`, 30000);
          await tap(popBtn);
          const target4 = await waitForOwn(termId);
          const own4 = await attach(target4.targetId);
          await own4.until(`!!document.querySelector('[data-testid="tm-screen"]')`, 30000);
          await fetch(origin + '/api/session/revoke', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + TOKEN },
          });
          await own4.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
          await waitClosed(target4.targetId);
          await until(`!!document.querySelector('nerv-sign-in')`, 15000);
          assert.equal(openCount(), 1, 'still one process at the end');
          assert.equal(closeCount(), 0);

          // 10. The stored list of windows: an own window changes only its own entry, and Coding follows it.
          const stored = () => readTerminalLayout(store.db, 'dashboard');
          const storedAs = async (/** @type {string} */ what, /** @type {() => boolean} */ is) => {
            for (const end = Date.now() + 10000; Date.now() < end; await new Promise((done) => setTimeout(done, 50)))
              if (is()) return;
            throw Error(`${what}: ${JSON.stringify(stored())}`);
          };
          const has = (/** @type {string} */ id) => stored().some((w) => w.id === id);
          const quiet = () => new Promise((done) => setTimeout(done, 1200));
          const frame = (/** @type {string} */ id) => `.bx-wl-window[data-window-id="${id}"]`;
          const away = (/** @type {string} */ id) => `!!document.querySelector('${frame(id)} [data-testid="ow-away"]')`;
          const pops = (/** @type {string} */ id) =>
            `document.querySelector('${frame(id)} [data-testid="tm-own-window"] button')`;
          const button = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"] button')`;
          await signIn();
          await until(`!!${popBtn}`, 30000);
          await tap(popBtn);
          const own5 = await attach((await waitForOwn(termId)).targetId);
          await own5.until(`!!document.querySelector('[data-testid="tm-screen"]')`, 30000);
          await evaluate(`${button('tm-open')}.click()`);
          await storedAs('the second terminal is stored', () => ids.length === 2 && has(ids[1]));
          says({ type: 'exit', id: termId, code: 0 });
          await own5.until(`!!${button('tm-reopen')}`, 10000);
          await own5.evaluate(`${button('tm-reopen')}.click()`);
          await storedAs('the new id is stored', () => ids.length === 3 && has(ids[2]));
          const newId = /** @type {string} */ (ids[2]);
          await until(away(newId), 10000);
          await quiet();
          assert.deepEqual(
            [has(termId), has(ids[1]), has(newId)],
            [false, true, true],
            'the terminal opened in Coding stays',
          );
          assert.equal(await evaluate(`!!document.querySelector('${frame(termId)}')`), false, 'one place, not two');
          const newTarget = await waitForOwn(newId);
          // B-647: Coding's close button puts only this place away; the terminal goes on in its own window.
          const before = closeCount();
          await evaluate(`document.querySelector('${frame(newId)} [data-testid="tm-close"] button').click()`);
          await storedAs('its place is put away', () => stored().find((w) => w.id === newId)?.state === 'minimized');
          await quiet();
          assert.equal(closeCount(), before, 'the terminal is not ended');
          assert.equal(
            (await tabs()).some((i) => i.targetId === newTarget.targetId),
            true,
            'its own window stays open',
          );
          await own5.evaluate(`${button('tm-close')}.click()`);
          await waitClosed(newTarget.targetId);
          await until(`!document.querySelector('${frame(newId)}')`, 10000);
          await quiet();
          assert.deepEqual([has(termId), has(ids[1]), has(newId)], [false, true, false], 'closed in both lists');

          // 11. A Files window opened in Coding while another changes its folder in its own window.
          const [filesId, moreId] = /** @type {[string, string]} */ (FILES_IDS.slice(0, 2));
          const pathOf = () => stored().find((w) => w.id === filesId)?.path;
          await tap(pops(filesId));
          const filesTarget = await waitForOwn(filesId);
          const own6 = await attach(filesTarget.targetId);
          await own6.until(`!!document.querySelector('[data-testid="fw-tree"] [role="treeitem"]')`, 20000);
          await evaluate(`${button('tm-files')}.click()`);
          await storedAs('the second Files window is stored', () => has(moreId));
          await own6.until(`!!${row('plans')}`, 10000);
          await own6.evaluate(`${row('plans')}.click()`);
          await storedAs('the folder is stored', () => pathOf() === 'plans');
          assert.equal(has(moreId), true, 'the window opened in Coding stays');
          // Coding writes its whole list again.
          await evaluate(`document.querySelector('${frame(moreId)} [data-testid="tm-close"] button').click()`);
          await storedAs('the second Files window is closed', () => !has(moreId));
          assert.equal(pathOf(), 'plans', 'Coding does not write the old folder back');

          // 12. A page the browser brings back from its cache says that it shows again, and gone the next time.
          await evaluate(`(() => {
            window.__said = [];
            new BroadcastChannel('nerv-coding-windows').onmessage = (e) => window.__said.push(e.data.kind);
          })()`);
          for (const event of ['pagehide', 'pageshow', 'pagehide', 'pageshow'])
            await own6.evaluate(`dispatchEvent(new PageTransitionEvent('${event}', { persisted: true }))`);
          await until(`window.__said.join() === 'gone,showing,gone,showing'`, 5000);

          // 13. Coding's close asks an own window with unsaved text first, and keeps its place.
          await tap(pops(fileId));
          const heldTarget = await waitForOwn(fileId);
          const own7 = await attach(heldTarget.targetId);
          await own7.until(`!!${button('fv-edit')}`, 20000);
          await own7.evaluate(`${button('fv-edit')}.click()`);
          await own7.until(`!!${typing}`, 20000);
          await own7.evaluate(`${typing}.focus()`);
          await own7.page('Input.insertText', { text: 'held ' });
          await own7.until(`!${button('fv-save')}.disabled`, 10000);
          await evaluate(`document.querySelector('${frame(fileId)} [data-testid="tm-close"] button').click()`);
          await until(
            `document.querySelector('[data-testid="tm-note"]')?.textContent.trim() === ${JSON.stringify(words.saveFirst)}`,
            10000,
          );
          await quiet();
          assert.deepEqual(
            [await evaluate(away(fileId)), has(fileId), (await tabs()).some((i) => i.targetId === heldTarget.targetId)],
            [true, true, true],
            'the place stays while the own window holds text',
          );
          await own7.evaluate(`${button('fv-cancel')}.click()`);
          await own7.until(`!document.querySelector('[data-testid="fv-editor"]')`, 10000);
          await evaluate(`document.querySelector('${frame(fileId)} [data-testid="tm-close"] button').click()`);
          await waitClosed(heldTarget.targetId);
          await storedAs('the file window is closed', () => !has(fileId));

          // 14. "Back to Coding" makes the own window a whole Coding page: the first page lets go of it.
          saveTerminalLayout(
            store.db,
            'dashboard',
            stored().filter((w) => w.id !== filesId),
          );
          await own6.page('Page.reload');
          await own6.until(`!!document.querySelector('nerv-own-window-page a')`, 30000);
          await until(away(filesId), 10000);
          await own6.evaluate(`document.querySelector('nerv-own-window-page a').click()`);
          await own6.until(`!!document.querySelector('nerv-terminals-panel')`, 30000);
          await until(`!(${away(filesId)})`, 3000);
          await fetch(origin + '/api/session/revoke', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + TOKEN },
          });
          await evaluate(`(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
            document.dispatchEvent(new Event('visibilitychange'));
          })()`);
          await until(`!!document.querySelector('nerv-sign-in')`, 15000);
          await quiet();
          assert.equal(
            (await tabs()).some((i) => i.targetId === filesTarget.targetId),
            true,
            'a Coding page is not closed',
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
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
    },
  );
}
