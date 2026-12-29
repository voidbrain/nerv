// @ts-check
// F-174-T72: the terminals on the Coding page through a restart of NERV, in Chrome (run `npm run build` first), with a
// real terminal host in this process and stand-in shells: the window joins again by itself and shows each line once,
// also when only the host's connection broke; terminals of an older host and unknown ones are named with Close only.
// English and Italian, axe clean, no sideways scroll at 390 px. Invented text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { TERMINAL_PROTOCOL } from '../src/terminal-channel.ts';
import { createSocketHostLink } from '../src/terminal-host-link.ts';
import { startHostServer } from '../src/terminal-host-server.ts';
import { hostSecretPath, hostSocketPath } from '../src/terminal-launchd.ts';
import { readTerminalLayout, saveTerminalLayout } from '../src/terminal-layout.ts';
import { recordTerminalClosed, recordTerminalOpen, recordTerminalUnknown } from '../src/terminal-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { openStore } from './fixtures/open-terminals.ts';
import { fakeNodePty, openAtHost } from './fixtures/terminal-host.ts';

const WORDS = {
  en: {
    joining: 'Joining the terminal again…',
    rejoining: 'NERV is joining its terminals again. More can be opened in a moment.',
    inputLost: 'Too much was typed while NERV was connecting again: none of it was sent.',
    lost: 'The connection broke. The terminal is still open.',
    again: 'Connect again',
    older:
      'These terminals are from before the update and cannot be shown. They go on until they end or you close them; more can be opened only after that.',
    unknown: 'NERV did not open these terminals, so it does not show them. You can close them.',
    oldHost: 'A new terminal opens once the terminal service from before the update has ended.',
    names: ['Claude Code · Home folder', 'Terminal 1'],
    close: ['Close · Claude Code · Home folder', 'Close · Terminal 1'],
  },
  it: {
    joining: 'Mi ricollego al terminale…',
    rejoining: 'NERV si sta ricollegando ai suoi terminali. Tra poco se ne possono aprire altri.',
    inputLost: 'Hai scritto troppo mentre NERV si ricollegava: non è stato inviato niente.',
    lost: 'Il collegamento si è interrotto. Il terminale è ancora aperto.',
    again: 'Collega di nuovo',
    older:
      'Questi terminali sono di prima dell’aggiornamento e non si possono mostrare. Vanno avanti finché finiscono o li chiudi; solo dopo se ne aprono altri.',
    unknown: 'NERV non ha aperto questi terminali, quindi non li mostra. Puoi chiuderli.',
    oldHost: 'Un terminale nuovo si apre quando è finito il servizio dei terminali di prima dell’aggiornamento.',
    names: ['Claude Code · Cartella personale', 'Terminale 1'],
    close: ['Chiudi · Claude Code · Cartella personale', 'Chiudi · Terminale 1'],
  },
};
const NO_FINDINGS = { violations: [], undecided: [] };
const TOKEN = 'k'.repeat(32);
const skip = process.platform === 'win32' ? 'Unix domain sockets' : false;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`terminals go on through a restart (${language})`, { timeout: 180000, skip }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'w-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'h-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const place = { socketPath: hostSocketPath(home), secretPath: hostSecretPath(home) };
    const { spawned, loadPty } = fakeNodePty();
    const pty = (/** @type {number} */ n) => /** @type {NonNullable<(typeof spawned)[number]>} */ (spawned[n]).pty;
    let host = await startHostServer({ ...place, loadPty, hangUpMs: 30 });
    /** launchd's answer is held back while this waits, so the page can be seen meanwhile. */
    let answer = Promise.resolve();
    /** B-607-T03: ticket requests held without answering, to verify the window's time limit. */
    let holdTickets = 0;
    let ticketRequests = 0;
    let ticketAborted = 0;
    let port = 0;
    const serve = async () => {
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
        startHost: createSocketHostLink({
          ...place,
          ensureRunning: async () => {},
          isAlive: async () => (await answer, true),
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
      const [handleRequest] = /** @type {import('node:http').RequestListener[]} */ (server.listeners('request'));
      assert.ok(handleRequest);
      server.removeAllListeners('request');
      server.on('request', (req, res) => {
        if (req.method === 'POST' && /^\/api\/terminals\/[^/]+\/ticket$/.test(req.url ?? '')) {
          ticketRequests++;
          if (holdTickets > 0) {
            holdTickets--;
            res.on('close', () => {
              if (!res.writableEnded) ticketAborted++;
            });
            return;
          }
        }
        handleRequest.call(server, req, res);
      });
      await new Promise((done) => server.listen(port, '127.0.0.1', () => done(undefined)));
      port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
      await terminals.join();
      const stop = async () => {
        await terminals.leave();
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
      };
      return { terminals, stop };
    };
    let service = await serve();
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
        const text = (/** @type {string} */ id) =>
          `(document.querySelector('[data-testid="${id}"]')?.textContent ?? '').trim()`;
        const bar = `(document.querySelector('[data-testid="tm-state"] span')?.textContent ?? '').trim()`;
        const screen = `(document.querySelector('[data-testid="tm-screen"] .xterm-rows')?.textContent ?? '')`;
        const openOff = `document.querySelector('[data-testid="tm-open"] button').disabled`;
        const axe = async () => {
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(textContrast('[data-testid="tm-state"]')), [], 'contrast of the bar');
          return evaluate(
            axeRun('nerv-terminals-panel', {
              '.xterm-rows': 'measured in test/terminals.browser.mjs',
              '.xterm-accessibility': 'the transparent copy of the rows for screen readers',
              '.bx-wl-title': 'measured in test/terminals.browser.mjs',
              // The active window's frame lies over it.
              '[data-testid="tm-state"]': 'measured with textContrast below',
            }),
          );
        };
        const phone = (/** @type {boolean} */ mobile) =>
          page('Emulation.setDeviceMetricsOverride', {
            width: mobile ? 390 : 1440,
            height: mobile ? 844 : 900,
            deviceScaleFactor: 1,
            mobile,
          });
        const fits = `document.documentElement.scrollWidth <= document.documentElement.clientWidth`;

        await signIn();
        await until(`!!document.querySelector('[data-testid="tm-open"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="tm-open"] button').click()`);
        await until(`!!document.querySelector('[data-testid="tm-screen"] .xterm-rows')`, 30000);
        const first = (await service.terminals.list()).terminals[0]?.id;
        assert.ok(first);
        pty(0).emit('line one\r\n');
        await until(`${screen}.includes('line one')`, 10000);

        // F-174-T100: a new window opens on top of the others; side by side, axe reads each one whole.
        await evaluate(`document.querySelector('[data-preset="side"] button').click()`);
        await new Promise((done) => setTimeout(done, 300));
        // NERV restarts: the window says so, and shows what was written meanwhile without a click or a reload.
        await evaluate(`window.sameLoad = true`);
        await service.stop();
        await until(`${bar} === ${JSON.stringify(words.joining)}`, 10000);
        assert.deepEqual(await axe(), NO_FINDINGS, 'axe, joining again');
        pty(0).emit('line two\r\n');
        service = await serve();
        await until(`${screen}.includes('line two')`, 30000);
        await until(`!document.querySelector('[data-testid="tm-state"]') && ${text('tm-note')} === ''`, 10000);
        assert.equal(await evaluate(`window.sameLoad`), true);
        const times = (/** @type {string} */ line) => evaluate(`${screen}.split(${JSON.stringify(line)}).length - 1`);
        assert.deepEqual([await times('line one'), await times('line two')], [1, 1]);
        await evaluate(`document.querySelector('[data-testid="tm-screen"] textarea').focus()`);
        await page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', text: 'k' });
        for (let i = 0; i < 100 && !pty(0).written.length; i++) await new Promise((done) => setTimeout(done, 50));
        assert.equal(pty(0).written.map(String).join(''), 'k', 'typing reaches the same shell, and nothing else did');

        // Only the connection to the host breaks: the same words, no Connect again, and nothing opens meanwhile.
        let go = () => {};
        answer = new Promise((done) => (go = () => done(undefined)));
        host.dropClient();
        await until(`${bar} === ${JSON.stringify(words.joining)}`, 10000);
        await until(`${text('tm-waits')} === ${JSON.stringify(words.rejoining)} && ${openOff}`, 10000);
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="tm-again"]')`), false);
        assert.deepEqual(await axe(), NO_FINDINGS, 'axe, the host is joined again');
        // B-618-T01: more is pasted meanwhile than NERV keeps: the window says that none of it was sent, until the owner
        // types again.
        assert.equal(await evaluate(text('tm-input-lost')), '');
        await evaluate(`(() => { const data = new DataTransfer(); data.setData('text/plain', 'x'.repeat(300 * 1024));
          document.querySelector('[data-testid="tm-screen"] textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); })()`);
        await until(`${text('tm-input-lost')} === ${JSON.stringify(words.inputLost)}`, 10000);
        go();
        await until(`!document.querySelector('[data-testid="tm-state"]') && !${openOff}`, 10000);
        assert.equal(await evaluate(text('tm-input-lost')), words.inputLost, 'still there once it is joined');
        await evaluate(`document.querySelector('[data-testid="tm-screen"] textarea').focus()`);
        await page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'l', text: 'l' });
        await until(`${text('tm-input-lost')} === ''`, 10000);
        for (let i = 0; i < 100 && pty(0).written.length < 2; i++) await new Promise((done) => setTimeout(done, 50));
        assert.equal(pty(0).written.map(String).join(''), 'kl', 'nothing of the paste reached the shell');
        pty(0).emit('line three\r\n');
        await until(`${screen}.includes('line three')`, 10000);
        assert.deepEqual([await times('line one'), await times('line three')], [1, 1]);

        // B-607-T03: a ticket request that gets no answer is given up after its time limit and offers Connect again.
        holdTickets = 1;
        const beforeTickets = ticketRequests;
        await signIn();
        await until(`${bar} === ${JSON.stringify(words.lost)}`, 25000);
        assert.equal(ticketRequests, beforeTickets + 1, 'one ticket was asked for');
        for (let i = 0; i < 40 && ticketAborted < 1; i++) await new Promise((done) => setTimeout(done, 50));
        assert.equal(ticketAborted, 1, 'the held ticket request was aborted');
        assert.equal(await evaluate(text('tm-again')), words.again);
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="tm-screen"]').length`), 0, 'no socket');
        assert.deepEqual(await axe(), NO_FINDINGS, 'axe, ticket timed out');
        await evaluate(`document.querySelector('[data-testid="tm-again"] button').click()`);
        await until(`${screen}.includes('line one')`, 30000);
        await until(`!document.querySelector('[data-testid="tm-state"]')`, 10000);
        assert.equal(ticketRequests, beforeTickets + 2, 'Connect again asked for a new ticket');
        pty(0).emit('line four\r\n');
        await until(`${screen}.includes('line four')`, 10000);
        assert.deepEqual([await times('line one'), await times('line four')], [1, 1]);

        // B-647: a program draws its last line anew, in a wide window. A narrower page that joins shows it once, and
        // tells the base only its own size.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 2600,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await new Promise((done) => setTimeout(done, 500));
        const line = `redrawn ${'x'.repeat(82)}`;
        pty(0).emit(line);
        for (let i = 0; i < 3; i++) pty(0).emit(`\r\x1b[2K${line}`);
        await until(`${screen}.includes('redrawn')`, 10000);
        assert.equal(await times('redrawn'), 1);
        const { identifier } = await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `window.sizes = []; const send = WebSocket.prototype.send;
            WebSocket.prototype.send = function (x) { if (typeof x === 'string' && x.includes('cols')) sizes.push(JSON.parse(x).cols); return send.call(this, x); };`,
        });
        await phone(true);
        await signIn();
        await until(`${screen}.includes('redrawn')`, 30000);
        await new Promise((done) => setTimeout(done, 500));
        assert.equal(await times('redrawn'), 1, 'one copy, as in the window it was drawn for');
        const sizes = /** @type {number[]} */ (await evaluate(`sizes`));
        assert.ok(sizes.length > 0 && sizes.every((cols) => cols < 80), `only the size of this page: ${sizes}`);
        await page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
        await phone(false);
        pty(0).emit('\r\n');

        // An update brought another protocol number; and one terminal is not in the database.
        await service.stop();
        await host.close();
        host = await startHostServer({ ...place, loadPty, hangUpMs: 30, protocol: TERMINAL_PROTOCOL + 1 });
        const started = '2026-12-25T10:00:00.000Z';
        const older = '00000000-0000-4000-8000-0000000000a1';
        const stranger = '00000000-0000-4000-8000-0000000000a2';
        await openStore(store.db).save({
          id: older,
          sortieId: recordTerminalOpen(store.ledger, { folder: home, label: '~', device: 'dashboard' }),
          folder: home,
          device: 'dashboard',
          started,
          mains: {},
          label: 'Claude Code · ~',
        });
        const note = JSON.stringify({ folder: 'home', label: '~' });
        for (const id of [older, stranger])
          await openAtHost(place, { id, cwd: home, note: id === older ? note : '', protocol: TERMINAL_PROTOCOL + 1 });
        saveTerminalLayout(store.db, 'dashboard', [{ id: older, folder: 'home', x: 0, y: 0, width: 1, height: 1 }]);
        service = await serve();
        await signIn();
        await until(`${text('tm-older')} !== '' && ${text('tm-unknown')} !== ''`, 30000);
        const heldText = (/** @type {string} */ what) =>
          evaluate(`[...document.querySelectorAll('nerv-held-terminals ${what}')].map((x) => x.textContent.trim())`);
        assert.deepEqual(await heldText('.why'), [words.older, words.unknown]);
        assert.deepEqual(await heldText('li > span'), words.names);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('nerv-held-terminals button')].map((x) => x.getAttribute('aria-label'))`,
          ),
          words.close,
        );
        assert.equal(await evaluate(`document.querySelectorAll('nerv-terminal-window').length`), 0, 'no window');
        assert.equal(await evaluate(text('tm-none')), '', 'and none is said to be missing');
        assert.equal(await evaluate(openOff), true);
        assert.deepEqual(await axe(), NO_FINDINGS, 'axe, held terminals');
        await phone(true);
        await until(fits, 5000);
        assert.deepEqual(await axe(), NO_FINDINGS, 'axe at 390 px');
        await phone(false);
        for (const [n, left] of [1, 0].entries()) {
          await evaluate(`document.querySelector('nerv-held-terminals button').click()`);
          await until(`document.querySelectorAll('nerv-held-terminals li').length === ${left}`, 10000);
          pty(n + 1).exit(129);
        }
        for (let i = 0; i < 100 && (await service.terminals.list()).terminals.length; i++)
          await new Promise((done) => setTimeout(done, 50));
        assert.deepEqual((await service.terminals.list()).terminals, []);
        await until(`${text('tm-waits')} === ${JSON.stringify(words.oldHost)}`, 10000);
        assert.deepEqual(
          errors.filter((e) => !/ERR_CONNECTION_REFUSED|WebSocket/.test(String(e))),
          [],
          'no page errors',
        );
      });
    } finally {
      await service.stop();
      await host.close();
      store.close();
      for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
    }
  });
}
