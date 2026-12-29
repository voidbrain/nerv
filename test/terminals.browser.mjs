// @ts-check
// F-174-T02, F-174-T03: the terminals on the Coding page, in Chrome (run `npm run build` first) with a stand-in terminal
// host, so it runs without node-pty: open two, type, arrange their windows, reload and see both again in their places;
// one whose shell ended stays, closed, and opens again; tabs on a phone; the reasons shown while terminals are off;
// English and Italian, axe clean, no sideways scroll at 390 px. Invented text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WebSocket } from 'ws';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readTerminalLayout, saveTerminalLayout, usedCommands, useCommand } from '../src/terminal-layout.ts';
import { Terminals } from '../src/terminals.ts';
import { browser, pickByTyping } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    noGuard: "Terminals are off on this base: the protection of NERV's own folders works only on macOS.",
    home: 'Home folder',
    readOnly: 'relay · main checkout · read-only',
    missing: 'not installed: brew install opencode',
    worktree: 'only in a worktree',
    pressEnter: 'The command is typed in: press Enter to start it. From the next time it starts by itself.',
    noPrompt:
      'The shell did not say that it was ready, so the command was not typed in. You can type it yourself: codex --no-daemon --sandbox danger-full-access',
    notTyped: 'You typed before the command, so it was not typed in. To get it, open another window.',
    noPackage: 'Terminals are off on this base: the node-pty package is not installed.',
    ended: 'The terminal ended. Exit code: 0',
    titles: ['Terminal · Home folder', 'Terminal · relay · fix-1'],
    second: 'Terminal 2 · Home folder',
    inJob: 'Open in a terminal · Relay F-900-T02',
    jobTitle: 'Terminal · relay · job-t02',
    count: '2 of 24 terminals',
    open: 'open',
    watch: 'Another view types here and sets the size.',
    closed: 'closed',
  },
  it: {
    noGuard: 'I terminali non sono attivi su questa base: la protezione delle cartelle di NERV funziona solo su macOS.',
    home: 'Cartella personale',
    readOnly: 'relay · checkout principale · sola lettura',
    missing: 'non installato: brew install opencode',
    worktree: 'solo in un worktree',
    pressEnter: 'Il comando è scritto: premi Invio per avviarlo. Dalla prossima volta parte da solo.',
    noPrompt:
      'La shell non ha segnalato di essere pronta, quindi il comando non è stato scritto. Puoi scriverlo tu: codex --no-daemon --sandbox danger-full-access',
    notTyped:
      'Hai scritto prima del comando, quindi il comando non è stato scritto. Per averlo, apri un’altra finestra.',
    noPackage: 'I terminali non sono attivi su questa base: il pacchetto node-pty non è installato.',
    ended: 'Il terminale è finito. Codice di uscita: 0',
    titles: ['Terminale · Cartella personale', 'Terminale · relay · fix-1'],
    second: 'Terminale 2 · Cartella personale',
    inJob: 'Apri in un terminale · Relay F-900-T02',
    jobTitle: 'Terminale · relay · job-t02',
    count: '2 di 24 terminali',
    open: 'aperto',
    watch: 'Un’altra vista scrive qui e decide la dimensione.',
    closed: 'chiuso',
  },
};
const NO_FINDINGS = { violations: [], undecided: [] };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`terminals on the Coding page (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-terminals-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-terminals-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const job = (id, over = {}) => ({
      jobId: id,
      worktreeJob: id,
      repoId: 'relay',
      agent: 'claude',
      model: null,
      stepId: `F-900-${id.toUpperCase()}`,
      started: '2026-12-23T08:00:00.000Z',
      state: 'completed',
      ...over,
    });
    /** @type {ReturnType<typeof job>[]} */
    const jobs = [];
    Object.assign(store, { codingJobList: async () => jobs });
    /** @type {import('../src/terminals.ts').HostRequest[]} */
    const asked = [];
    /** @type {(e: import('../src/terminals.ts').HostEvent) => void} */
    let say = () => {};
    let guarded = false;
    let installed = false;
    /** A shell that says nothing yet, so no command is typed. */
    let silent = false;
    let typeByMs = 10_000;
    const terminals = new Terminals({
      folders: () => [
        { id: 'relay', label: 'relay', path: home, readOnly: true },
        { id: 'home', label: '~', path: home },
        { id: 'relay/fix-1', label: 'relay · fix-1', path: home, repo: '/invented/relay' },
        // The worktree of the job "t02", there while the job is listed; the job "t01" has none any more.
        ...(jobs.length
          ? [{ id: 'relay/job-t02', label: 'relay · job-t02', path: home, repo: '/invented/relay' }]
          : []),
      ],
      codex: (_tree, _repo, command = []) => command,
      commands: { used: async () => usedCommands(store.db), use: async (line) => useCommand(store.db, line) },
      hasProgram: (name) => name !== 'opencode',
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: {
        read: async (device) => readTerminalLayout(store.db, device),
        save: async (device, windows) => saveTerminalLayout(store.db, device, windows),
      },
      mains: { mains: async () => new Map(), moved: async () => ['relay'] },
      get guard() {
        return guarded ? (/** @type {string[]} */ command) => command : undefined;
      },
      installed: () => installed,
      get typeByMs() {
        return typeByMs;
      },
      startHost: (hear) => {
        say = hear;
        return {
          send: (m) => {
            asked.push(m);
            if (m.type === 'endAll') return;
            const { id } = m;
            queueMicrotask(() => {
              if (m.type === 'open') {
                hear({ type: 'opened', id });
                if (!silent) hear({ type: 'data', id, data: Buffer.from('\x1b[?2004h\x1b[cready> ') });
              } else if (m.type === 'input') hear({ type: 'data', id, data: Buffer.from(m.data) });
              else if (m.type === 'close') hear({ type: 'exit', id, code: 0 });
            });
          },
          stop: async () => hear({ type: 'gone' }),
        };
      },
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', terminals });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    /** @type {import('node:stream').Duplex[]} */
    const connections = [];
    server.on('upgrade', (_req, socket) => connections.push(socket));
    const words = WORDS[language];
    try {
      await browser(async (on) => {
        const { page, evaluate, until, errors } = on;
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
        let marks = 0;
        /**
         * Until every terminal shown has drawn all of its output: a mark sent last stands on its screen. While one draws,
         * its emulator replaces its rows, and axe cannot decide the contrast of a row that is gone (it names it ":root").
         */
        const drawn = async () => {
          const mark = `[drawn ${++marks}]`;
          for (const { id } of (await terminals.list()).terminals)
            say({ type: 'data', id, data: Buffer.from(`\r\n${mark}`) });
          await until(
            `(() => {
              const shown = [...document.querySelectorAll('nerv-terminals-panel .xterm-rows')].filter((x) => x.checkVisibility());
              return shown.length > 0 && shown.every((x) => x.textContent.includes(${JSON.stringify(mark)}));
            })()`,
            30000,
          );
        };
        const axePanel = async () => {
          await drawn();
          return evaluate(axeRun('nerv-terminals-panel', measured));
        };

        await signIn();
        await until(`${text('tm-off')} === ${JSON.stringify(words.noGuard)}`, 30000);
        guarded = true;
        await signIn();
        await until(`${text('tm-off')} === ${JSON.stringify(words.noPackage)}`, 30000);
        installed = true;

        await signIn();
        await until(`!!document.querySelector('[data-testid="tm-open"]')`, 30000);
        const folder = `document.querySelector('[data-testid="tm-folder"] input')`;
        await until(`${folder}?.value === ${JSON.stringify(words.home)}`, 10000);
        await evaluate(`${folder}.focus()`);
        const options = `[...document.querySelectorAll('[data-testid="tm-folder"] [role="option"]')]`;
        await until(`${options}.some((o) => o.textContent.trim() === ${JSON.stringify(words.readOnly)})`, 10000);
        assert.equal(await evaluate(`${folder}.value`), words.home, 'a protected folder is never the default');
        await evaluate(`${folder}.blur()`);
        await press('tm-open');
        await until(`${screen}.includes('ready>')`, 30000);
        await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 10000);
        for (const key of 'caffè 42') await page('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
        await until(`${screen}.includes('caffè')`, 10000);
        assert.ok(
          asked.some((m) => m.type === 'resize' && m.cols > 20),
          'the shell learns the size of the page',
        );

        // B-607-T02: the connection drops; two clicks on Connect again in one instant connect once, and output shows once.
        connections.splice(0).forEach((c) => c.destroy());
        await until(`!!document.querySelector('[data-testid="tm-again"]')`, 10000);
        await evaluate(
          `{ const b = document.querySelector('[data-testid="tm-again"] button'); b.click(); b.click(); }`,
        );
        await until(`${screen}.includes('ready>')`, 30000);
        await new Promise((done) => setTimeout(done, 500));
        for (const { id } of (await terminals.list()).terminals)
          say({ type: 'data', id, data: Buffer.from('\r\nback once\r\n') });
        await until(`${screen}.includes('back once')`, 10000);
        assert.deepEqual(
          await evaluate(
            `[${screen}.split('back once').length - 1, !!document.querySelector('[data-testid="tm-again"]')]`,
          ),
          [1, false],
        );
        await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 10000);

        // A paste longer than one frame of the socket arrives whole.
        const typed = () => asked.reduce((n, m) => n + (m.type === 'input' ? m.data.length : 0), 0);
        const before = typed();
        await evaluate(`(() => {
          const data = new DataTransfer();
          data.setData('text/plain', 'x'.repeat(100000));
          document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        })()`);
        for (let i = 0; i < 100 && typed() < before + 100000; i++) await new Promise((done) => setTimeout(done, 50));
        const pasteMarks = '\x1b[200~\x1b[201~'.length;
        for (let i = 0; i < 20 && typed() < before + 100000 + pasteMarks; i++)
          await new Promise((done) => setTimeout(done, 50));
        assert.equal(typed() - before, 100000 + pasteMarks, 'the whole paste, between the marks the shell asked for');
        const answers = () => asked.filter((m) => m.type === 'input' && String(m.data).startsWith('\x1b[?')).length;
        assert.equal(answers(), 1, 'the emulator answers what the program asked at its start');

        await evaluate(AXE_SOURCE);
        // xterm lays its cursor layer over the rows, and the active window's frame lies over its title bar, so axe cannot
        // decide their contrast: it is measured below.
        const measured = {
          '.xterm-rows': 'measured with textContrast below',
          '.xterm-accessibility': 'the transparent copy of the rows for screen readers',
          '.bx-wl-title': 'measured with textContrast below',
          // Under the window's transparent frame (bx-wl-frame), as the title is.
          '[data-testid="tm-watch"], [data-testid="tm-take"]': 'measured with textContrast below',
        };
        assert.deepEqual(await axePanel(), NO_FINDINGS, 'axe');
        assert.deepEqual(
          await evaluate(textContrast('nerv-terminals-panel :is(.xterm-rows, .bx-wl-title)')),
          [],
          'terminal text contrast',
        );

        // F-174-T44: another view of it takes the typing and its size: this one shows that size and watches, until
        // "Type here" gives it the typing and its own size again.
        {
          const post = async (path, bearer, body) =>
            (
              await fetch(origin + path, {
                method: 'POST',
                headers: { 'authorization': 'Bearer ' + bearer, 'content-type': 'application/json' },
                body: body && JSON.stringify(body),
              })
            ).json();
          const { code } = await post('/api/session/codes', token);
          const { token: session } = await post('/api/session/exchange', '', { code });
          const [{ id }] = (await terminals.list()).terminals;
          const { ticket } = await post(`/api/terminals/${id}/ticket`, session);
          const other = new WebSocket(`${origin.replace('http', 'ws')}/terminal?ticket=${ticket}`, {
            headers: { origin },
          });
          await new Promise((done) => other.once('open', done));
          other.send('{"take":true}');
          other.send('{"cols":300,"rows":10}');
          const rows = `document.querySelectorAll('[data-testid="tm-screen"] .xterm-rows > div').length`;
          await until(`!!document.querySelector('[data-testid="tm-take"]') && ${rows} === 10`, 10000);
          assert.equal(await evaluate(text('tm-watch')), words.watch);
          assert.deepEqual(await axePanel(), NO_FINDINGS, 'axe, watching');
          assert.deepEqual(
            await evaluate(textContrast('[data-testid="tm-watch"], [data-testid="tm-take"]')),
            [],
            'contrast, watching',
          );
          const at = asked.length;
          await press('tm-take');
          await until(`!document.querySelector('[data-testid="tm-watch"]') && ${rows} !== 10`, 10000);
          await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 10000);
          await page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', text: 'k' });
          for (let i = 0; i < 100 && !asked.slice(at).some((m) => m.type === 'input'); i++)
            await new Promise((done) => setTimeout(done, 50));
          assert.ok(
            asked.slice(at).some((m) => m.type === 'input' && String(m.data) === 'k'),
            'this view types again',
          );
          const last = asked.filter((m) => m.type === 'resize').at(-1);
          assert.ok(last?.type === 'resize' && last.cols !== 300 && last.rows !== 10, 'and sets its size again');
          other.close();
        }

        // A second one: both side by side, and the new window is the marked one that gets the typing.
        const windows = `[...document.querySelectorAll('.bx-wl-window')]`;
        const titles = () => evaluate(`${windows}.map((w) => w.getAttribute('aria-label'))`);
        /** Each window's place as shares of the area, rounded. */
        const places = () =>
          evaluate(
            `${windows}.map((w) => ['left', 'top', 'width', 'height'].map((k) => Math.round(parseFloat(w.style[k]))))`,
          );
        const inside = `document.activeElement?.closest('[data-testid="tm-screen"]')?.closest('.bx-wl-window')?.getAttribute('aria-label')`;
        assert.deepEqual(await titles(), [words.titles[0]]);
        const [firstPlace] = await places();
        assert.equal(firstPlace[0], 0);
        assert.equal(firstPlace[2], 100);
        assert.ok(firstPlace[1] > 0 && firstPlace[1] + firstPlace[3] === 100, 'first window opens below the controls');
        await pickByTyping(on, 'tm-folder', 'fix-1', 'relay · fix-1');
        await press('tm-open');
        await until(`${inside} === ${JSON.stringify(words.titles[1])}`, 30000);
        assert.deepEqual(await titles(), words.titles);
        // F-174-T100: a new window opens on top of the others; the owner puts them side by side.
        await evaluate(`document.querySelector('[data-preset="side"] button').click()`);
        await new Promise((done) => setTimeout(done, 300));
        // A line above them may have gone since the first one opened, so the row is where the controls end now.
        const [left, right] = await places();
        assert.deepEqual([left[0], left[2], right[0], right[2]], [0, 50, 50, 50]);
        assert.deepEqual(
          left.slice(1).filter((_, i) => i !== 1),
          right.slice(1).filter((_, i) => i !== 1),
          'side by side',
        );
        assert.ok(left[1] > 0 && left[1] + left[3] === 100, 'below the controls, down to the end of the page');
        assert.ok(
          await evaluate(
            `document.querySelector('.bx-wl-window').getBoundingClientRect().top >= document.querySelector('[data-testid="tm-hide"]').getBoundingClientRect().bottom`,
          ),
          'the hide button stays free',
        );
        assert.equal(await evaluate(text('tm-count')), words.count);
        assert.equal(
          await evaluate(`document.querySelector('.bx-wl-window[aria-current="true"]').getAttribute('aria-label')`),
          words.titles[1],
          'the active window is marked',
        );
        assert.ok(
          await evaluate(`(() => {
            const at = (s) => document.querySelector(s).getBoundingClientRect();
            return innerWidth < 1100 || at('nerv-coding-jobs-card').right <= at('nerv-terminals-panel').left;
          })()`),
          'the jobs stand left of the windows where there is room',
        );

        // Shift+Escape leaves the terminal for its window's frame, and the program does not get it.
        const inputs = () => asked.filter((m) => m.type === 'input').length;
        const sent = inputs();
        for (const type of ['rawKeyDown', 'keyUp'])
          await page('Input.dispatchKeyEvent', {
            type,
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
            modifiers: 8,
          });
        await until(`document.activeElement?.matches('.bx-wl-window')`, 5000);
        assert.equal(inputs(), sent, 'the program saw no Escape');

        // One above the other; the base keeps it, and a reload brings both back there.
        await evaluate(`document.querySelector('[data-preset="one"] button').click()`);
        await until(`${windows}[0].style.width === '100%'`, 5000);
        const stacked = await places();
        assert.equal(stacked[0][0], 0);
        assert.equal(stacked[0][2], 100);
        assert.equal(stacked[1][0], 0);
        assert.equal(stacked[1][2], 100);
        assert.ok(stacked[0][1] > 0 && stacked[1][1] > stacked[0][1], 'stacked preset stays below the controls');
        assert.equal(stacked[1][1] + stacked[1][3], 100);
        const kept = () => readTerminalLayout(store.db, 'dashboard');
        for (let i = 0; i < 60 && !(kept().length === 2 && kept()[0]?.width === 1); i++)
          await new Promise((done) => setTimeout(done, 50));
        const stackedSaved = kept();
        /** In those places again: the hair added below may round a share up. */
        const again = async () => {
          const now = await places();
          assert.equal(now.length, stacked.length);
          const off = now.flatMap((w, i) => w.map((n, k) => Math.abs(n - stacked[i][k])));
          assert.ok(Math.max(...off) <= 1, `${JSON.stringify(now)} for ${JSON.stringify(stacked)}`);
        };
        assert.deepEqual(
          stackedSaved.map((w) => w.folder),
          ['home', 'relay/fix-1'],
        );
        assert.ok(stackedSaved[0].y > 0 && stackedSaved[1].y > stackedSaved[0].y);
        // A layout from before F-174-T65 may end a hair outside the area: the next save trims it instead of being refused.
        saveTerminalLayout(
          store.db,
          'dashboard',
          stackedSaved.map((w) => ({ ...w, height: w.height + 0.002 })),
        );
        const answered = answers();
        await signIn();
        await until(`${windows}.length === 2`, 30000);
        await until(
          `[...document.querySelectorAll('.xterm-rows')].filter((x) => /ready>|xxx/.test(x.textContent)).length === 2`,
          30000,
        );
        await evaluate(AXE_SOURCE);
        await again();
        assert.equal(await evaluate(`!!document.activeElement?.closest('.xterm')`), false, 'a reload takes no focus');
        assert.equal(answers(), answered, 'the questions in the replay are not answered again');

        // A job's page has no terminals; back on the list both windows are there again, with their last output.
        const goTo = (address) =>
          evaluate(`history.pushState(null, '', '${address}'); dispatchEvent(new PopStateEvent('popstate'))`);
        await goTo('/coding/jobs/job-1');
        await until(`!!document.querySelector('nerv-job-page')`, 10000);
        assert.equal(await evaluate(`!!document.querySelector('nerv-terminals-panel')`), false);
        await goTo('/coding');
        await until(
          `[...document.querySelectorAll('.xterm-rows')].filter((x) => /ready>|xxx/.test(x.textContent)).length === 2`,
          30000,
        );
        await again();
        assert.equal(answers(), answered, 'the questions in the replay are not answered again');

        // Two windows that overlap: the one the owner picks lies above, and a new size stays (🧱 bricks:B-134).
        const apart = kept();
        saveTerminalLayout(
          store.db,
          'dashboard',
          apart.map((w, n) => ({ ...w, y: n ? 0.4 : 0, height: 0.6 })),
        );
        await signIn();
        await until(`${windows}.length === 2 && ${windows}[0].style.height === '60%'`, 30000);
        const overlap = `(() => {
          const a = ${windows}[0].getBoundingClientRect();
          const b = ${windows}[1].getBoundingClientRect();
          return { x: a.left + 100, y: (b.top + a.bottom) / 2, bottom: a.bottom, top: a.top };
        })()`;
        await evaluate(`${windows}[0].scrollIntoView({ block: 'center' })`);
        const mouse = async (type, x, y) =>
          page('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
        const at = await evaluate(overlap);
        await mouse('mousePressed', at.x, at.top + 14);
        await mouse('mouseReleased', at.x, at.top + 14);
        await until(
          `${windows}[0].contains(document.elementFromPoint(${at.x}, ${at.y})) || document.elementFromPoint(${at.x}, ${at.y})?.closest('.bx-wl-window') === ${windows}[0]`,
          5000,
        );
        const edge = await evaluate(`(() => {
          const r = ${windows}[0].querySelector('.bx-wl-handle[data-edge="bottom"]').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await mouse('mousePressed', edge.x, edge.y);
        for (const by of [15, 30, 40]) await mouse('mouseMoved', edge.x, edge.y - by);
        await mouse('mouseReleased', edge.x, edge.y - 40);
        await new Promise((done) => setTimeout(done, 300));
        const now = await evaluate(overlap);
        assert.ok(Math.abs(at.bottom - now.bottom - 40) <= 13, `the new size stays: ${at.bottom} to ${now.bottom}`);
        for (let i = 0; i < 60 && kept()[0]?.height === 0.6; i++) await new Promise((done) => setTimeout(done, 50));
        assert.notEqual(kept()[0].height, 0.6, 'the base keeps the new size');
        // A page that is left saves once more: only then is the old layout put back.
        await page('Page.navigate', { url: 'about:blank' });
        await new Promise((done) => setTimeout(done, 300));
        saveTerminalLayout(store.db, 'dashboard', apart);
        await signIn();
        await until(
          `${windows}.length === 2 && Math.abs(Math.round(parseFloat(${windows}[0].style.height)) - ${stacked[0][3]}) <= 1`,
          30000,
        );
        await evaluate(AXE_SOURCE);
        assert.equal(asked.filter((m) => m.type === 'close').length, 0, 'leaving the list closes no terminal');

        // A shell that ends keeps its window, closed; it opens again in the same place and folder.
        const badges = `[...document.querySelectorAll('[data-testid="tm-badge"]')].map((b) => b.textContent.trim()).join()`;
        say({ type: 'exit', id: kept()[1].id, code: 0 });
        await until(`${badges} === ${JSON.stringify([words.open, words.closed].join())}`, 10000);
        assert.ok((await evaluate(text('tm-state'))).startsWith(words.ended));
        await until(`(${text('tm-moved')} ?? '').includes('relay')`, 10000);
        await press('tm-reopen');
        await until(`${inside} === ${JSON.stringify(words.titles[1])}`, 30000);
        await until(`${badges} === ${JSON.stringify([words.open, words.open].join())}`, 10000);
        for (let i = 0; i < 60 && Math.abs((kept()[1]?.height ?? 0) - (1 - stackedSaved[1].y)) > 0.0001; i++)
          await new Promise((done) => setTimeout(done, 50));
        assert.deepEqual(
          kept().map((w) => [w.y, w.height]),
          [
            [stackedSaved[0].y, stackedSaved[0].height + 0.002],
            [stackedSaved[1].y, 1 - stackedSaved[1].y],
          ],
          'the old layout is saved again, inside the area',
        );
        await again();
        assert.deepEqual(await axePanel(), NO_FINDINGS, 'axe, two windows');

        // What the guard stops: one short line, the rest behind More.
        const rest = `document.getElementById('tm-guard-more')`;
        assert.equal(await evaluate(`${rest}.checkVisibility()`), false);
        await press('tm-more');
        await until(`${rest}.checkVisibility() && ${rest}.textContent.includes('sudo')`, 5000);
        await press('tm-more');
        await until(`!${rest}.checkVisibility()`, 5000);

        // The chat button in the corner stays above the windows and pressable at any height.
        for (const height of [900, 600]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))`);
          await until(
            `(() => {
              const fab = document.querySelector('.bx-chat-fab');
              const r = fab.getBoundingClientRect();
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              return hit === fab || fab.contains(hit);
            })()`,
            5000,
          );
        }
        assert.deepEqual(await evaluate(textContrast('nerv-terminals-panel .bx-wl-title')), [], 'title bar contrast');

        // A phone: one window at a time under tabs, and a new one comes to the front.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await until(`document.querySelectorAll('nerv-terminals-panel [role="tab"]').length === 2`, 10000);
        await pickByTyping(on, 'tm-folder', words.home, words.home);
        const shown = `document.querySelector('[data-testid="tm-open"]').checkVisibility()`;
        assert.equal(await evaluate(shown), false, 'the launch buttons stand behind the plus');
        await press('tm-plus');
        await until(shown, 5000);
        assert.deepEqual(await axePanel(), NO_FINDINGS, 'axe, plus open');
        await press('tm-open');
        await until(`!${shown}`, 5000);
        await until(`document.querySelectorAll('nerv-terminals-panel [role="tab"]').length === 3`, 10000);
        assert.equal(
          await evaluate(`document.querySelectorAll('nerv-terminals-panel [role="tab"]')[2].textContent.trim()`),
          words.second,
          'two terminals in one folder have two names',
        );
        await until(
          `document.querySelectorAll('nerv-terminals-panel [role="tab"]')[2].getAttribute('aria-selected') === 'true'`,
          10000,
        );
        await until(
          `[...document.querySelectorAll('[data-testid="tm-screen"]')].some((x) => x.checkVisibility() && x.textContent.includes('ready>'))`,
          30000,
        );
        assert.ok(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          'no sideways scroll at 390 px',
        );
        assert.deepEqual(await axePanel(), NO_FINDINGS, 'axe at 390 px');

        // An agent's button: its command is typed in and waits for Enter, once; Codex only in a worktree; a missing one says how.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const agent = (id) => `document.querySelector('nerv-terminals-panel [data-agent="${id}"] button')`;
        const why = (id) =>
          `(document.querySelector('nerv-terminals-panel [data-why="${id}"]')?.textContent ?? '').trim()`;
        // The windows are drawn anew for the wide page: none takes the focus from a field above that is in use.
        await until(`!!document.querySelector('[data-testid="tm-folder"] input:not(:disabled)')`, 5000);
        await evaluate(`(() => {
          window.__took = [];
          document.addEventListener('focusin', (e) => e.target.closest('[data-testid="tm-screen"]') && window.__took.push(e.target.tagName));
          document.querySelector('[data-testid="tm-folder"] input').focus();
        })()`);
        await until(`${agent('opencode')}.checkVisibility()`, 5000);
        assert.equal(await evaluate(`${agent('opencode')}.disabled`), true);
        assert.equal(await evaluate(why('opencode')), words.missing);
        assert.equal(await evaluate(`${agent('codex')}.disabled`), true);
        assert.equal(await evaluate(why('codex')), words.worktree);
        await until(
          `[...document.querySelectorAll('[data-testid="tm-screen"]')].filter((x) => x.checkVisibility() && x.textContent.includes('ready>')).length === ${windows}.length`,
          30000,
        );
        await new Promise((done) => setTimeout(done, 500));
        assert.deepEqual(await evaluate('window.__took'), [], 'no terminal takes the focus from the folder picker');
        await pickByTyping(on, 'tm-folder', 'fix-1', 'relay · fix-1');
        await until(`!${agent('codex')}.disabled && ${why('codex')} === ''`, 5000);
        const line = 'codex --no-daemon --sandbox danger-full-access';
        const commands = () => asked.flatMap((m) => (m.type === 'input' ? [Buffer.from(m.data).toString()] : []));
        /** The command typed since the click; the emulator's answers to what a program asks come before or after it. */
        const start = async (n) => {
          const before = commands().length;
          const command = () =>
            commands()
              .slice(before)
              .find((c) => c.startsWith('codex'));
          await evaluate(`${agent('codex')}.click()`);
          await until(`${windows}.length === ${n}`, 10000);
          for (let i = 0; i < 100 && !command(); i++) await new Promise((done) => setTimeout(done, 50));
          return command();
        };
        assert.equal(await start(4), line);
        await until(`${text('tm-note')} === ${JSON.stringify(words.pressEnter)}`, 5000);
        assert.ok((await titles()).includes('Codex · relay · fix-1'));
        await until(
          `[...document.querySelectorAll('.xterm-rows')].some((x) => x.textContent.includes('ready> codex'))`,
          5000,
        );
        assert.deepEqual(await axePanel(), NO_FINDINGS, 'axe, launch buttons');
        await page('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          text: '\r',
        });
        for (let i = 0; i < 100 && !usedCommands(store.db).length; i++)
          await new Promise((done) => setTimeout(done, 50));
        assert.deepEqual(usedCommands(store.db), [line]);
        assert.equal(await start(5), line + '\r', 'from the second time it starts by itself');
        assert.ok((await titles()).includes('Codex 2 · relay · fix-1'));

        // Typing before the command: it is not typed in, and the note says so instead of "press Enter".
        const early = commands().length;
        silent = true;
        await evaluate(`${agent('codex')}.click()`);
        await until(`${windows}.length === 6`, 10000);
        const noted = `${text('tm-note')} === ${JSON.stringify(words.notTyped)}`;
        for (let i = 0; i < 50 && !(await evaluate(noted)); i++) {
          await page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'x', code: 'KeyX', text: 'x' });
          await new Promise((done) => setTimeout(done, 100));
        }
        assert.equal(await evaluate(text('tm-note')), words.notTyped);
        await new Promise((done) => setTimeout(done, 400));
        assert.ok(!commands().slice(early).join('').includes('codex'), 'no command joins it');
        const closeLast = async () => {
          await evaluate(`${windows}.at(-1).querySelector('[data-testid="tm-close"] button').click()`);
          await until(`${windows}.length === 5`, 10000);
        };
        await closeLast();
        // A shell that never shows a prompt: no command either, and the note has it for the owner to type.
        typeByMs = 3000;
        await evaluate(`${agent('codex')}.click()`);
        await until(`${text('tm-note')} === ${JSON.stringify(words.noPrompt)}`, 10000);
        assert.deepEqual(await axePanel(), NO_FINDINGS, 'axe, no prompt');
        silent = false;
        typeByMs = 10_000;
        await closeLast();

        // A job whose worktree is there opens in a terminal, also one that began after the page was loaded.
        const inJob = `[...document.querySelectorAll('[data-testid="cj-terminal"]')]`;
        assert.equal(await evaluate(`${inJob}.length`), 0);
        jobs.push(job('t01'), job('t02', { state: 'running' }));
        await until(`${inJob}.length === 1`, 20000);
        assert.equal(await evaluate(`${inJob}[0].closest('[data-job]').dataset.job`), 't02');
        assert.equal(await evaluate(`${inJob}[0].querySelector('button').getAttribute('aria-label')`), words.inJob);
        await press('tm-hide');
        await until(`document.getElementById('tm-windows')?.inert === true`, 5000);
        assert.deepEqual(await evaluate(axeRun('nerv-coding-jobs-card')), NO_FINDINGS, 'axe, a job');
        const opened = asked.filter((m) => m.type === 'open').length;
        await evaluate(`${inJob}[0].querySelector('button').click()`);
        await until(`${inside} === ${JSON.stringify(words.jobTitle)}`, 10000);
        assert.equal(asked.filter((m) => m.type === 'open').length, opened + 1, 'one terminal');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await until(`document.querySelectorAll('nerv-terminals-panel [role="tab"]').length === 6`, 10000);

        for (let n = 5; n >= 0; n--) {
          await press('tm-close');
          await until(`document.querySelectorAll('nerv-terminals-panel [role="tab"]').length === ${n}`, 10000);
        }
        await until(`!!document.querySelector('[data-testid="tm-none"]')`, 10000);
        for (let i = 0; i < 60 && kept().length; i++) await new Promise((done) => setTimeout(done, 50));
        assert.deepEqual(kept(), [], 'closed windows are forgotten');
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
