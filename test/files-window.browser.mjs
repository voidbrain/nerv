// @ts-check
// F-174-T13: the Files window on the Coding page, in Chrome (run `npm run build` first) with a stand-in terminal host: the
// tree, a file in a window of its own, what is not shown, and both windows back after a reload. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { recordFileSave } from '../src/file-ledger.ts';
import { filesApart } from '../src/files.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { dragWithMouse } from './fixtures/drag.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    files: 'Files',
    projects: 'Repositories',
    readOnly: 'read-only',
    empty: 'empty',
    noRead: 'NERV may not read this',
    home: 'Home folder',
    here: 'Open a terminal here',
    paste: 'Paste its path in the terminal',
    terminal: 'Terminal',
    binary: 'This file is no text.',
    noPicture: 'This file is not a picture that NERV can show.',
    unread:
      'NERV could not read Downloads. On a Mac you allow it in System Settings, Privacy & Security, Files and Folders.',
    gone: 'late.ts is not there any more.',
  },
  it: {
    files: 'File',
    projects: 'Repository',
    readOnly: 'sola lettura',
    empty: 'vuota',
    noRead: 'NERV non può leggerla',
    home: 'Cartella personale',
    here: 'Apri un terminale qui',
    paste: 'Incolla il suo percorso nel terminale',
    terminal: 'Terminale',
    binary: 'Questo file non è un testo.',
    noPicture: 'Questo file non è un’immagine che NERV sa mostrare.',
    unread:
      'NERV non ha potuto leggere Downloads. Su un Mac si permette in Impostazioni di Sistema, Privacy e sicurezza, File e cartelle.',
    gone: 'late.ts non c’è più.',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Files window (${language})`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-files-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-files-home-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const put = (/** @type {string} */ path, /** @type {string | Buffer} */ text = 'invented\n') => {
      mkdirSync(join(home, path, '..'), { recursive: true });
      writeFileSync(join(home, path), text);
    };
    const code = Array.from({ length: 40 }, (_, i) => `export const step${i} = ${i}; // invented`).join('\n');
    put('code/relay/src/due.ts', `import { list } from './list.ts';\n\n${code}\n`);
    put('code/relay/src/list.ts');
    put('code/relay/src/late.ts');
    put('code/relay/README.md', '# Relay\n\nReminders by due day.\n');
    put('code/relay/logo.bin', Buffer.from([0x89, 0x50, 0, 1]));
    put('code/relay/logo.png', Buffer.from([0x89, 0x50, 0, 1]));
    put('code/relay/.env', 'KEY=invented');
    put('code/relay/.github/ci.yml');
    mkdirSync(join(home, 'code/relay/empty'));
    put('code/relay.worktrees/due-days/README.md');
    put('Desktop/plan.stl');
    put('Downloads/x.txt');
    put('.ssh/key');
    const store = new Store(':memory:', undefined, { home });
    const relay = join(home, 'code/relay');
    const fix = join(home, 'code/relay.worktrees/due-days');
    const folders = [
      { id: 'home', label: '~', path: home },
      { id: 'relay/due-days', label: 'relay · due-days', path: fix, repo: relay },
      { id: 'relay', label: 'relay', path: relay, readOnly: /** @type {const} */ (true) },
    ];
    const files = () => ({ home, projects: folders.slice(1), denied: [join(home, '.nerv')] });
    /** @type {string[]} */
    const opened = [];
    /** @type {string[]} */
    const order = [];
    /** What was typed, by terminal. @type {Map<string, string>} */
    const typed = new Map();
    const terminals = new Terminals({
      folders: () => folders,
      find: (asked, what) => /** @type {Promise<string>} */ (filesApart(what, files(), asked)),
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: (() => {
        /** @type {import('../src/terminal-view.ts').SavedWindow[]} */
        let kept = [];
        return {
          read: async () => kept,
          save: async (/** @type {string} */ _device, /** @type {typeof kept} */ windows) => void (kept = windows),
        };
      })(),
      guard: (command) => command,
      env: { SHELL: '/bin/sh', PATH: '/usr/bin:/bin' },
      startHost: (hear) => ({
        send: (m) => {
          if (m.type === 'input') typed.set(m.id, (typed.get(m.id) ?? '') + String(m.data));
          if (m.type !== 'open') return;
          order.push(m.id);
          opened.push(m.cwd);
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
      files,
      fileSaves: { record: async (use) => recordFileSave(store.ledger, use) },
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    try {
      await browser(async ({ page, on, evaluate, until, errors }) => {
        const picture = async (/** @type {string} */ name) => {
          if (!PICTURES) return;
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(PICTURES, `${name}-${language}.png`), Buffer.from(data, 'base64'));
        };
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="tm-files"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="tm-files"] button').click()`);
        const rows = `[...document.querySelectorAll('[data-testid="fw-tree"] [role="treeitem"]')]`;
        const named = (/** @type {string} */ name) =>
          `${rows}.find((r) => r.querySelector('.bx-sr-only').textContent === ${JSON.stringify(name)})`;
        const press = async (/** @type {string} */ name) => {
          await until(`!!${named(name)}`, 10000);
          await evaluate(`${named(name)}.click()`);
        };
        const shown = () => evaluate(`${rows}.map((r) => r.querySelector('.bx-sr-only').textContent)`);
        const note = `document.querySelector('[data-testid="fw-note"]').textContent.trim()`;
        // The page takes NERV's language from the feed a moment after it draws.
        await until(`${rows}.length === 7 && !!${named(words.projects)}`, 10000);
        assert.deepEqual(await shown(), [
          words.projects,
          'relay · due-days',
          'relay',
          'Desktop',
          'Downloads',
          'Documents',
          words.home,
        ]);
        await press('relay');
        await until(`!!${named('README.md')}`, 10000);
        assert.deepEqual(
          (await shown()).slice(3, 9),
          ['.github', 'empty', 'src', 'logo.bin', 'logo.png', 'README.md'],
          'no .env',
        );
        await press('src');
        await until(`!!${named('due.ts')}`, 10000);
        const at = await evaluate(`(() => {
          const r = ${named('due.ts')}.getBoundingClientRect();
          return { x: r.x + 80, y: r.y + r.height / 2 };
        })()`);
        for (const type of ['mousePressed', 'mouseReleased'])
          await page('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
        const text = `(document.querySelector('[data-testid="fv-code"] .view-lines')?.textContent ?? '')`;
        // Markdown opens as a page (B-647).
        const paged = `(document.querySelector('[data-testid="fp-page"] h1')?.textContent ?? '')`;
        await until(`${text}.includes('step1')`, 20000);
        const colours = `new Set([...document.querySelectorAll('.view-line span span')].map((x) => getComputedStyle(x).color)).size`;
        await until(`${colours} >= 4`, 20000);
        const titles = `[...document.querySelectorAll('.bx-wl-title .bx-wl-name')].map((x) => x.textContent.trim())`;
        assert.deepEqual(await evaluate(titles), [`${words.files} · src`, 'due.ts · relay']);
        assert.equal(
          await evaluate(`document.querySelector('nerv-file-window bx-badge').textContent.trim()`),
          words.readOnly,
        );
        const widths = `[...document.querySelectorAll('.bx-wl-window')].map((x) => Math.round((100 * x.offsetWidth) / x.parentElement.offsetWidth))`;
        assert.deepEqual(await evaluate(widths), [33, 67], 'the tree takes a third');
        await picture('files');
        await press('logo.bin');
        await until(
          `document.querySelector('[data-testid="fv-note"]')?.textContent.trim() === ${JSON.stringify(words.binary)}`,
          10000,
        );
        // A file named as a picture that is none says so in words of its own.
        await press('logo.png');
        await until(
          `document.querySelector('nerv-file-page')?.textContent.trim() === ${JSON.stringify(words.noPicture)}`,
          10000,
        );
        assert.equal(await evaluate(`${titles}.length`), 2, 'one file window');
        rmSync(join(home, 'code/relay/src/late.ts'));
        await press('late.ts');
        await until(
          `document.querySelector('[data-testid="fv-note"]')?.textContent.trim() === ${JSON.stringify(words.gone)}`,
          10000,
        );
        await press('empty');
        const inside = (/** @type {string} */ folder) =>
          `document.querySelector('[data-testid="fw-tree"] [data-path$="/${folder}/"], [data-testid="fw-tree"] [data-path="${folder}/"]')?.querySelector('.bx-sr-only').textContent`;
        await until(`(${inside('empty')}) === ${JSON.stringify(words.empty)}`, 10000);
        if (process.getuid?.() !== 0) {
          chmodSync(join(home, 'Downloads'), 0);
          await press('Downloads');
          await until(`${note} === ${JSON.stringify(words.unread)}`, 10000);
          assert.equal(await evaluate(inside('Downloads')), words.noRead);
          chmodSync(join(home, 'Downloads'), 0o700);
          await press('Downloads');
          await press('Downloads');
          await until(`!!${named('x.txt')}`, 10000);
        }
        await press('README.md');
        await until(`${paged} === 'Relay'`, 20000);
        await evaluate(`document.querySelectorAll('[data-testid="tm-close"] button')[1].click()`);
        await until(`${titles}.length === 1`, 10000);
        await press('README.md');
        await until(`${paged} === 'Relay'`, 20000);

        // F-174-T15: the primary checkout's file has no Edit; a worktree's file is edited and saved to disk.
        assert.equal(
          await evaluate(`!!document.querySelector('[data-testid="fv-edit"]')`),
          false,
          'primary: read-only',
        );
        await press('relay · due-days');
        const readmes = `${rows}.filter((r) => r.querySelector('.bx-sr-only').textContent === 'README.md')`;
        await until(`${readmes}.length === 2`, 10000);
        await evaluate(`${readmes}[0].click()`);
        await until(`!!document.querySelector('[data-testid="fv-edit"] button')`, 20000);
        await evaluate(`document.querySelector('[data-testid="fv-edit"] button').click()`);
        // Where Chrome has EditContext, Monaco takes the typing there, and its only textarea is not the one to type in.
        const typing = `document.querySelector('[data-testid="fv-editor"] :is(.native-edit-context, textarea.inputarea)')`;
        await until(`!!${typing}`, 20000);
        await evaluate(`${typing}.focus()`);
        await page('Input.insertText', { text: 'edited ' });
        await until(`!document.querySelector('[data-testid="fv-save"] button').disabled`, 10000);
        await evaluate(`document.querySelector('[data-testid="fv-save"] button').click()`);
        await until(`!document.querySelector('[data-testid="fv-editor"]')`, 10000);
        assert.equal(readFileSync(join(fix, 'README.md'), 'utf8'), 'edited invented\n');
        await evaluate(`${readmes}[1].click()`);
        await until(`${paged} === 'Relay'`, 20000);

        await evaluate(`document.querySelector('[data-testid="tm-open"] button').click()`);
        await until(`(document.querySelector('.xterm-rows')?.textContent ?? '').includes('ready>')`, 30000);
        await picture('with-terminal');
        await evaluate(AXE_SOURCE);
        const measured = {
          '.bx-wl-title': 'measured below',
          // A row half under another window's edge, which axe cannot decide.
          'bx-file-tree': 'measured below',
          'bx-code-view': 'its colours in test/dashboard-theme.test.ts',
          'nerv-terminal-window': 'measured in test/terminals.browser.mjs',
          '[data-testid="tm-badge"]': 'measured in test/terminal-status.browser.mjs',
        };
        // B-647-T04: a new window opens on top of the others; side by side, axe reads each one whole.
        await evaluate(`document.querySelector('[data-preset="one"] button').click()`);
        await new Promise((done) => setTimeout(done, 300));
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), { violations: [], undecided: [] });
        assert.deepEqual(
          await evaluate(textContrast('nerv-terminals-panel :is(.bx-wl-title, bx-file-tree, .path, .note)')),
          [],
        );

        await new Promise((done) => setTimeout(done, 1300));
        await page('Page.reload');
        await until(`${titles}.length === 3`, 30000);
        await until(`${paged} === 'Relay'`, 20000);
        await until(`${rows}.length > 7`, 10000); // F-174-T31: the folder opened last is open again.

        await evaluate(AXE_SOURCE); // The page was loaded again.
        // F-174-T66: a terminal from a folder's menu, by the right button and by the keyboard, and from the button.
        const item = `document.querySelector('[data-testid="fw-menu"] [role="menuitem"]')`;
        const count = async (/** @type {number} */ n) => {
          await until(`${titles}.length === ${n}`, 10000);
          await until(`!document.querySelector('[data-testid="fw-here"] button').disabled`, 10000);
          // The new terminal takes the focus once it has loaded: before that, it would take it from the next menu.
          await until(`!!document.activeElement.closest('nerv-terminal-window')`, 10000);
        };
        const box = await evaluate(`(() => {
          const r = ${named('Desktop')}.getBoundingClientRect();
          return { x: r.x + 60, y: r.y + r.height / 2 };
        })()`);
        for (const type of ['mousePressed', 'mouseReleased'])
          await page('Input.dispatchMouseEvent', { type, ...box, button: 'right', clickCount: 1 });
        await until(`${item}?.textContent.trim() === ${JSON.stringify(words.here)}`, 10000);
        await picture('menu');
        const covered = { 'bx-file-tree': 'under the layer of the open menu; its text was measured above' };
        assert.deepEqual(await evaluate(axeRun('nerv-files-window', covered)), { violations: [], undecided: [] });
        await evaluate(`${item}.click()`);
        await count(4);
        assert.equal(opened.at(-1), join(home, 'Desktop'));
        assert.ok((await evaluate(titles)).includes(`${words.terminal} · ${words.home}/Desktop`));

        await evaluate(`(() => {
          const row = ${named('relay')};
          row.focus();
          row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
        })()`);
        await until(`document.activeElement === ${item} && !!${item}`, 10000);
        await evaluate(
          `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`,
        );
        await count(5);
        assert.equal(opened.at(-1), relay);

        await evaluate(`${named('Downloads')}.focus()`);
        const button = `document.querySelector('[data-testid="fw-here"] button')`;
        await until(`${button}.textContent.trim() === ${JSON.stringify(words.here + ' · Downloads')}`, 10000);
        await evaluate(`${button}.click()`);
        await count(6);
        assert.equal(opened.at(-1), join(home, 'Downloads'));

        // F-174-T85: a file of the tree, dragged with the mouse onto a terminal, pastes its path; a folder stays.
        await press('Desktop');
        await until(`!!${named('plan.stl')}`, 10000);
        const path = `\x1b[200~'${join(home, 'Desktop/plan.stl')}' \x1b[201~`;
        const pasted = async (/** @type {string} */ id, /** @type {string} */ text) => {
          for (let i = 0; i < 200 && typed.get(id) !== text; i++) await new Promise((done) => setTimeout(done, 50));
          assert.equal(typed.get(id), text, 'between paste marks, with no Enter');
        };
        const last = /** @type {string} */ (order.at(-1));
        const screen = `document.querySelector('.bx-wl-window[data-window-id="${last}"] [data-testid="tm-screen"]')`;
        assert.equal(await evaluate(`${named('Desktop')}.hasAttribute('draggable')`), false);
        await evaluate(`document.querySelector('[data-preset="side"] button').click()`);
        await new Promise((done) => setTimeout(done, 300));
        await dragWithMouse({ page, on, evaluate }, named('plan.stl'), screen);
        await pasted(last, path);

        // The same from the file's menu, by the keyboard: in the terminal used last.
        const fileMenu = `(() => {
          const row = ${named('plan.stl')};
          row.focus();
          row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
        })()`;
        const first = /** @type {string} */ (order[1]);
        await evaluate(
          `document.querySelector('.bx-wl-window[data-window-id="${first}"] .xterm-helper-textarea').focus()`,
        );
        await evaluate(fileMenu);
        await until(`document.activeElement === ${item} && !!${item}`, 10000);
        assert.equal(await evaluate(`${item}.textContent.trim()`), words.paste);
        await picture('file-menu');
        assert.deepEqual(await evaluate(axeRun('nerv-files-window', covered)), { violations: [], undecided: [] });
        await evaluate(
          `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`,
        );
        await pasted(first, path);
        await until(
          `document.activeElement?.closest('.bx-wl-window')?.getAttribute('data-window-id') === '${first}'`,
          10000,
        );
        const shownFile = `${titles}.some((x) => x.startsWith('plan.stl'))`;
        assert.equal(await evaluate(shownFile), false, 'asking for its menu does not open the file');
        await press('plan.stl');
        await until(shownFile, 10000);

        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: false,
        });
        // B-656: a viewer's own tab is there before the windows stand in tabs.
        await until(
          `!!document.querySelector('nerv-files-window') && !document.querySelector('.bx-wl-over-page')`,
          10000,
        );
        await until(`!!document.querySelector('nerv-terminals-panel [role="tab"]')`, 10000);
        await evaluate(`document.querySelector('nerv-terminals-panel [role="tab"]').click()`);
        await until(`${rows}.length > 7`, 10000); // F-174-T31: the folder opened last is open again.
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
        await picture('narrow');
        // On a phone the terminal comes in front and joins anew before it takes the path.
        await until(`!!${named('plan.stl')}`, 10000);
        await evaluate(fileMenu);
        await until(`${item}?.textContent.trim() === ${JSON.stringify(words.paste)}`, 10000);
        await evaluate(`${item}.click()`);
        await pasted(first, path + path);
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
