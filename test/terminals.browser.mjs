// @ts-check
// F-174-T02: the terminals on the Coding page, in Chrome (run `npm run build` first) with a stand-in terminal host, so
// it runs without node-pty: open one, type, see its output, reload and see it again, close it; the reasons shown while
// terminals are off; English and Italian, axe clean, no sideways scroll at 390 px. Invented text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    noGuard: "Terminals are off on this base: the protection of NERV's own folders works only on macOS.",
    readOnly: 'relay · read-only',
    noPackage: 'Terminals are off on this base: the node-pty package is not installed.',
    ended: 'The terminal ended. Exit code: 0',
  },
  it: {
    noGuard: 'I terminali non sono attivi su questa base: la protezione delle cartelle di NERV funziona solo su macOS.',
    readOnly: 'relay · sola lettura',
    noPackage: 'I terminali non sono attivi su questa base: il pacchetto node-pty non è installato.',
    ended: 'Il terminale è finito. Codice di uscita: 0',
  },
};
const NO_FINDINGS = { violations: [], undecided: [] };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`terminals on the Coding page (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-terminals-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-terminals-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, { codingJobList: async () => [] });
    /** @type {import('../src/terminals.ts').HostRequest[]} */
    const asked = [];
    let guarded = false;
    let installed = false;
    const terminals = new Terminals({
      folders: () => [
        { id: 'relay', label: 'relay', path: home, readOnly: true },
        { id: 'home', label: '~', path: home },
        { id: 'relay/fix-1', label: 'relay · fix-1', path: home },
      ],
      record: { open: async () => 'sortie', close: async () => {} },
      mains: { mains: async () => new Map(), moved: async () => ['relay'] },
      get guard() {
        return guarded ? (/** @type {string[]} */ command) => command : undefined;
      },
      installed: () => installed,
      startHost: (hear) => ({
        send: (m) => {
          asked.push(m);
          const { id } = m;
          queueMicrotask(() => {
            if (m.type === 'open') {
              hear({ type: 'opened', id });
              hear({ type: 'data', id, data: Buffer.from('\x1b[?2004h\x1b[cready> ') });
            } else if (m.type === 'input') hear({ type: 'data', id, data: Buffer.from(m.data) });
            else if (m.type === 'close') hear({ type: 'exit', id, code: 0 });
          });
        },
        stop: async () => hear({ type: 'gone' }),
      }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', terminals });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const signIn = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        };
        const text = (id) => `(document.querySelector('[data-testid="${id}"]')?.textContent ?? '').trim()`;
        const press = (id) =>
          evaluate(
            `(() => { const e = document.querySelector('[data-testid="${id}"]'); (e.querySelector('button') ?? e).click(); })()`,
          );
        const screen = `(document.querySelector('[data-testid="tm-screen"] .xterm-rows')?.textContent ?? '')`;

        await signIn();
        await until(`${text('tm-off')} === ${JSON.stringify(words.noGuard)}`, 30000);
        guarded = true;
        await signIn();
        await until(`${text('tm-off')} === ${JSON.stringify(words.noPackage)}`, 30000);
        installed = true;

        await signIn();
        await until(`!!document.querySelector('[data-testid="tm-open"]')`, 30000);
        const options = `[...document.querySelectorAll('[data-testid="tm-folder"] option')]`;
        await until(`${options}.some((o) => o.textContent.trim() === ${JSON.stringify(words.readOnly)})`, 10000);
        assert.notEqual(
          await evaluate(
            `document.querySelector('[data-testid="tm-folder"] select').selectedOptions[0].textContent.trim()`,
          ),
          words.readOnly,
          'a protected folder is never the default',
        );
        await press('tm-open');
        await until(`${screen}.includes('ready>')`, 30000);
        await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 10000);
        for (const key of 'caffè 42') await page('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
        await until(`${screen}.includes('caffè')`, 10000);
        assert.ok(
          asked.some((m) => m.type === 'resize' && m.cols > 20),
          'the shell learns the size of the page',
        );

        // A paste longer than one frame of the socket arrives whole.
        const typed = () => asked.reduce((n, m) => n + (m.type === 'input' ? m.data.length : 0), 0);
        const before = typed();
        await evaluate(`(() => {
          const data = new DataTransfer();
          data.setData('text/plain', 'x'.repeat(100000));
          document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        })()`);
        for (let i = 0; i < 100 && typed() < before + 100000; i++) await new Promise((done) => setTimeout(done, 50));
        const marks = '\x1b[200~\x1b[201~'.length;
        for (let i = 0; i < 20 && typed() < before + 100000 + marks; i++)
          await new Promise((done) => setTimeout(done, 50));
        assert.equal(typed() - before, 100000 + marks, 'the whole paste, between the marks the shell asked for');
        const answers = () => asked.filter((m) => m.type === 'input' && String(m.data).startsWith('\x1b[?')).length;
        assert.equal(answers(), 1, 'the emulator answers what the program asked at its start');

        await evaluate(AXE_SOURCE);
        // xterm lays its cursor layer over the rows, so axe cannot decide their contrast: it is measured below.
        const measured = { '.xterm-rows': 'measured with textContrast below' };
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), NO_FINDINGS, 'axe');
        assert.deepEqual(
          await evaluate(textContrast('nerv-terminals-panel .xterm-rows')),
          [],
          'terminal text contrast',
        );

        // A reload: the terminal is still there with its last output.
        await signIn();
        await until(`document.querySelectorAll('[data-testid="tm-list"] li').length === 1`, 30000);
        await evaluate(`document.querySelector('[data-testid="tm-list"] li button').click()`);
        await until(`${screen}.includes('ready>') || ${screen}.includes('xxx')`, 30000);
        await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 10000);
        assert.equal(answers(), 1, 'the question in the replay is not answered again');

        // A job's page has no terminals; back on the list they are there, with their last output.
        const goTo = (address) =>
          evaluate(`history.pushState(null, '', '${address}'); dispatchEvent(new PopStateEvent('popstate'))`);
        await goTo('/coding/jobs/job-1');
        await until(`!!document.querySelector('nerv-job-page')`, 10000);
        assert.equal(await evaluate(`!!document.querySelector('nerv-terminals-panel')`), false);
        await goTo('/coding');
        await until(`document.querySelectorAll('[data-testid="tm-list"] li').length === 1`, 10000);
        await evaluate(`document.querySelector('[data-testid="tm-list"] li button').click()`);
        await until(`${screen}.includes('ready>') || ${screen}.includes('xxx')`, 30000);
        assert.equal(asked.filter((m) => m.type === 'close').length, 0, 'leaving the list closes no terminal');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 300));
        assert.ok(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          'no sideways scroll at 390 px',
        );

        await press('tm-close');
        await until(`${text('tm-note')} === ${JSON.stringify(words.ended)}`, 10000);
        await until(`!document.querySelector('[data-testid="tm-list"]')`, 10000);
        await until(`(${text('tm-moved')} ?? '').includes('relay')`, 10000);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await terminals.stop();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
    }
  });
}
