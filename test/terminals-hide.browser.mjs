// @ts-check
// F-174-T76: hiding and showing all windows of the Coding page, in Chrome (run `npm run build` first) with a real
// terminal host in this process and stand-in shells: the button and Alt+0 hide the windows without taking room or
// resizing the shells, output keeps arriving while hidden, focus moves to the button and back to the window, a waiting
// agent is named in words, reload keeps the choice, opening a terminal shows them all, and at 390 px they show with no
// button. English and Italian, axe clean, no sideways scroll at 390 px. Invented text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { createSocketHostLink } from '../src/terminal-host-link.ts';
import { startHostServer } from '../src/terminal-host-server.ts';
import { hostSecretPath, hostSocketPath } from '../src/terminal-launchd.ts';
import { readTerminalLayout, saveTerminalLayout } from '../src/terminal-layout.ts';
import { recordTerminalClosed, recordTerminalOpen, recordTerminalUnknown } from '../src/terminal-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { openStore } from './fixtures/open-terminals.ts';
import { fakeNodePty } from './fixtures/terminal-host.ts';

const WORDS = {
  en: {
    hide: 'Hide windows',
    showOne: 'Show 1 window',
    showTwo: 'Show 2 windows',
    showTwoWaiting: 'Show 2 windows · 1 waits for you',
    waiting: 'waiting for you',
  },
  it: {
    hide: 'Nascondi le finestre',
    showOne: 'Mostra 1 finestra',
    showTwo: 'Mostra 2 finestre',
    showTwoWaiting: 'Mostra 2 finestre · 1 ti aspetta',
    waiting: 'aspetta te',
  },
};
const NO_FINDINGS = { violations: [], undecided: [] };
const TOKEN = 'k'.repeat(32);
const STORAGE_KEY = 'nerv.coding.windowsHidden';
const skip = process.platform === 'win32' ? 'Unix domain sockets' : false;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`hiding and showing windows on the Coding page (${language})`, { timeout: 180000, skip }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'w-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'h-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const place = { socketPath: hostSocketPath(home), secretPath: hostSecretPath(home) };
    const { spawned, loadPty } = fakeNodePty();
    /** @type {{ index: number; cols: number; rows: number }[]} */
    const resizes = [];
    const loadPtyWithResizes = async () => {
      const base = await loadPty();
      return {
        /** @type {import('../src/terminal-pty.ts').NodePty['spawn']} */
        spawn: (file, args, options) => {
          const index = spawned.length;
          const p = base.spawn(file, args, options);
          const orig = p.resize.bind(p);
          p.resize = (cols, rows) => {
            resizes.push({ index, cols, rows });
            orig(cols, rows);
          };
          return p;
        },
      };
    };
    const pty = (/** @type {number} */ n) => /** @type {NonNullable<(typeof spawned)[number]>} */ (spawned[n]).pty;
    const host = await startHostServer({ ...place, loadPty: loadPtyWithResizes, hangUpMs: 30 });
    const terminals = new Terminals({
      folders: () => [{ id: 'home', label: '~', path: home }],
      record: {
        open: async (x) => recordTerminalOpen(store.ledger, x),
        close: async (x) => recordTerminalClosed(store, x),
        unknown: async (x) => recordTerminalUnknown(store.ledger, x),
      },
      open: openStore(store.db),
      layouts: {
        read: async (device) => readTerminalLayout(store.db, device),
        save: async (device, windows) => saveTerminalLayout(store.db, device, windows),
      },
      lasting: true,
      guard: (command) => command,
      hasProgram: () => true,
      commands: { used: async () => [], use: async () => {} },
      env: { SHELL: '/bin/sh', HOME: home, PATH: '/usr/bin:/bin' },
      startHost: createSocketHostLink({
        ...place,
        ensureRunning: async () => {},
        isAlive: async () => true,
        retryDelaysMs: [20],
      }),
    });
    const server = makeServer(store, TOKEN, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      sessionFile: join(home, 'sessions.json'),
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    await terminals.join();
    const origin = `http://127.0.0.1:${port}`;
    const words = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const signIn = async () => {
          const headers = { authorization: 'Bearer ' + TOKEN };
          const login = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        };
        const hideHost = `document.querySelector('[data-testid="tm-hide"]')`;
        const hideBtn = `document.querySelector('[data-testid="tm-hide"] button')`;
        const hideText = `(${hideBtn}?.textContent ?? '').trim()`;
        const expanded = `${hideBtn}?.getAttribute('aria-expanded')`;
        const screen = `(document.querySelector('[data-testid="tm-screen"] .xterm-rows')?.textContent ?? '')`;
        const phone = (/** @type {boolean} */ mobile) =>
          page('Emulation.setDeviceMetricsOverride', {
            width: mobile ? 390 : 1440,
            height: mobile ? 844 : 900,
            deviceScaleFactor: 1,
            mobile,
          });
        const altZero = async () => {
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'º',
            text: 'º',
            code: 'Digit0',
            windowsVirtualKeyCode: 48,
            modifiers: 1,
          });
          await page('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'º',
            code: 'Digit0',
            windowsVirtualKeyCode: 48,
            modifiers: 1,
          });
        };
        const axe = async (/** @type {boolean} */ hidden) => {
          await evaluate(AXE_SOURCE);
          if (hidden) return evaluate(axeRun('nerv-terminals-panel'));
          assert.deepEqual(
            await evaluate(textContrast('nerv-terminals-panel :is(.xterm-rows, .bx-wl-title)')),
            [],
            'terminal contrast',
          );
          return evaluate(
            axeRun('nerv-terminals-panel', {
              '.xterm-rows': 'measured with textContrast above',
              '.xterm-accessibility': 'the transparent copy of the rows for screen readers',
              '.bx-wl-title': 'measured with textContrast above',
              '.says': 'measured in test/terminal-status.browser.mjs',
              '.bx-wl-state': 'measured in test/terminal-status.browser.mjs',
              '[data-testid="tm-badge"]': 'measured in test/terminal-status.browser.mjs',
            }),
          );
        };

        await signIn();
        await until(`!!document.querySelector('[data-testid="tm-open"]')`, 30000);
        assert.equal(await evaluate(`!!${hideHost}`), false, 'no hide button without windows');

        // Open one terminal: the hide button appears right after the presets.
        await evaluate(`document.querySelector('[data-testid="tm-open"] button').click()`);
        await until(`!!document.querySelector('[data-testid="tm-screen"] .xterm-rows')`, 30000);
        pty(0).emit('line one\r\n');
        await until(`${screen}.includes('line one')`, 10000);
        for (let i = 0; i < 60 && !resizes.length; i++) await new Promise((done) => setTimeout(done, 50));
        assert.ok(resizes.length > 0, 'initial resize reached the shell');

        assert.equal(await evaluate(hideText), words.hide);
        assert.equal(await evaluate(expanded), 'true');
        assert.equal(await evaluate(`${hideBtn}.getAttribute('aria-controls')`), 'tm-windows');
        assert.ok((await evaluate(`${hideHost}.getAttribute('title') ?? ''`)).includes('Alt+0'), 'key in title');
        assert.equal(
          await evaluate(`document.querySelector('.presets')?.nextElementSibling === ${hideHost}`),
          true,
          'button stands right after the presets',
        );

        // Focus inside the terminal, hide with the button: no room taken, no destroy, no resize, focus on the button.
        await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 10000);
        const before = await evaluate(`(() => {
          const panel = document.querySelector('nerv-terminals-panel');
          const area = document.getElementById('tm-windows');
          window.sameScreen = document.querySelector('[data-testid="tm-screen"]');
          return {
            panelHeight: panel.getBoundingClientRect().height,
            areaWidth: area.offsetWidth,
            areaHeight: area.offsetHeight,
          };
        })()`);
        const resizesBefore = resizes.length;
        await evaluate(`${hideBtn}.click()`);
        await until(`${expanded} === 'false'`, 5000);
        assert.equal(await evaluate(hideText), words.showOne);
        assert.equal(await evaluate(`document.activeElement === ${hideBtn}`), true, 'focus moved to the button');
        const whileHidden = await evaluate(`(() => {
          const panel = document.querySelector('nerv-terminals-panel');
          const slot = document.querySelector('.area-slot');
          const area = document.getElementById('tm-windows');
          const style = getComputedStyle(area);
          return {
            panelHeight: panel.getBoundingClientRect().height,
            slotHeight: slot.getBoundingClientRect().height,
            visibility: style.visibility,
            position: style.position,
            inert: area.inert,
            areaWidth: area.offsetWidth,
            areaHeight: area.offsetHeight,
            sameNode: window.sameScreen === document.querySelector('[data-testid="tm-screen"]'),
          };
        })()`);
        assert.equal(whileHidden.slotHeight, 0, 'area slot takes no room');
        assert.equal(whileHidden.panelHeight, before.panelHeight, 'panel stays compact with no empty box');
        assert.equal(whileHidden.visibility, 'hidden');
        assert.equal(whileHidden.position, 'fixed');
        assert.equal(whileHidden.inert, true);
        assert.equal(whileHidden.areaWidth, before.areaWidth, 'real width kept while hidden');
        assert.equal(whileHidden.areaHeight, before.areaHeight, 'real height kept while hidden');
        assert.equal(whileHidden.sameNode, true, 'terminal was not destroyed');
        assert.deepEqual(await axe(true), NO_FINDINGS, 'axe while hidden');

        // Output arrives while hidden; showing again displays it, sends no resize, and returns focus to the terminal.
        pty(0).emit('while hidden\r\n');
        await new Promise((done) => setTimeout(done, 300));
        assert.equal(resizes.length, resizesBefore, 'no resize sent while hidden');
        await evaluate(`${hideBtn}.click()`);
        await until(`${expanded} === 'true'`, 5000);
        assert.equal(await evaluate(hideText), words.hide);
        await until(`${screen}.includes('while hidden')`, 10000);
        await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 5000);
        await new Promise((done) => setTimeout(done, 200));
        assert.equal(resizes.length, resizesBefore, 'no resize sent on showing again');
        assert.deepEqual(await axe(false), NO_FINDINGS, 'axe after showing again');

        // Open an agent terminal and mark it waiting so the hidden label names both the count and the waiting agent.
        await evaluate(`document.querySelector('[data-agent="claude"] button').click()`);
        await until(`document.querySelectorAll('.bx-wl-window').length === 2`, 20000);
        await until(`document.querySelectorAll('[data-testid="tm-screen"] .xterm-rows').length === 2`, 20000);
        pty(1).emit('\x1b]0;Waiting for your approval\x07');
        await until(
          `[...document.querySelectorAll('[data-testid="tm-badge"]')].some((b) => b.textContent.trim() === ${JSON.stringify(words.waiting)})`,
          10000,
        );

        // Alt+0 inside a terminal goes to the program and does not hide the windows.
        await evaluate(`document.querySelector('[data-testid="tm-screen"] textarea').focus()`);
        await until(`document.activeElement === document.querySelector('[data-testid="tm-screen"] textarea')`, 5000);
        const writtenBefore = pty(0).written.length;
        await altZero();
        for (let i = 0; i < 40 && pty(0).written.length === writtenBefore; i++)
          await new Promise((done) => setTimeout(done, 50));
        assert.ok(pty(0).written.length > writtenBefore, 'Alt+0 inside a terminal reached the shell');
        assert.equal(await evaluate(expanded), 'true', 'windows stayed shown');

        // Alt+0 on a window frame hides them, moves focus to the button, and names the count and waiting agent.
        await evaluate(`document.querySelector('.bx-wl-window').focus()`);
        await until(`document.activeElement === document.querySelector('.bx-wl-window')`, 5000);
        await altZero();
        await until(`${expanded} === 'false'`, 5000);
        assert.equal(await evaluate(`document.activeElement === ${hideBtn}`), true, 'Alt+0 moved focus to button');
        assert.equal(await evaluate(hideText), words.showTwoWaiting);
        assert.deepEqual(await axe(true), NO_FINDINGS, 'axe while hidden with a waiting agent');

        // Alt+0 again shows them and puts focus back on the window frame that had it.
        await altZero();
        await until(`${expanded} === 'true'`, 5000);
        await until(`document.activeElement === document.querySelector('.bx-wl-window')`, 5000);

        // Wait for the layout save, hide again, and reload: the hidden state stays across reloads.
        for (let i = 0; i < 60 && readTerminalLayout(store.db, 'dashboard').length < 2; i++)
          await new Promise((done) => setTimeout(done, 50));
        await altZero();
        await until(`${expanded} === 'false'`, 5000);
        assert.equal(await evaluate(`localStorage.getItem(${JSON.stringify(STORAGE_KEY)})`), '1');
        await signIn();
        await until(`document.querySelectorAll('.bx-wl-window').length === 2 && !!${hideBtn}`, 30000);
        assert.equal(await evaluate(expanded), 'false', 'reload keeps windows hidden');
        assert.ok(
          (await evaluate(hideText)).startsWith(words.showTwo),
          'reloaded hidden button shows the real window count',
        );
        assert.equal(await evaluate(`document.querySelector('.area-slot').getBoundingClientRect().height`), 0);
        assert.equal(await evaluate(`document.getElementById('tm-windows').inert`), true);

        // At 390 px the windows are always shown and there is no button, whatever is remembered.
        // F-174-T100: a new window opens on top of the others; side by side, axe reads each one whole.
        await evaluate(`document.querySelector('[data-preset="side"] button').click()`);
        await phone(true);
        await until(`document.querySelectorAll('nerv-terminals-panel [role="tab"]').length === 2`, 10000);
        await until(`document.getElementById('tm-windows').inert === false`, 5000);
        await until(
          `[...document.querySelectorAll('[data-testid="tm-screen"] .xterm-rows')].some((x) => x.checkVisibility() && x.textContent.includes('while hidden'))`,
          20000,
        );
        assert.equal(await evaluate(`${hideHost}.checkVisibility()`), false, 'no hide button at 390 px');
        assert.equal(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          true,
          'no sideways scroll at 390 px',
        );
        assert.deepEqual(await axe(false), NO_FINDINGS, 'axe at 390 px');

        // Back at desktop width they are still hidden, and opening a new terminal shows all of them.
        await phone(false);
        await until(`${hideHost}.checkVisibility() && ${expanded} === 'false'`, 10000);
        await evaluate(`document.querySelector('[data-testid="tm-open"] button').click()`);
        await until(`document.querySelectorAll('.bx-wl-window').length === 3 && ${expanded} === 'true'`, 20000);
        assert.equal(await evaluate(hideText), words.hide);
        assert.equal(await evaluate(`document.getElementById('tm-windows').inert`), false);
        assert.equal(await evaluate(`localStorage.getItem(${JSON.stringify(STORAGE_KEY)})`), null);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await terminals.leave();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      await host.close();
      store.close();
      for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
    }
  });
}
