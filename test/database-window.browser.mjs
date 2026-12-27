// @ts-check
// F-174-T18: the Database window on the Coding page, in Chrome (run `npm run build` first) with a stand-in terminal host:
// pick a database, its tables, rows by the page and sorted, a query with suggestions, a refused write, and all of it
// back after a reload. English and Italian, axe clean, no sideways scroll at 390 px. Invented names and rows only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { recordDatabaseUse } from '../src/database-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    title: 'Database',
    data: "NERV's own data",
    readOnly: 'read-only',
    range: 'Rows 1 to 100 of 250',
    next: 'Rows 101 to 200 of 250',
    write: 'This statement writes. Turn on "Allow writes", and NERV first shows you what it would change.',
    wrong: 'no such column: nope',
    found: '2 rows',
  },
  it: {
    title: 'Database',
    data: 'Dati di NERV',
    readOnly: 'sola lettura',
    range: 'Righe da 1 a 100 di 250',
    next: 'Righe da 101 a 200 di 250',
    write: 'Questa istruzione scrive. Attiva "Permetti di scrivere" e NERV ti mostra prima che cosa cambia.',
    wrong: 'no such column: nope',
    found: '2 righe',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Database window (${language})`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-database-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-database-home-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const relay = join(home, 'code/relay');
    const data = join(home, '.nerv');
    mkdirSync(join(relay, 'data'), { recursive: true });
    mkdirSync(data);
    const make = (/** @type {string} */ at, /** @type {string} */ sql) => {
      const db = new DatabaseSync(at);
      db.exec(sql);
      db.close();
    };
    make(
      join(relay, 'data/parts.db'),
      `CREATE TABLE maker(id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT);
       CREATE TABLE part(id INTEGER PRIMARY KEY, name TEXT, grams REAL, maker_id INTEGER REFERENCES maker(id));
       CREATE VIEW heavy AS SELECT name, grams FROM part WHERE grams > 200;
       INSERT INTO maker VALUES (1, 'Invented Works', 'Example Town'), (2, 'Sample & Sons', NULL);
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250)
         INSERT INTO part SELECT i, 'Bracket ' || i, i * 1.5, 1 + i % 2 FROM n;`,
    );
    make(join(data, 'nerv.sqlite'), 'CREATE TABLE note(id INTEGER PRIMARY KEY, words TEXT)');
    const store = new Store(':memory:', undefined, { home });
    const folders = [
      { id: 'home', label: '~', path: home },
      { id: 'relay', label: 'relay', path: relay, readOnly: /** @type {const} */ (true) },
    ];
    const terminals = new Terminals({
      folders: () => folders,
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
      installed: () => true,
      startHost: () => ({ send: () => {}, stop: async () => {} }),
    });
    const token = 'k'.repeat(32);
    const roots = { home, projects: folders.slice(1), denied: [data], data };
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      databases: { roots: () => roots, record: async (use) => recordDatabaseUse(store.ledger, use) },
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
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="tm-database"]')`, 30000);
        const at = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
        const text = (/** @type {string} */ id) => `(${at(id)}?.textContent.replace(/\\s+/g, ' ').trim() ?? '')`;
        const press = (/** @type {string} */ id) => evaluate(`${at(id)}.querySelector('button').click()`);
        const cells = (/** @type {string} */ id, /** @type {number} */ n) =>
          `[...(${at(id)}?.querySelectorAll('tbody tr') ?? [])].map((r) => r.children[${n - 1}].textContent.trim())`;
        await press('tm-database');
        await until(`!!${at('db-place')}`, 10000);
        const choose = async (/** @type {string} */ id, /** @type {string} */ value) => {
          const select = `${at(id)}.querySelector('select')`;
          await until(`[...(${select}?.options ?? [])].some((o) => o.value === ${JSON.stringify(value)})`, 10000);
          await evaluate(
            `(() => { const s = ${select}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
          );
        };
        // The page takes NERV's language from the feed a moment after it draws.
        await until(
          `[...${at('db-place')}.querySelectorAll('option')].some((o) => o.textContent.trim() === ${JSON.stringify(words.data)})`,
          10000,
        );
        assert.equal(await evaluate(text('db-badge')), words.readOnly);
        await choose('db-place', 'nerv');
        await until(`${cells('db-tables', 1)}.join() === 'note'`, 10000);
        await choose('db-place', 'project:relay');
        await until(`${cells('db-tables', 1)}.join() === 'heavy,maker,part'`, 10000);
        const titles = `[...document.querySelectorAll('.bx-wl-title .bx-wl-name')].map((x) => x.textContent.trim())`;
        assert.deepEqual(await evaluate(titles), [`${words.title} · parts.db`]);

        const table = (/** @type {string} */ name) =>
          evaluate(
            `[...${at('db-tables')}.querySelectorAll('tbody button')].find((b) => b.textContent.trim() === '${name}').click()`,
          );
        await table('part');
        await until(`${text('db-range')} === ${JSON.stringify(words.range)}`, 10000);
        assert.deepEqual((await evaluate(cells('db-rows', 2))).slice(0, 2), ['Bracket 1', 'Bracket 2']);
        await picture('database-tables');
        await press('db-next');
        await until(`${text('db-range')} === ${JSON.stringify(words.next)}`, 10000);
        assert.equal((await evaluate(cells('db-rows', 1)))[0], '101');
        // Sorted by the database over all the rows, not within the page.
        const sort = `[...${at('db-rows')}.querySelectorAll('thead button')].find((b) => b.textContent.includes('grams')).click()`;
        await evaluate(sort);
        await until(
          `${cells('db-rows', 3)}[0] === '1.5' && ${text('db-range')} === ${JSON.stringify(words.range)}`,
          10000,
        );
        await evaluate(sort);
        await until(`${cells('db-rows', 3)}[0] === '375'`, 10000);
        assert.deepEqual((await evaluate(cells('db-rows', 3))).slice(0, 2), ['375', '373.5']);

        await evaluate(`${at('db-views')}.querySelectorAll('[role="tab"]')[1].click()`);
        const editor = `${at('db-editor')}?.querySelector('.view-lines')`;
        await until(`!!${editor}`, 20000);
        const type = (/** @type {string} */ words_) => page('Input.insertText', { text: words_ });
        const key = async (/** @type {string} */ name, /** @type {number} */ code, modifiers = 0) => {
          for (const kind of ['keyDown', 'keyUp'])
            await page('Input.dispatchKeyEvent', {
              type: kind,
              key: name,
              code: name,
              windowsVirtualKeyCode: code,
              modifiers,
            });
        };
        const focus = `${at('db-editor')}.querySelector('.native-edit-context, textarea').focus()`;
        const clear = async () => {
          await evaluate(focus);
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'a',
            code: 'KeyA',
            windowsVirtualKeyCode: 65,
            modifiers: process.platform === 'darwin' ? 4 : 2,
            commands: ['selectAll'],
          });
          await key('Backspace', 8);
          await until(`${editor}.textContent.trim() === ''`, 5000);
        };
        await clear();
        await type('SELECT m.name FROM maker m WHERE m.');
        await page('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'c',
          code: 'KeyC',
          text: 'c',
          windowsVirtualKeyCode: 67,
        });
        await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67 });
        const offered = `[...document.querySelectorAll('.suggest-widget.visible .monaco-list-row .label-name')].map((x) => x.textContent)`;
        await until(`${offered}.join() === 'city'`, 10000);
        await picture('database-suggestions');
        await key('Enter', 13);
        await until(`${editor}.textContent.replace(/\\u00a0/g, ' ').endsWith('m.city')`, 5000);
        await type(' IS NULL OR 1');
        await press('db-run');
        await until(`${text('db-said')}.startsWith(${JSON.stringify(words.found)})`, 10000);
        assert.deepEqual(await evaluate(cells('db-result', 1)), ['Invented Works', 'Sample & Sons']);
        await picture('database-query');

        await clear();
        await type('SELECT nope FROM part');
        await press('db-run');
        await until(`${text('db-said')} === ${JSON.stringify(words.wrong)}`, 10000);
        await clear();
        await type('DELETE FROM part');
        await press('db-run');
        await until(`${text('db-said')} === ${JSON.stringify(words.write)}`, 10000);

        await evaluate(AXE_SOURCE);
        const measured = {
          '.bx-wl-title': 'measured below',
          'bx-code-view': 'its colours in test/dashboard-theme.test.ts',
          // It lies under the active window's transparent frame, so axe cannot decide its contrast.
          'nerv-database-window': 'measured below',
        };
        const texts =
          'nerv-terminals-panel :is(.bx-wl-title, nerv-database-window :is(th, td, .said, .meta, select, bx-badge, [role="tab"], button:not(:disabled), summary))';
        const clean = { violations: [], undecided: [] };
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), clean);
        assert.deepEqual(await evaluate(textContrast(texts)), []);
        await evaluate(`${at('db-views')}.querySelectorAll('[role="tab"]')[0].click()`);
        await until(`!!${at('db-rows')}`, 5000);
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), clean);
        assert.deepEqual(await evaluate(textContrast(texts)), []);
        const sizes = `[...document.querySelectorAll('nerv-database-window :is(td, .said, .meta)')].map((x) => getComputedStyle(x).fontSize)`;
        assert.equal(new Set(await evaluate(sizes)).size, 1, 'the tables have the text size of what is around them');

        await new Promise((done) => setTimeout(done, 1300));
        await page('Page.reload');
        await until(`${cells('db-tables', 1)}.join() === 'heavy,maker,part'`, 30000);
        assert.deepEqual(await evaluate(titles), [`${words.title} · parts.db`]);

        // The windows are drawn anew as tabs: what was typed is still there.
        const query = async () => {
          await evaluate(`${at('db-views')}.querySelectorAll('[role="tab"]')[1].click()`);
          await until(`!!${editor}`, 20000);
        };
        await query();
        await evaluate(focus);
        await type('SELECT 7');
        await until(`${editor}.textContent.includes('7')`, 5000);
        await size(390, 844);
        await until(`!${editor} && ${cells('db-tables', 1)}.join() === 'heavy,maker,part'`, 10000);
        await query();
        await until(`${editor}.textContent.replace(/\u00a0/g, ' ') === 'SELECT 7'`, 10000);
        await picture('database-narrow-query');
        await evaluate(`${at('db-views')}.querySelectorAll('[role="tab"]')[0].click()`);
        await until(`${cells('db-tables', 1)}.length === 3`, 10000);
        await table('part');
        await until(`${text('db-range')} === ${JSON.stringify(words.range)}`, 10000);
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
        const room = await evaluate(`${at('db-rows')}.closest('.scroll').clientHeight`);
        assert.ok(room >= 160, `the rows have ${room} px on a phone`);
        await evaluate(`${at('db-range')}.scrollIntoView({ block: 'start' })`);
        await picture('database-narrow');
        await size(1440, 1000);
        await until(`!!${at('tm-close')}`, 10000);
        await press('tm-close');
        await until(`!${at('db-place')}`, 10000);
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
