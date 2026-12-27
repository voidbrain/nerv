// @ts-check
// F-174-T25: a terminal over SSH on the Coding page, in Chrome (run `npm run build` first) with a stand-in `ssh` program:
// the window's header names the computer and says connecting, open or closed; an unknown host key is refused with its
// fingerprint and how the owner trusts it, and Reopen connects once they did; a changed key is a warning; a local window
// says that it runs on this Mac. English and Italian, axe clean, 390 px. Names under .invalid, invented keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { readTerminalLayout, saveTerminalLayout } from '../src/terminal-layout.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { FINGERPRINT, HOSTS, pipeHost, standInSsh } from './fixtures/stand-in-ssh.ts';

const WORDS = {
  en: {
    here: 'This Mac',
    connecting: 'connecting…',
    open: 'open',
    closed: 'closed',
    title: 'Terminal · New box',
    unknown: 'This Mac does not know the key of New box yet, so NERV did not connect.',
    trust: 'NERV never accepts a key by itself.',
    changed: 'The key of Old box is not the one this Mac knows, so NERV did not connect.',
  },
  it: {
    here: 'Questo Mac',
    connecting: 'si collega…',
    open: 'aperto',
    closed: 'chiuso',
    title: 'Terminale · New box',
    unknown: 'Questo Mac non conosce ancora la chiave di New box, quindi NERV non si è collegato.',
    trust: 'NERV non accetta mai una chiave da solo.',
    changed: 'La chiave di Old box non è quella che questo Mac conosce, quindi NERV non si è collegato.',
  },
};
const TOKEN = 'k'.repeat(32);

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a terminal over SSH on the Coding page (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-ssh-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-ssh-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const ssh = standInSsh();
    const terminals = new Terminals({
      folders: () => [{ id: 'home', label: '~', path: home }],
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: {
        read: async (device) => readTerminalLayout(store.db, device),
        save: async (device, windows) => saveTerminalLayout(store.db, device, windows),
      },
      // A plain shell that only stands there.
      guard: (command) => (command[0] === 'ssh' ? command : ['/bin/sh', '-c', 'printf "ready> "; exec sleep 600']),
      hasProgram: () => false,
      startHost: pipeHost,
      sshHosts: () => HOSTS,
      env: { PATH: ssh.path, HOME: home },
    });
    const server = makeServer(store, TOKEN, { webRoot: root, language, timeZone: 'Europe/Rome', terminals });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + TOKEN } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        const click = (/** @type {string} */ sel) =>
          evaluate(
            `(() => { const e = document.querySelector(${JSON.stringify(sel)}); (e.querySelector('button') ?? e).click(); })()`,
          );
        /** The header of the window with this name: its title and the badges beside it. */
        const header = (/** @type {string} */ name) =>
          `(() => { const f = [...document.querySelectorAll('.bx-wl-window')].find((x) => x.querySelector('.bx-wl-name')?.textContent.trim().endsWith(${JSON.stringify(name)})); return f ? [...f.querySelectorAll('.bx-wl-title bx-badge')].map((b) => b.textContent.trim()).join('|') : ''; })()`;
        const says = (/** @type {string} */ name, /** @type {string[]} */ badges) =>
          until(`${header(name)} === ${JSON.stringify(badges.join('|'))}`, 20000);
        const key = `document.querySelector('[data-testid="tm-key"]')`;
        /** A screen that is being drawn replaces its rows, and axe cannot decide the contrast of one that is gone. */
        const settled = `new Promise((done, fail) => {
          const end = setTimeout(() => fail(new Error('the screens never kept still')), 15000);
          let quiet;
          const seen = new MutationObserver(() => wait());
          const wait = () => { clearTimeout(quiet); quiet = setTimeout(() => { seen.disconnect(); clearTimeout(end); done(true); }, 500); };
          for (const rows of document.querySelectorAll('.xterm-rows')) seen.observe(rows, { childList: true, subtree: true });
          wait();
        })`;
        const axe = async (/** @type {string} */ what) => {
          await evaluate(settled);
          assert.deepEqual(
            await evaluate(textContrast('nerv-terminals-panel :is(.bx-wl-title, .key, .bar)')),
            [],
            `${what}: contrast`,
          );
          assert.deepEqual(
            await evaluate(
              axeRun('nerv-terminals-panel', {
                '.bx-wl-title': 'measured with textContrast above',
                '.bx-wl-state': 'measured with textContrast above',
                'bx-badge': 'measured with textContrast above',
                '.key': 'under the active window’s frame; measured with textContrast above',
                '.bar': 'under the active window’s frame; measured with textContrast above',
                '.xterm-rows': 'measured in test/terminals.browser.mjs',
                '.xterm-accessibility': 'the transparent copy of the rows for screen readers',
              }),
            ),
            { violations: [], undecided: [] },
            `${what}: axe`,
          );
        };
        await until(`document.querySelectorAll('[data-testid="tm-host"]').length === 3`, 30000);
        await evaluate(AXE_SOURCE);

        // A local window says where it runs.
        await click('[data-testid="tm-open"]');
        await says(language === 'en' ? 'Home folder' : 'Cartella personale', [w.open, w.here]);

        // An unknown key: refused, the fingerprint, and what the owner does. It never offers to accept it.
        await click('[data-host="New box"]');
        await until(`!!${key}?.textContent.includes(${JSON.stringify(FINGERPRINT)})`, 20000);
        await says('New box', [w.closed, '🔒 SSH']);
        const told = await evaluate(`${key}.textContent.replace(/\\s+/g, ' ')`);
        for (const part of [w.unknown, w.trust, 'ED25519', 'ssh new.invalid']) assert.ok(told.includes(part), told);
        assert.equal(await evaluate(`${key}.querySelectorAll('button').length`), 0, 'no button accepts it');
        await axe('unknown key');

        // Still so after a reload, and at 390 px.
        await new Promise((done) => setTimeout(done, 1300));
        await page('Page.reload');
        await until(`!!${key}?.textContent.includes(${JSON.stringify(FINGERPRINT)})`, 30000);
        await evaluate(AXE_SOURCE);
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        const tab = `[...document.querySelectorAll('[role="tab"]')].find((x) => x.textContent.includes('New box'))`;
        await until(`!!${tab}`, 5000);
        await evaluate(`${tab}.click()`);
        await until(`!!${key}?.checkVisibility()`, 10000);
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= 390'),
          true,
          'no sideways scroll at 390 px',
        );
        await axe('unknown key at 390 px');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await until(`document.querySelectorAll('.bx-wl-window').length === 2`, 5000);

        // The owner trusted it in a terminal of theirs: Open again takes the same window, connecting, then open.
        ssh.set('trusted');
        await click('[data-testid="tm-reopen"]');
        await says('New box', [w.connecting, '🔒 SSH']);
        assert.equal(await evaluate(`!!${key}`), false, 'the key is no longer spoken of');
        await axe('connecting');
        ssh.set('up');
        await says('New box', [w.open, '🔒 SSH']);
        assert.equal(await evaluate(`document.querySelectorAll('.bx-wl-window').length`), 2, 'the same window');
        assert.ok(
          await evaluate(
            `[...document.querySelectorAll('.bx-wl-name')].some((x) => x.textContent.trim() === ${JSON.stringify(w.title)})`,
          ),
        );

        // The link drops: closed, with Open again; nothing connects by itself.
        const starts = ssh.calls().length;
        ssh.set('drop');
        await says('New box', [w.closed, '🔒 SSH']);
        await until(`!!document.querySelector('[data-testid="tm-reopen"]')`, 5000);
        await new Promise((done) => setTimeout(done, 1500));
        assert.equal(ssh.calls().length, starts, 'nothing connects again by itself');

        // Another key than the known one: a warning, with no word of trusting it.
        // `ssh` ends at once, here before the page has asked what is open: its window comes all the same.
        await evaluate(`(() => {
          const ask = window.fetch;
          window.fetch = async (url, init) => {
            if (String(url?.url ?? url).endsWith('/api/terminals') && (init?.method ?? 'GET') === 'GET')
              await new Promise((done) => setTimeout(done, 1000));
            return ask(url, init);
          };
        })()`);
        await click('[data-host="Old box"]');
        await until(`!!${key}`, 20000);
        const warned = await evaluate(`${key}.textContent.replace(/\\s+/g, ' ')`);
        assert.ok(warned.includes(w.changed), warned);
        assert.ok(!/SHA256|ssh changed/.test(warned), warned);
        await axe('changed key');
        assert.deepEqual(errors, []);
        assert.ok(ssh.calls().every((line) => !/StrictHostKeyChecking/i.test(line)));
      });
    } finally {
      await terminals.stop();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      ssh.remove();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
}
