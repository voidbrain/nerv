// @ts-check
// F-174-T86: a database opens by a part of its name, by its path and from the Files window, in Chrome (run `npm run build`
// first) with a stand-in terminal host. English and Italian, axe clean in dark and light, no sideways scroll at 390 px.
// Invented names and rows only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { DatabaseConnections } from '../src/database-connections.ts';
import { recordDatabaseUse } from '../src/database-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    field: 'Open a database',
    groups: ['Repositories', "NERV's own data", 'Worktrees', "Coding jobs' worktrees"],
    none: 'No database has this in its name.',
    refused: 'NERV does not open x.db: only files that the Files window shows open here, and none through a link.',
    readOnly: 'read-only',
    here: 'This file is a SQLite database.',
    open: 'Open as database',
    unfinished: 'Not searched to the end: relay. Type more, or paste the path.',
  },
  it: {
    field: 'Apri un database',
    groups: ['Repository', 'Dati di NERV', 'Worktree', 'Worktree dei lavori di codice'],
    none: 'Nessun database ha questo nel nome.',
    refused: 'NERV non apre x.db: qui si aprono solo i file che la finestra File mostra, e nessuno attraverso un link.',
    readOnly: 'sola lettura',
    here: 'Questo file è un database SQLite.',
    open: 'Apri come database',
    unfinished: 'Non cercato fino in fondo: relay. Scrivi di più, o incolla il percorso.',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a database opens by its name, its path or from the Files window (${language})`,
    { timeout: 120000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-open-database-web-'));
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-open-database-home-')));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const data = join(home, '.nerv');
      const make = (/** @type {string} */ at, /** @type {string} */ sql) => {
        mkdirSync(dirname(join(home, at)), { recursive: true });
        const db = new DatabaseSync(join(home, at));
        db.exec(sql);
        db.close();
      };
      make('code/relay/data/parts.db', 'CREATE TABLE part(name TEXT)');
      make('code/relay.worktrees/fix/data/parts.db', 'CREATE TABLE part(name TEXT); CREATE TABLE fixed(name TEXT)');
      make(
        'code/relay.worktrees/job-1a2b/data/parts.db',
        'CREATE TABLE part(name TEXT); CREATE TABLE tried(name TEXT)',
      );
      make('.nerv/nerv.sqlite', 'CREATE TABLE note(words TEXT)');
      make('Documents/club.db', "CREATE TABLE member(name TEXT); INSERT INTO member VALUES ('Invented Person')");
      make('Library/x.db', 'CREATE TABLE a(b)');
      make('.nerv/native-auth.sqlite', 'CREATE TABLE clients(b)');
      const store = new Store(':memory:', undefined, { home });
      const projects = [
        { id: 'relay/fix', label: 'relay · fix', path: join(home, 'code/relay.worktrees/fix') },
        { id: 'relay/job-1a2b', label: 'relay · job-1a2b', path: join(home, 'code/relay.worktrees/job-1a2b') },
        { id: 'relay', label: 'relay', path: join(home, 'code/relay'), readOnly: /** @type {const} */ (true) },
      ];
      /** @type {import('../src/terminal-view.ts').SavedWindow[]} */
      let kept = [];
      const terminals = new Terminals({
        folders: () => [{ id: 'home', label: '~', path: home }, ...projects],
        record: { open: async () => 'sortie', close: async () => {} },
        layouts: { read: async () => kept, save: async (_device, windows) => void (kept = windows) },
        guard: (command) => command,
        installed: () => true,
        startHost: () => ({ send: () => {}, stop: async () => {} }),
      });
      /** A Keychain of the test's own, in memory. @type {Map<string, string>} */
      const passwords = new Map();
      let onMac = true;
      const connections = new DatabaseConnections(store.db, {
        here: () => onMac,
        save: async (label, password) => void passwords.set(label, password),
        read: async (label) => passwords.get(label),
        remove: async (label) => void passwords.delete(label),
      });
      const token = 'k'.repeat(32);
      const roots = { home, projects, denied: [data] };
      const server = makeServer(store, token, {
        webRoot: root,
        language,
        timeZone: 'Europe/Rome',
        terminals,
        files: () => roots,
        connections: () => connections,
        databases: {
          roots: () => ({ ...roots, data }),
          record: async (use) => recordDatabaseUse(store.ledger, use),
        },
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const words = WORDS[language];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const picture = async (/** @type {string} */ name) => {
            if (!PICTURES) return;
            const { data: png } = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(join(PICTURES, `${name}-${language}.png`), Buffer.from(png, 'base64'));
          };
          const size = (/** @type {number} */ width, /** @type {number} */ height) =>
            page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await size(1440, 1000);
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
          const at = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
          const press = (/** @type {string} */ id) => evaluate(`${at(id)}.querySelector('button').click()`);
          await until(`!!${at('tm-database')}`, 30000);
          await press('tm-database');
          const field = `${at('db-open')}?.querySelector('input')`;
          // The page takes NERV's language from the feed a moment after it draws.
          await until(`${field}?.getAttribute('aria-label') === ${JSON.stringify(words.field)}`, 10000);

          const texts = (/** @type {string} */ what) =>
            `[...${at('db-open')}.querySelectorAll('${what}')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim())`;
          const options = texts('[role="option"]');
          const offered = (/** @type {number} */ n) =>
            until(
              `${options}.length === ${n} && !${at('db-open')}.querySelector('[role="option"][aria-disabled="true"]')`,
              10000,
            );
          const tables = `[...(${at('db-tables')}?.querySelectorAll('tbody tr') ?? [])].map((r) => r.children[0].textContent.trim()).join()`;
          /** The page saves its windows a moment after a change. */
          const saved = async (/** @type {string} */ folder, /** @type {string} */ path) => {
            const has = () => kept.some((w) => w.show === 'database' && w.folder === folder && w.path === path);
            for (let i = 0; i < 100 && !has(); i++) await new Promise((done) => setTimeout(done, 100));
            assert.ok(has(), `${folder} ${path} is saved`);
          };
          const key = async (/** @type {string} */ name, /** @type {number} */ code) => {
            for (const type of ['keyDown', 'keyUp'])
              await page('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code });
          };
          const type = async (/** @type {string} */ text) => {
            await evaluate(`(${field}.blur(), ${field}.focus(), ${field}.select())`);
            await page('Input.insertText', { text });
          };
          await evaluate(`${field}.focus()`);
          await offered(4);
          assert.deepEqual(await evaluate(texts('[role="group"] > :first-child')), words.groups);
          await picture('open-database-all');
          await type('part');
          await offered(3);
          assert.ok((await evaluate(options)).at(-1).includes('job-1a2b'), "a coding job's worktree comes last");
          await picture('open-database-name');
          await evaluate(AXE_SOURCE);
          const measured = {
            '.bx-wl-title': 'measured below',
            // It lies under the active window's transparent frame, so axe cannot decide its contrast.
            'nerv-database-window': 'measured below',
            'nerv-file-window': 'measured below',
            // A row half under another window's edge.
            'bx-file-tree': 'measured in test/files-window.browser.mjs',
          };
          const seen =
            'nerv-terminals-panel :is(.bx-wl-title, nerv-database-window :is(input, [role="option"]:not([aria-disabled="true"]), .said, .meta, select, bx-badge), nerv-file-window :is(.note, button, .path))';
          const clean = async (/** @type {string} */ where) => {
            assert.deepEqual(
              await evaluate(axeRun('nerv-terminals-panel', measured)),
              { violations: [], undecided: [] },
              where,
            );
            assert.deepEqual(await evaluate(textContrast(seen)), [], where);
          };
          await clean('names');
          await key('Enter', 13);
          await until(`${tables} === 'part'`, 10000);
          await type('job-1a');
          await offered(1);
          await key('Enter', 13);
          await until(`${tables} === 'part,tried'`, 10000);
          assert.equal(await evaluate(`${at('db-badge')}.textContent.trim()`), words.readOnly);

          const said = (/** @type {string} */ why) => `${at('db-cut')}.textContent.trim() === ${JSON.stringify(why)}`;
          await type('no such name');
          await until(said(words.none), 10000);
          await type(join(home, 'Library/x.db'));
          await until(said(words.refused), 10000);
          await picture('open-database-refused');
          await clean('refused');
          await type(join(home, 'Documents/club.db'));
          await offered(1);
          await key('Enter', 13);
          await until(`${tables} === 'member'`, 10000);

          // It is there again after a reload, though no list of places has the home folder.
          await saved('home', 'Documents/club.db');
          await page('Page.reload');
          await until(`${tables} === 'member'`, 30000);
          assert.deepEqual(
            kept.map((w) => [w.folder, w.path]),
            [['home', 'Documents/club.db']],
          );

          // F-174-T79: saved connections; the password is nowhere in the page once it is sent.
          await evaluate(AXE_SOURCE);
          /**
           * Presses the summary and waits until the page took it: a second press before that is lost, as the browser and
           * the page then undo each other's change. The page's own listener and frame come first, so one frame is enough.
           */
          const toggle = () =>
            evaluate(`new Promise((done) => {
              const box = ${at('dc-saved')}.querySelector('details');
              box.addEventListener('toggle', () => requestAnimationFrame(() => done(true)), { once: true });
              box.querySelector('summary').click();
            })`);
          /** Save is off while the list is read, and until the page took what was typed: a press then does nothing. */
          const save = async () => {
            await until(`!${at('dc-save')}.querySelector('button').disabled`, 10000);
            await press('dc-save');
          };
          await toggle();
          // The browser is told not to remember what is typed: an address may hold a password.
          assert.equal(await evaluate(`${at('dc-saved')}.querySelector('form').autocomplete`), 'off');
          const fill = async (/** @type {string} */ id, /** @type {string} */ value) => {
            await evaluate(`${at(id)}.querySelector('input').focus()`);
            await page('Input.insertText', { text: value });
          };
          const rows = `[...${at('dc-saved')}.querySelectorAll('bx-list-row')].length`;
          await fill('dc-name', 'Parts');
          await fill('dc-address', 'postgres://reader:Invented-9@db.example.test/parts');
          await save();
          await until(`${rows} === 1`, 10000);
          assert.equal(await connections.password('Parts'), 'Invented-9');
          const shown = `document.body.innerText + [...document.querySelectorAll('input')].map((x) => x.value).join()`;
          assert.ok(!(await evaluate(shown)).includes('Invented-9'));
          await fill('dc-name', 'Relay');
          await fill('dc-address', join(home, 'code/relay/data/parts.db'));
          await save();
          await until(`${rows} === 2`, 10000);
          await picture('database-connections');
          await clean('saved connections');
          await press('dc-open');
          await until(`${tables} === 'part'`, 10000);
          await press('dc-remove');
          await until(`${rows} === 1`, 10000);
          assert.equal(passwords.size, 0);
          // A base without a Keychain says so and has no field for a password.
          onMac = false;
          await toggle();
          await toggle();
          await until(`!!${at('dc-no-keychain')} && !${at('dc-password')}`, 10000);
          await clean('saved connections without a Keychain');
          await toggle();

          // From the Files window.
          await press('tm-files');
          const row = (/** @type {string} */ name) =>
            `[...document.querySelectorAll('[data-testid="fw-tree"] [role="treeitem"]')].find((r) => r.querySelector('.bx-sr-only').textContent === ${JSON.stringify(name)})`;
          for (const name of ['relay', 'data', 'parts.db']) {
            await until(`!!${row(name)}`, 10000);
            // It starts at the folder of the database that was open, whose folders are open already.
            await evaluate(`${row(name)}.getAttribute('aria-expanded') === 'true' || ${row(name)}.click()`);
          }
          // From the menu of the file in the tree.
          await evaluate(`(() => {
            const r = ${row('parts.db')}.getBoundingClientRect();
            ${row('parts.db')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 60, clientY: r.y + 5 }));
          })()`);
          const item = `document.querySelector('[data-testid="fw-menu"] [role="menuitem"]')`;
          await until(`${item}?.textContent.trim() === ${JSON.stringify(words.open)}`, 10000);
          await picture('open-database-menu');
          await evaluate(`${item}.click()`);
          await until(`${tables} === 'part'`, 10000);
          await saved('project:relay', 'data/parts.db');
          // And back to the other one, for the button in the file's own window.
          await type(join(home, 'Documents/club.db'));
          await offered(1);
          await key('Enter', 13);
          await until(`${tables} === 'member'`, 10000);
          await until(`${at('fv-note')}?.textContent.trim() === ${JSON.stringify(words.here)}`, 10000);
          assert.equal(await evaluate(`${at('fv-database')}.textContent.trim()`), words.open);
          await picture('open-database-files');
          await evaluate(AXE_SOURCE);
          // B-647-T04: a new window opens on top of the others; side by side, axe reads each one whole.
          await evaluate(`document.querySelector('[data-preset="one"] button').click()`);
          await new Promise((done) => setTimeout(done, 300));
          await clean('from the Files window');
          await press('fv-database');
          await until(`${tables} === 'part'`, 10000);
          await saved('project:relay', 'data/parts.db');

          for (const mode of ['light', 'dark']) {
            await evaluate(
              `localStorage.setItem('nerv.workspace.theme', JSON.stringify({ theme: 'plain', mode: '${mode}', accent: 'orange' }))`,
            );
            for (const [width, height, name] of /** @type {const} */ ([
              [1440, 1000, 'wide'],
              [390, 844, 'narrow'],
            ])) {
              await size(width, height);
              if (width === 1440) await page('Page.reload');
              // The narrow page draws its windows anew.
              await until(`!!document.querySelector('.area-slot.narrow') === ${width === 390}`, 30000);
              // B-647-T04: a new window opens on top of the others; alone, axe reads it whole.
              if (width === 1440) {
                await until(`!!document.querySelector('[data-preset="one"] button')`, 10000);
                await evaluate(`document.querySelector('[data-preset="one"] button').click()`);
              }
              await until(`!!${field} && ${tables} === 'part'`, 30000);
              await type('part');
              await offered(3);
              await evaluate(AXE_SOURCE);
              await clean(`${mode} ${name}`);
              assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
              await picture(`open-database-${mode}-${name}`);
            }
          }
          // More databases than one place gives, and a folder after them: the field names the project.
          mkdirSync(join(home, 'code/relay/data/later'));
          for (let i = 0; i < 101; i++)
            cpSync(join(home, 'code/relay/data/parts.db'), join(home, `code/relay/data/m${i}.db`));
          await size(1440, 1000);
          await until(`!document.querySelector('.area-slot.narrow') && ${tables} === 'part'`, 30000);
          await type('m');
          await until(said(words.unfinished), 10000);
          await picture('open-database-unfinished');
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
    },
  );
}
