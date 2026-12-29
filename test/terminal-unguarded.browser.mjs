// @ts-check
// F-174-T73: a terminal without the guard on the Coding page, in Chrome (run `npm run build` first), with a stand-in
// terminal host: it is asked for apart, its window says all the time that nothing is protected, the next one is guarded
// again, and a reload keeps the words. English and Italian, axe clean, no sideways scroll at 390 px. Invented text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { axeRun, AXE_SOURCE } from './fixtures/axe.mjs';

const WORDS = {
  en: { say: 'Nothing is protected here', badge: 'without the guard', folder: 'Home folder' },
  it: { say: 'Qui niente è protetto', badge: 'senza protezione', folder: 'Cartella personale' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a terminal without the guard on the Coding page (${language})`, { timeout: 120000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-unguarded-web-'));
    const store = new Store(':memory:', undefined, { home });
    /** @type {string[][]} */
    const commands = [];
    /** What the Mac's own dialog showed; it stays open until the test answers. */
    /** @type {{ code: string, answer: (yes: boolean) => void }[]} */
    const dialogs = [];
    /** The page shows the service's code before the service asks the Mac. */
    const asked = async (/** @type {number} */ n) => {
      for (let i = 0; dialogs.length < n && i < 200; i++) await delay(50);
      assert.equal(dialogs.length, n);
    };
    let ahead = 0;
    const terminals = new Terminals({
      clock: () => Date.now() + ahead,
      confirm: ({ code }) => new Promise((answer) => dialogs.push({ code, answer })),
      folders: () => [{ id: 'home', label: '~', path: home }],
      record: { open: async () => 'sortie', close: async () => {} },
      guard: (command) => ['guard', ...command],
      startHost: (hear) => ({
        send: (m) => {
          if (m.type === 'open') {
            commands.push(m.command);
            queueMicrotask(() => hear({ type: 'opened', id: m.id }));
          } else if (m.type === 'close') queueMicrotask(() => hear({ type: 'exit', id: m.id, code: 0 }));
        },
        stop: async () => hear({ type: 'gone' }),
      }),
    });
    const token = 'k'.repeat(32);
    const webRoot = resolve('dist/web/browser');
    const server = makeServer(store, token, { webRoot, language, timeZone: 'Europe/Rome', terminals });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const signIn = async () => {
          const headers = { authorization: 'Bearer ' + token };
          const login = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        };
        const at = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
        const says = (/** @type {string} */ id, /** @type {string} */ text) =>
          `!!${at(id)}?.checkVisibility() && ${at(id)}.textContent.includes(${JSON.stringify(text)})`;
        const press = (/** @type {string} */ id) =>
          evaluate(`(() => { const e = ${at(id)}; (e.querySelector('button') ?? e).click(); })()`);
        const axe = async (/** @type {string} */ what) => {
          await evaluate(AXE_SOURCE);
          const { violations } = await evaluate(axeRun('nerv-terminals-panel'));
          assert.deepEqual(violations, [], `axe, ${what}`);
        };
        await signIn();
        await until(`!!${at('tm-unguard')}`, 30000);
        assert.equal(await evaluate(`!!${at('tm-unguard-open')}`), false, 'it is asked for apart');
        await press('tm-unguard');
        await until(says('tm-unguard-why', words.folder), 5000);
        assert.equal(commands.length, 0, 'the first press opens nothing');
        await until(says('tm-unguard-why', '~/.nerv-app'), 5000);
        await axe('the question');
        await press('tm-unguard-open');
        await until(`${at('tm-note')}?.textContent.match(/\\d{4}/)`, 10000);
        await asked(1);
        assert.equal(await evaluate(`${at('tm-note')}.textContent.match(/\\d{4}/)[0]`), dialogs[0]?.code);
        assert.equal(commands.length, 0, 'it waits for the yes at the Mac');
        dialogs[0]?.answer(false);
        await until(`!/\\d{4}/.test(${at('tm-note')}?.textContent ?? '')`, 10000);
        assert.equal(commands.length, 0);
        ahead += 15_000; // after a no, the next question waits a moment
        await press('tm-unguard');
        await until(`!!${at('tm-unguard-open')}`, 5000);
        await press('tm-unguard-open');
        await until(`/\\d{4}/.test(${at('tm-note')}?.textContent ?? '')`, 10000);
        await asked(2);
        dialogs[1]?.answer(true);
        await until(says('tm-unguarded-say', words.say), 30000);
        await until(says('tm-unguarded', words.badge), 5000);
        assert.equal(commands[0]?.[0] === 'guard', false);
        assert.equal(await evaluate(`!!${at('tm-unguard-open')}`), false, 'the choice is not kept');
        await axe('its window');

        await press('tm-open');
        await until(`document.querySelectorAll('nerv-terminal-window').length === 2`, 30000);
        assert.equal(commands[1]?.[0], 'guard');
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="tm-unguarded-say"]').length`), 1);

        await signIn();
        await until(says('tm-unguarded-say', words.say), 30000);
        await until(`!!${at('tm-confirm')}`, 10000);
        assert.equal(dialogs.length, 2, 'a page that comes back asks nobody by itself');
        await axe('a window that waits for a yes');
        await press('tm-confirm');
        await until(`/\\d{4}/.test(${at('tm-state')}?.textContent ?? '')`, 10000);
        await asked(3);
        assert.equal(await evaluate(`${at('tm-state')}.textContent.match(/\\d{4}/)[0]`), dialogs[2]?.code);
        dialogs[2]?.answer(true);
        await until(`!${at('tm-confirm')} && !!document.querySelector('[data-testid="tm-screen"]')`, 10000);

        // B-646: another page of NERV in the same tab and back again is still the page that asked.
        await evaluate('window.sameTab = true');
        await evaluate(`document.querySelector('nerv-page-header a[href="/workshop"]').click()`);
        await until(`location.pathname === '/workshop' && !document.querySelector('nerv-terminals-panel')`, 30000);
        await evaluate('history.back()');
        await until(`${says('tm-unguarded-say', words.say)}`, 30000);
        await until(`!!${at('tm-confirm')} || !!document.querySelector('[data-testid="tm-screen"]')`, 10000);
        await delay(500);
        assert.equal(await evaluate('window.sameTab'), true, 'the page was not loaded again');
        assert.equal(await evaluate(`!!${at('tm-confirm')}`), false, 'the yes given in this tab still counts');
        assert.equal(dialogs.length, 3);
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await until(`document.querySelectorAll('nerv-terminals-panel [role="tab"]').length === 2`, 10000);
        assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'no sideways scroll');
        assert.deepEqual(errors, []);
      });
    } finally {
      await terminals.stop();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
