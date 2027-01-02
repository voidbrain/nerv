// @ts-check
// F-174-T51: Continue the conversation on the Coding page, in Chrome (run `npm run build` first), with a stand-in host
// and stand-in agents: the terminal host ends and two windows of one folder each continue their own conversation, on the
// owner's press only; one the program no longer finds, an agent without such a command and a folder that is gone are said
// in words. English and Italian, axe clean, 390 px. Invented names only. NERV_PICTURES=<folder> keeps pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { TERMINAL_AGENTS } from '../src/terminal-agents.ts';
import { readTerminalLayout, saveTerminalLayout } from '../src/terminal-layout.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { StandInAgents } from './fixtures/stand-in-agents.ts';

const WORDS = {
  en: {
    go: 'Continue the conversation',
    anew: 'Start new',
    which: 'It continues the conversation this window began with.',
    silent: 'If OpenCode no longer has it, it opens an empty one without saying so.',
    none: 'NERV does not know which conversation agy had here, so it cannot continue it.',
    gone: 'Claude Code no longer finds this conversation. No other one was opened instead.',
    folder: 'The folder relay/fix is no longer there, so nothing was started.',
  },
  it: {
    go: 'Continua la conversazione',
    anew: 'Comincia da capo',
    which: 'Continua la conversazione con cui è cominciata questa finestra.',
    silent: 'Se OpenCode non ce l’ha più, ne apre una vuota senza dirlo.',
    none: 'NERV non sa quale conversazione aveva qui agy, quindi non può continuarla.',
    gone: 'Claude Code non trova più questa conversazione. Al suo posto non se n’è aperta un’altra.',
    folder: 'La cartella relay/fix non c’è più, quindi non è partito niente.',
  },
};
const TOKEN = 'k'.repeat(32);
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`continue the conversation (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-continue-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-continue-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const agents = new StandInAgents();
    const folders = [
      { id: 'home', label: '~', path: home },
      { id: 'relay/fix', label: 'relay · fix', path: join(home, 'fix'), repo: join(home, 'relay') },
    ];
    const terminals = new Terminals({
      folders: () => folders,
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: {
        read: async (device) => readTerminalLayout(store.db, device),
        save: async (device, windows) => saveTerminalLayout(store.db, device, windows),
      },
      commands: { used: async () => TERMINAL_AGENTS.map((a) => a.line), use: async () => {} },
      guard: (command) => command,
      hasProgram: () => true,
      startHost: agents.start,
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
        const pause = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));
        const size = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
        const ran = async (/** @type {number} */ n) => {
          for (let i = 0; agents.typed.length < n && i < 400; i++) await pause(25);
          assert.equal(agents.typed.length, n, agents.typed.join('\n'));
        };
        const saved = async () => (await pause(1300), readTerminalLayout(store.db, 'dashboard'));
        /** The button with these words in the window at place `n`, in the order of the layout. */
        const button = (/** @type {number} */ n, /** @type {string} */ words) =>
          `[...document.querySelectorAll('nerv-terminal-window')][${n}]?.querySelectorAll('bx-button') && [...[...document.querySelectorAll('nerv-terminal-window')][${n}].querySelectorAll('bx-button')].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
        const press = async (/** @type {number} */ n, /** @type {string} */ words) => {
          await until(`!!(${button(n, words)})?.querySelector('button:not([disabled])')`, 10000);
          await evaluate(`(${button(n, words)}).querySelector('button').click()`);
        };
        const start = async (/** @type {string} */ agent) => {
          const n = agents.typed.length;
          await until(`!!document.querySelector('[data-agent="${agent}"] button:not([disabled])')`, 10000);
          await evaluate(`document.querySelector('[data-agent="${agent}"] button').click()`);
          await ran(n + 1);
        };
        const says = (/** @type {string} */ words) =>
          until(
            `document.querySelector('nerv-terminals-panel').textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(words)})`,
            10000,
          );
        const ends = async (/** @type {number} */ n) => {
          agents.end();
          await until(`document.querySelectorAll('[data-testid="tm-reopen"]').length === ${n}`, 15000);
        };
        const looks = async (/** @type {string} */ what, narrow = false) => {
          await pause(700);
          assert.deepEqual(
            await evaluate(textContrast('nerv-terminals-panel :is(.bx-wl-title, .bar, .note)')),
            [],
            `${what}: contrast`,
          );
          assert.deepEqual(
            await evaluate(
              axeRun('nerv-terminals-panel', {
                '.bx-wl-title': 'measured with textContrast above',
                '.bx-wl-state': 'measured with textContrast above',
                'bx-badge': 'measured with textContrast above',
                '.bar': 'under the active window’s frame; measured with textContrast above',
                '.xterm-rows': 'measured in test/terminals.browser.mjs',
                '.xterm-accessibility': 'the transparent copy of the rows for screen readers',
              }),
            ),
            { violations: [], undecided: [] },
            `${what}: axe`,
          );
          if (narrow) assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true, what);
          if (!PICTURES) return;
          mkdirSync(PICTURES, { recursive: true });
          for (const scheme of ['light', 'dark']) {
            await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
            await pause(400);
            await evaluate(`document.querySelector('nerv-terminals-panel').scrollIntoView()`);
            const { data } = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(join(PICTURES, `${what}-${language}-${scheme}.png`), Buffer.from(data, 'base64'));
          }
        };

        await size(1440, 1000);
        await until(`!!document.querySelector('[data-agent="claude"]')`, 30000);
        await evaluate(AXE_SOURCE);
        await start('claude');
        await start('claude');
        const before = await saved();
        const ids = before.map((x) => x.conversation);
        assert.equal(new Set(ids).size, 2);
        assert.ok(
          ids.every((id, i) => agents.typed[i]?.endsWith(`--session-id ${id}\r`)),
          agents.typed.join('\n'),
        );

        // The host ends, and both terminals with it. Each window offers its own conversation; nothing starts by itself.
        await ends(2);
        await says(w.which);
        await pause(1500);
        assert.equal(agents.typed.length, 2, 'nothing continues by itself');
        await looks('ended');
        await size(390, 844);
        await looks('ended-390', true);
        await size(1440, 1000);
        await until(`document.querySelectorAll('nerv-terminal-window').length === 2`, 5000);

        // The offer is still there after a reload; the second window first.
        await page('Page.reload');
        await until(`document.querySelectorAll('[data-testid="tm-continue"]').length === 2`, 30000);
        await evaluate(AXE_SOURCE);
        await press(1, w.go);
        await ran(3);
        assert.ok(agents.typed[2]?.endsWith(`--resume ${ids[1]}\r`), agents.typed[2]);
        await press(0, w.go);
        await ran(4);
        assert.ok(agents.typed[3]?.endsWith(`--resume ${ids[0]}\r`), agents.typed[3]);
        assert.deepEqual(
          (await saved()).map((x) => x.conversation),
          ids,
          'each window keeps its own',
        );

        // Its program no longer finds one: said in the window, and only Start new goes on, with a new ID.
        await ends(2);
        agents.known.clear();
        await press(0, w.go);
        await ran(5);
        await says(w.gone);
        await looks('gone');
        await press(0, w.anew);
        await ran(6);
        assert.match(agents.typed[5] ?? '', /--session-id [a-f0-9-]{36}\r$/);
        assert.ok(!ids.some((id) => agents.typed[5]?.includes(String(id))), 'a new conversation');
        await until(`!document.querySelector('[data-testid="tm-gone"]')`, 5000);
        // The same window: the new one may stand beside the old one for a moment.
        await until(`document.querySelectorAll('nerv-terminal-window').length === 2`, 5000);

        // agy takes no ID, OpenCode does not say when one is gone.
        await start('agy');
        await start('opencode');
        await ends(4);
        await says(w.none);
        await says(w.silent);
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="tm-continue"]').length`), 3);
        await looks('other-agents');

        // The folder is gone. The page saves its windows a second after the last change: that save comes first, or it
        // would replace the window written here.
        for (let i = 0; readTerminalLayout(store.db, 'dashboard').length < 4 && i < 400; i++) await pause(25);
        await page('Page.navigate', { url: 'about:blank' });
        const window = { ...before[0], id: '00000000-0000-4000-8000-000000000009', folder: 'relay/fix' };
        saveTerminalLayout(store.db, 'dashboard', [
          /** @type {import('../src/terminal-view.ts').SavedWindow} */ (window),
        ]);
        folders.pop();
        await page('Page.navigate', { url: origin + '/coding' });
        await until(`!!document.querySelector('[data-testid="tm-continue"]')`, 30000);
        await evaluate(AXE_SOURCE);
        const n = agents.opened.length;
        await press(0, w.go);
        await says(w.folder);
        await looks('folder-gone');
        assert.equal(agents.opened.length, n, 'nothing starts');
        assert.deepEqual(errors, []);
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
  });
}
