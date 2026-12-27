// @ts-check
// F-174-T26: the folders and files of a saved SSH host in the Files window, in Chrome (run `npm run build` first), with a
// stand-in `sftp` (test/fixtures/stand-in-sftp.ts) and a stand-in terminal host: no real host. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readTerminalLayout, saveTerminalLayout } from '../src/terminal-layout.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { HOSTS, standInSftp } from './fixtures/stand-in-sftp.ts';

const WORDS = {
  en: {
    files: 'Files',
    hosts: 'Other computers',
    size: '1.2 kB',
    day: 'Jan 2, 2020',
    link: 'way · link',
    noLink: 'way goes through a link: NERV follows none on another computer.',
    key: 'NERV does not know the key of New box: open a terminal on that computer, which shows how to check it.',
    signIn: 'Closed box did not take your sign-in. Try a terminal on that computer.',
    row: 'not opened',
    large: 'This file is too large to show here (over 2 MB).',
  },
  it: {
    files: 'File',
    hosts: 'Altri computer',
    size: '1,2 kB',
    day: '2 gen 2020',
    link: 'way · collegamento',
    noLink: 'way passa per un collegamento: su un altro computer NERV non li segue.',
    key: 'NERV non conosce la chiave di New box: apri un terminale su quel computer, che mostra come controllarla.',
    signIn: 'Closed box non ha accettato il tuo accesso. Prova con un terminale su quel computer.',
    row: 'non aperta',
    large: 'Questo file è troppo grande per mostrarlo qui (oltre 2 MB).',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the files of another computer (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-remote-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-remote-home-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const there = standInSftp();
    there.put('printer/a plan.txt', `${'the plan of the printer\n'.repeat(51)}1234`);
    there.put('printer/large.log', 'x'.repeat(2 * 1024 * 1024 + 1));
    there.put('.ssh/config');
    symlinkSync('printer', join(there.home, 'way'));
    const day = new Date('2020-01-02T12:00:00');
    utimesSync(join(there.home, 'printer/a plan.txt'), day, day);
    const store = new Store(':memory:', undefined, { home });
    /** @type {string[]} */
    const typed = [];
    const terminals = new Terminals({
      env: { SHELL: '/bin/sh', HOME: home, PATH: there.path },
      folders: () => [{ id: 'home', label: '~', path: home }],
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: {
        read: async (device) => readTerminalLayout(store.db, device),
        save: async (device, windows) => saveTerminalLayout(store.db, device, windows),
      },
      guard: (command) => command,
      sshHosts: () => HOSTS.slice(0, 3),
      startHost: (hear) => ({
        send: (m) => {
          if (m.type === 'input') typed.push(String(m.data));
          if (m.type !== 'open') return;
          queueMicrotask(() => {
            hear({ type: 'opened', id: m.id });
            hear({ type: 'data', id: m.id, data: Buffer.from('\x1b[?2004hready> ') });
          });
        },
        stop: async () => hear({ type: 'gone' }),
      }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      files: () => ({ home, projects: [], denied: [] }),
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors, on }) => {
        const J = JSON.stringify;
        const picture = async (/** @type {string} */ name) => {
          if (!PICTURES) return;
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(PICTURES, `${name}-${language}.png`), Buffer.from(data, 'base64'));
        };
        const size = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await size(1440, 1000);
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        const press = (/** @type {string} */ id) =>
          evaluate(`document.querySelector('[data-testid="${id}"] button').click()`);
        await until(`!!document.querySelector('[data-testid="tm-files"]')`, 30000);
        await press('tm-files');
        const rows = `[...document.querySelectorAll('[data-testid="fw-tree"] [role="treeitem"]')]`;
        const text = (/** @type {string} */ r) => `${r}.querySelector('.bx-sr-only').textContent`;
        const starts = (/** @type {string} */ name) => `${rows}.find((r) => ${text('r')}.startsWith(${J(name)}))`;
        const open = async (/** @type {string[]} */ ...names) => {
          for (const name of names) {
            await until(`!!${starts(name)}`, 15000);
            await evaluate(`${starts(name)}.click()`);
          }
        };
        const titles = `[...document.querySelectorAll('.bx-wl-title .bx-wl-name')].map((x) => x.textContent.trim())`;
        const treeNote = `document.querySelector('[data-testid="fw-note"]').textContent.trim()`;
        const fileNote = `document.querySelector('[data-testid="fv-note"]')?.textContent.trim()`;

        await open(words.hosts);
        await until(`!!${starts('Lab')}`, 10000);
        assert.equal(there.calls().length, 0, 'nothing connects before a computer is opened');
        await open('Lab', 'printer');
        await until(`!!${starts('a plan.txt')}`, 15000);
        const line = String(await evaluate(text(starts('a plan.txt')))).replaceAll('\u00a0', ' ');
        assert.equal(line, `a plan.txt · ${words.size} · ${words.day}`);
        assert.equal(await evaluate(text(starts('way'))), words.link);
        assert.equal(await evaluate(`!!${starts('.ssh')}`), false);
        assert.deepEqual(await evaluate(titles), [`${words.files} · printer · Lab`]);
        await open('a plan.txt');
        const code = `(document.querySelector('[data-testid="fv-code"] .view-lines')?.textContent ?? '')`;
        await until(`${code}.includes('printer')`, 20000);
        assert.deepEqual(await evaluate(titles), [`${words.files} · printer · Lab`, 'a plan.txt · Lab']);
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="tm-ssh"]').length`), 2, 'both say SSH');
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="tm-here"]').length`), 0);
        await picture('remote-file');
        await open('large.log');
        await until(`${fileNote} === ${J(words.large)}`, 15000);
        await open('way');
        await until(`${fileNote} === ${J(words.noLink)}`, 15000);
        await open('New box');
        await until(`${treeNote} === ${J(words.key)}`, 15000);
        assert.ok(await evaluate(`${rows}.some((r) => ${text('r')} === ${J(words.row)})`));
        await open('Closed box');
        await until(`${treeNote} === ${J(words.signIn)}`, 15000);
        await picture('remote-refused');

        // A file of the other computer dragged with the mouse onto a terminal pastes its quoted path there.
        await press('tm-open');
        const screen = `document.querySelector('[data-testid="tm-screen"]')`;
        await until(`(${screen}?.querySelector('.xterm-rows')?.textContent ?? '').includes('ready>')`, 30000);
        const middle = (/** @type {string} */ e) =>
          evaluate(
            `(() => { const r = ${e}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
          );
        /** @type {any} */
        let dragged;
        on('Input.dragIntercepted', (/** @type {any} */ e) => (dragged = e.data));
        await page('Input.setInterceptDrags', { enabled: true });
        await evaluate(`${starts('a plan.txt')}.scrollIntoView({ block: 'center' })`);
        const from = await middle(starts('a plan.txt'));
        const to = await middle(screen);
        const mouse = (/** @type {string} */ type, /** @type {object} */ at, buttons = 1) =>
          page('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons, clickCount: 1 });
        await mouse('mousePressed', from);
        await mouse('mouseMoved', { x: from.x + 10, y: from.y + 5 });
        await mouse('mouseMoved', { x: from.x + 30, y: from.y + 10 });
        for (let i = 0; i < 100 && !dragged; i++) await new Promise((done) => setTimeout(done, 50));
        assert.ok(dragged, 'the row can be dragged');
        for (const type of ['dragEnter', 'dragOver', 'drop'])
          await page('Input.dispatchDragEvent', { type, ...to, data: dragged });
        await mouse('mouseReleased', to, 0);
        const pasted = `\x1b[200~'${there.home}/printer/a plan.txt' \x1b[201~`;
        for (let i = 0; i < 100 && !typed.includes(pasted); i++) await new Promise((done) => setTimeout(done, 50));
        assert.ok(typed.includes(pasted), J(typed));

        await evaluate(AXE_SOURCE);
        const measured = {
          '.bx-wl-title': 'measured below',
          'bx-file-tree': 'measured below',
          '[data-testid="fw-note"]': 'measured below',
          'nerv-terminal-window': 'measured in test/terminals.browser.mjs',
          '[data-testid="tm-badge"]': 'measured in test/terminal-status.browser.mjs',
        };
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), { violations: [], undecided: [] });
        assert.deepEqual(
          await evaluate(textContrast('nerv-terminals-panel :is(.bx-wl-title, bx-file-tree, .path, .note)')),
          [],
        );

        // The folder opened last comes back after a reload, on a phone too.
        await open('printer', 'printer');
        await until(`${titles}[0] === ${J(`${words.files} · printer · Lab`)}`, 10000);
        await new Promise((done) => setTimeout(done, 1300));
        await page('Page.reload');
        await until(`!!${starts('a plan.txt')}`, 30000);
        await size(390, 844);
        await until(`!!document.querySelector('nerv-terminals-panel [role="tab"]')`, 10000);
        await evaluate(`document.querySelector('nerv-terminals-panel [role="tab"]').click()`);
        await until(`!!${starts('a plan.txt')}`, 15000);
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
        await picture('remote-narrow');
        assert.deepEqual(errors, []);
      });
    } finally {
      await terminals.stop();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      there.remove();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
}
