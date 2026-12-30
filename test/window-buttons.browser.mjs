// @ts-check
// F-174-T31: maximize and minimize on the Coding page's windows, and several Files windows, in Chrome (run
// `npm run build` first) with a stand-in terminal host. Invented names and text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readTerminalLayout, saveTerminalLayout } from '../src/terminal-layout.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    maximize: 'Maximize',
    minimize: 'Minimize',
    restore: 'Restore',
    bar: 'Minimized windows',
    waiting: 'waiting for you',
    files: 'Files',
    full: '8 Files windows are open: close one to open another.',
  },
  it: {
    maximize: 'Ingrandisci',
    minimize: 'Riduci',
    restore: 'Ripristina',
    bar: 'Finestre ridotte',
    waiting: 'aspetta te',
    files: 'File',
    full: 'Ci sono 8 finestre File aperte: chiudine una per aprirne un’altra.',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`maximize, minimize and several Files windows (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-buttons-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-buttons-home-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const put = (/** @type {string} */ path, /** @type {string} */ text) => {
      mkdirSync(join(home, path, '..'), { recursive: true });
      writeFileSync(join(home, path), text);
    };
    const relay = join(home, 'code/relay');
    put('code/relay/src/list.ts', 'export const list = []; // the reminders\n');
    put('code/relay/docs/plan.md', '# The plan\n');
    put('Desktop/notes/parts.txt', 'twelve screws\n');
    const store = new Store(':memory:', undefined, { home });
    /** @type {import('../src/terminals.ts').HostRequest[]} */
    const asked = [];
    /** @type {string[]} */
    const ids = [];
    /** @type {(e: import('../src/terminals.ts').HostEvent) => void} */
    let say = () => {};
    const terminals = new Terminals({
      env: { SHELL: '/bin/sh', HOME: home, PATH: '/usr/bin:/bin' },
      folders: () => [
        { id: 'home', label: '~', path: home },
        { id: 'relay', label: 'relay', path: relay },
      ],
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: {
        read: async (device) => readTerminalLayout(store.db, device),
        save: async (device, windows) => saveTerminalLayout(store.db, device, windows),
      },
      guard: (command) => command,
      hasProgram: () => true,
      commands: { used: async () => [], use: async () => {} },
      startHost: (hear) => {
        say = hear;
        return {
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
        };
      },
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      files: () => ({ home, projects: [{ id: 'relay', label: 'relay', path: relay }], denied: [join(home, '.nerv')] }),
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const J = JSON.stringify;
        const picture = async (/** @type {string} */ name) => {
          if (!PICTURES) return;
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(PICTURES, `${name}-${language}.png`), Buffer.from(data, 'base64'));
        };
        const size = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await size(1440, 1000);
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        const launch = (/** @type {string} */ s) => `document.querySelector('nerv-terminals-panel ${s} button')`;
        await until(`${launch('[data-agent="claude"]')} && !${launch('[data-agent="claude"]')}.disabled`, 30000);

        const win = (/** @type {string} */ id) => `document.querySelector('.bx-wl-window[data-window-id="${id}"]')`;
        const button = (/** @type {string} */ id, /** @type {string} */ label) =>
          `[...${win(id)}.querySelectorAll('.bx-wl-title button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${J(label)})`;
        const chip = (/** @type {string} */ id) => `document.querySelector('[data-minimized-id="${id}"]')`;
        const chips = `[...document.querySelectorAll('[data-minimized-id]')].map((c) => c.querySelector('.bx-wl-name').textContent.trim())`;
        const screen = (/** @type {string} */ id) => `(${win(id)}?.querySelector('.xterm-rows')?.textContent ?? '')`;
        const place = (/** @type {string} */ id) =>
          evaluate(`['left', 'top', 'width', 'height'].map((k) => parseFloat(${win(id)}.style[k]))`);
        const press = async (/** @type {string} */ key, code = key) => {
          const windowsVirtualKeyCode = { Enter: 13, Escape: 27 }[key];
          const text = key === 'Enter' ? '\r' : undefined;
          await page('Input.dispatchKeyEvent', {
            type: text ? 'keyDown' : 'rawKeyDown',
            key,
            code,
            windowsVirtualKeyCode,
            text,
          });
          await page('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
        };
        const type = async (/** @type {string} */ text) => {
          for (const key of text) await page('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
        };
        const saved = async (/** @type {(w: import('../src/terminal-view.ts').SavedWindow[]) => boolean} */ ok) => {
          for (let i = 0; i < 100 && !ok(readTerminalLayout(store.db, 'dashboard')); i++)
            await new Promise((done) => setTimeout(done, 50));
          const windows = readTerminalLayout(store.db, 'dashboard');
          assert.ok(ok(windows), `saved: ${J(windows)}`);
        };
        const stateOf = (
          /** @type {import('../src/terminal-view.ts').SavedWindow[]} */ all,
          /** @type {string} */ id,
        ) => all.find((w) => w.id === id)?.state;

        // A terminal and an agent. The terminal goes on while it is minimized.
        await evaluate(`${launch('[data-testid="tm-open"]')}.click()`);
        await until(`document.querySelectorAll('.bx-wl-window').length === 1`, 20000);
        await evaluate(`${launch('[data-agent="claude"]')}.click()`);
        await until(`document.querySelectorAll('.bx-wl-window').length === 2`, 20000);
        const [shell, agent] = /** @type {[string, string]} */ (ids);
        await until(`${screen(shell)}.includes('ready>') && ${screen(agent)}.includes('ready>')`, 20000);
        await evaluate(`${win(shell)}.querySelector('.xterm-helper-textarea').focus()`);
        await type('before');
        await until(`${screen(shell)}.includes('before')`, 10000);
        const sizeOf = (/** @type {string} */ id) => {
          const last = asked.filter((m) => m.type === 'resize' && m.id === id).at(-1);
          return last?.type === 'resize' ? [last.cols, last.rows] : undefined;
        };
        // B-647-T04: a new window opens on top of the others; the owner puts them side by side.
        await evaluate(`document.querySelector('[data-preset="side"] button').click()`);
        await new Promise((done) => setTimeout(done, 800));
        const [was, sizeWas] = [await place(shell), sizeOf(shell)];
        assert.ok(sizeWas);
        await evaluate(`${button(shell, words.minimize)}.click()`);
        await until(`!!${chip(shell)} && !${win(shell)}.checkVisibility({ visibilityProperty: true })`, 10000);
        assert.equal(await evaluate(`document.querySelector('.bx-wl-bar').getAttribute('aria-label')`), words.bar);
        say({ type: 'data', id: shell, data: Buffer.from('\r\nduring\r\n') });
        await saved((all) => stateOf(all, shell) === 'minimized');

        // The agent waits in the bar, and the bar says so; the keyboard brings it back.
        await evaluate(`${button(agent, words.minimize)}.click()`);
        await until(`${chips}.length === 2`, 10000);
        await new Promise((done) => setTimeout(done, 3000)); // What it wrote before counts as work for a moment.
        say({ type: 'data', id: agent, data: Buffer.from('\r\nMay I run the tests?\x07') });
        await until(`${chip(agent)}.textContent.includes(${J(words.waiting)})`, 20000);
        assert.ok(
          await evaluate(`(() => {
            const r = ${chip(agent)}.getBoundingClientRect();
            return ${chip(agent)}.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          })()`),
          'nothing lies over the bar',
        );
        await picture('bar');
        await evaluate(AXE_SOURCE);
        // axe cannot always tell what is behind the small badge of a chip: its contrast is measured right below.
        const below = { '[data-testid="tm-badge"]': 'measured by textContrast' };
        assert.deepEqual(await evaluate(axeRun('.bx-wl-bar', below)), { violations: [], undecided: [] });
        assert.deepEqual(await evaluate(textContrast('.bx-wl-bar')), []);
        await evaluate(`${chip(shell)}.focus()`);
        await press('Enter');
        await until(`!${chip(shell)} && ${win(shell)}.checkVisibility({ visibilityProperty: true })`, 10000);
        await until(`${screen(shell)}.includes('before') && ${screen(shell)}.includes('during')`, 10000);
        assert.deepEqual(await place(shell), was, 'where it was');
        await until(`${win(shell)}.contains(document.activeElement)`, 10000);
        await evaluate(`${win(shell)}.querySelector('.xterm-helper-textarea').focus()`);
        await type('after');
        await until(`${screen(shell)}.includes('after')`, 10000);
        await evaluate(`${chip(agent)}.click()`);
        await until(`!document.querySelector('.bx-wl-bar')`, 10000);
        for (let i = 0; i < 100 && String(sizeOf(shell)) !== String(sizeWas); i++)
          await new Promise((done) => setTimeout(done, 50));
        assert.deepEqual(sizeOf(shell), sizeWas, 'the shell has its size again');

        // Maximized it fills the area; the other goes on behind it; the same button puts it back.
        await evaluate(`${button(shell, words.maximize)}.click()`);
        await until(`${win(shell)}.style.width === '100%' && ${win(shell)}.style.height === '100%'`, 10000);
        assert.equal(await evaluate(`${win(agent)}.checkVisibility({ visibilityProperty: true })`), false);
        for (let i = 0; i < 100 && !(Number(sizeOf(shell)?.[0]) > Number(sizeWas[0]) * 1.5); i++)
          await new Promise((done) => setTimeout(done, 50));
        assert.ok(Number(sizeOf(shell)?.[0]) > Number(sizeWas[0]) * 1.5, 'the shell learns the larger size');
        say({ type: 'data', id: agent, data: Buffer.from('\r\nbehind\r\n') });
        await picture('maximized');
        await saved((all) => stateOf(all, shell) === 'maximized' && all.find((w) => w.id === shell)?.width === 0.5);
        await evaluate(`${button(shell, words.restore)}.click()`);
        await until(`${win(agent)}.checkVisibility({ visibilityProperty: true })`, 10000);
        assert.deepEqual(await place(shell), was);
        await until(`${screen(agent)}.includes('behind')`, 10000);
        await saved((all) => stateOf(all, shell) === undefined);
        await evaluate(`${button(shell, words.maximize)}.click()`);
        await until(`${win(shell)}.style.width === '100%'`, 10000);
        await evaluate(`${win(shell)}.focus()`);
        await press('Escape');
        await until(`${win(shell)}.style.width !== '100%'`, 10000);

        // Two Files windows, each with its own folder and its own file.
        await evaluate(`document.querySelectorAll('[data-testid="tm-close"] button')[1].click()`);
        await until(`document.querySelectorAll('.bx-wl-window').length === 1`, 10000);
        const [one, two] = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011'];
        const [fileOne, fileTwo] = ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000021'];
        const row = (/** @type {string} */ id, /** @type {string} */ name) =>
          `[...(${win(id)}?.querySelectorAll('[role="treeitem"]') ?? [])].find((r) => r.querySelector('.bx-sr-only').textContent === ${J(name)})`;
        const open = async (/** @type {string} */ id, /** @type {string[]} */ ...names) => {
          for (const name of names) {
            await until(`!!${row(id, name)}`, 10000);
            await evaluate(`${row(id, name)}.click()`);
          }
        };
        const title = (/** @type {string} */ id) => evaluate(`${win(id)}?.getAttribute('aria-label')`);
        // Code, or Markdown as a page (B-647).
        const code = (/** @type {string} */ id) =>
          `(${win(id)}?.querySelector('.view-lines, [data-testid="fp-page"]')?.textContent ?? '')`;
        await evaluate(`${launch('[data-testid="tm-files"]')}.click()`);
        await open(one, 'relay', 'src');
        await until(`!!${row(one, 'list.ts')}`, 10000);
        await evaluate(`${launch('[data-testid="tm-files"]')}.click()`);
        await open(two, 'Desktop', 'notes');
        await until(`!!${row(two, 'parts.txt')}`, 10000);
        assert.deepEqual([await title(one), await title(two)], [`${words.files} · src`, `${words.files} 2 · notes`]);
        await open(one, 'list.ts');
        await until(`${code(fileOne)}.includes('reminders')`, 20000);
        await open(two, 'parts.txt');
        await until(`${code(fileTwo)}.includes('screws')`, 20000);
        assert.ok(await evaluate(`${code(fileOne)}.includes('reminders')`), 'the first keeps its file');
        await open(one, 'docs', 'plan.md');
        await until(`${code(fileOne)}.includes('plan')`, 20000);
        assert.ok(await evaluate(`${code(fileTwo)}.includes('screws')`), 'and so does the second');
        assert.equal(await title(one), `${words.files} · docs`);
        await open(one, 'docs');
        await until(`${win(one)}.getAttribute('aria-label') === ${J(`${words.files} · relay`)}`, 10000);
        await picture('files');

        // The folders, the minimized window and the maximized one come back after a reload.
        await evaluate(`${button(two, words.minimize)}.click()`);
        await until(`!!${chip(two)}`, 10000);
        await evaluate(`${button(one, words.maximize)}.click()`);
        await saved(
          (all) =>
            stateOf(all, two) === 'minimized' &&
            stateOf(all, one) === 'maximized' &&
            all.find((w) => w.id === one)?.folder === 'project:relay' &&
            all.find((w) => w.id === two)?.path === 'notes',
        );
        await page('Page.reload');
        await until(`!!${chip(two)} && ${win(one)}?.style.width === '100%'`, 30000);
        await until(`!!${row(one, 'docs')} && !!${row(two, 'parts.txt')}`, 20000);
        assert.deepEqual(await evaluate(chips), [`${words.files} 2 · notes`]);

        // A phone shows one window at a time: no maximize, no minimize, no bar.
        await size(390, 844);
        const tabs = `document.querySelectorAll('nerv-terminals-panel [role="tab"]')`;
        await until(`${tabs}.length === 5`, 10000);
        const labels = `[...document.querySelectorAll('nerv-terminals-panel button')].map((b) => (b.getAttribute('aria-label') ?? b.textContent).trim())`;
        for (const label of [words.maximize, words.minimize, words.restore])
          assert.equal(await evaluate(`${labels}.includes(${J(label)})`), false, label);
        assert.equal(await evaluate(`!!document.querySelector('.bx-wl-bar')`), false);
        const tab = (/** @type {string} */ name) => `[...${tabs}].find((x) => x.textContent.trim() === ${J(name)})`;
        await evaluate(`${tab(`${words.files} 2 · notes`)}.click()`);
        await until(
          `[...document.querySelectorAll('[role="treeitem"]')].some((r) => r.textContent.includes('parts.txt'))`,
          10000,
        );
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
        await picture('narrow');
        await size(1440, 1000);
        await until(`!!${chip(two)}`, 10000);

        // Up to eight Files windows; then the button says why.
        const trees = `document.querySelectorAll('nerv-files-window').length`;
        for (let n = 3; n <= 8; n++) {
          await evaluate(`${launch('[data-testid="tm-files"]')}.click()`);
          await until(`${trees} === ${n}`, 10000);
        }
        const note = `document.querySelector('[data-testid="tm-note"]').textContent.trim()`;
        assert.equal(await evaluate(note), '');
        await picture('eight');
        await evaluate(`${launch('[data-testid="tm-files"]')}.click()`);
        await until(`${note} === ${J(words.full)}`, 10000);
        assert.equal(await evaluate(trees), 8);
        const measured = {
          '.bx-wl-title': 'measured below',
          'bx-file-tree': 'measured below',
          'bx-document-view, [data-testid="fv-how"]': 'measured below',
          'bx-code-view': 'its colours in test/dashboard-theme.test.ts',
          'nerv-terminal-window': 'measured in test/terminals.browser.mjs',
          '[data-testid="tm-badge"]': 'measured in test/terminal-status.browser.mjs',
        };
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), { violations: [], undecided: [] });
        assert.deepEqual(
          await evaluate(
            textContrast(
              'nerv-terminals-panel :is(.bx-wl-title, .bx-wl-bar, bx-file-tree, bx-document-view, [data-testid="fv-how"])',
            ),
          ),
          [],
        );
        await saved((all) => all.filter((w) => w.show === 'files').length === 8);

        // Every window in the bar: its end can be scrolled out from under the chat button.
        await evaluate(`(async () => {
          for (;;) {
            const b = [...document.querySelectorAll('.bx-wl-window')].filter((w) => w.checkVisibility({ visibilityProperty: true }))
              .map((w) => [...w.querySelectorAll('.bx-wl-title button')].find((x) => x.getAttribute('aria-label') === ${J(words.minimize)}))[0];
            if (!b) return;
            b.click();
            await new Promise((done) => setTimeout(done, 50));
          }
        })()`);
        await until(`${chips}.length === 11`, 10000);
        await size(1000, 800);
        await until(`document.querySelector('.bx-wl-bar').scrollWidth > innerWidth`, 10000);
        assert.ok(
          await evaluate(`(() => {
            const bar = document.querySelector('.bx-wl-bar');
            bar.scrollLeft = bar.scrollWidth;
            const last = [...bar.querySelectorAll('button')].at(-1);
            const r = last.getBoundingClientRect();
            return last.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          })()`),
          'the last one is free',
        );
        await picture('all-in-bar');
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
