// @ts-check
// F-174-T19: the schema diagram in the Database window on the Coding page, in Chrome (run `npm run build` first) with a
// stand-in terminal host: open from the tables already read (no new server request), see boxes, PK/FK marks and a line,
// click a table to browse its rows, close with X and Escape (yielding to controls that use Escape first), axe clean, no
// sideways scroll at 390 px. English and Italian, invented names and rows only.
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
import { browser, pickByTyping } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    main: 'relay · main checkout',
    readOnly: 'read-only',
    diagram: 'Diagram',
    pk: 'Primary key',
    fk: 'Foreign key',
    references: 'references',
    range: 'Rows 1 to 2 of 2',
  },
  it: {
    main: 'relay · checkout principale',
    readOnly: 'sola lettura',
    diagram: 'Diagramma',
    pk: 'Chiave primaria',
    fk: 'Chiave esterna',
    references: 'fa riferimento a',
    range: 'Righe da 1 a 2 di 2',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Database window schema diagram (${language})`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-database-diagram-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-database-diagram-home-')));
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
       INSERT INTO part VALUES (1, 'Bracket 1', 150, 1), (2, 'Bracket 2', 250, 2);`,
    );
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
      await browser(async (on) => {
        const { page, evaluate, until, errors, network } = on;
        const picture = async (/** @type {string} */ name) => {
          if (!PICTURES) return;
          const { data: png } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(PICTURES, `${name}-${language}.png`), Buffer.from(png, 'base64'));
        };
        const size = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await size(1440, 1000);
        await page('Network.enable');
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
        const escape = async () => {
          for (const type of ['keyDown', 'keyUp'])
            await page('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        };
        const dbCalls = () => network.filter((r) => r.url.includes('/api/databases/')).length;

        await press('tm-database');
        await until(`!!${at('db-place')}`, 10000);
        await until(`${text('db-badge')} === ${JSON.stringify(words.readOnly)}`, 10000);
        await pickByTyping(on, 'db-place', 'relay', words.main);
        await until(`${cells('db-tables', 1)}.join() === 'heavy,maker,part'`, 10000);
        assert.equal(await evaluate(text('db-diagram')), words.diagram);

        // Opening the diagram uses the tables already read and asks the server nothing new.
        const before = dbCalls();
        assert.ok(before > 0, 'the tables were already read from the server');
        await press('db-diagram');
        await until(`!!${at('db-schema')}`, 10000);
        assert.equal(dbCalls(), before, 'opening the diagram sends no request to the server');
        const q = (/** @type {string} */ sel) => `${at('db-schema')}.querySelector(${JSON.stringify(sel)})`;
        const boxes = `[...${at('db-schema')}.querySelectorAll('.bx-sd-table')].map((x) => x.dataset.table).sort()`;
        assert.deepEqual(await evaluate(boxes), ['heavy', 'maker', 'part']);
        assert.equal(
          await evaluate(`${q('[data-table="maker"] [data-col="id"] .bx-sd-pk .bx-sr-only')}?.textContent.trim()`),
          words.pk,
        );
        assert.equal(
          await evaluate(`${q('[data-table="part"] [data-col="maker_id"] .bx-sd-fk .bx-sr-only')}?.textContent.trim()`),
          words.fk,
        );
        assert.ok(
          await evaluate(
            `${q('[data-table="part"] [data-col="maker_id"]')}?.textContent.includes(${JSON.stringify(words.references)})`,
          ),
        );
        assert.ok(await evaluate(`!!${q('svg path.bx-sd-line[data-fk="part.maker_id"]')}`));
        await picture('database-diagram');

        await evaluate(AXE_SOURCE);
        const measured = {
          '.bx-wl-title': 'measured below',
          // It lies under the active window's transparent frame, so axe cannot decide its contrast.
          'nerv-database-window': 'measured below',
        };
        const texts =
          'nerv-terminals-panel :is(.bx-wl-title, nerv-database-window :is(th, td, .said, .meta, select, bx-badge, [role="tab"], button:not(:disabled), nerv-database-diagram))';
        const clean = { violations: [], undecided: [] };
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), clean);
        assert.deepEqual(await evaluate(textContrast(texts)), []);

        // Clicking a table in the diagram opens its rows and leaves the diagram.
        await evaluate(`${at('db-schema')}.querySelector('[data-table="part"] button.bx-sd-head').click()`);
        await until(`!${at('db-schema')} && ${text('db-range')} === ${JSON.stringify(words.range)}`, 10000);
        assert.deepEqual(await evaluate(cells('db-rows', 2)), ['Bracket 1', 'Bracket 2']);

        // Open again and close with X: brings back the rows shown before without asking the server.
        const beforeAgain = dbCalls();
        await press('db-diagram');
        await until(`!!${at('db-schema')}`, 10000);
        assert.equal(dbCalls(), beforeAgain);
        await press('db-diagram-close');
        await until(`!${at('db-schema')} && ${text('db-range')} === ${JSON.stringify(words.range)}`, 10000);

        // Escape yields to an active FK column first, then closes the diagram on the next press.
        await press('db-diagram');
        await until(`!!${at('db-schema')}`, 10000);
        await evaluate(`${at('db-schema')}.querySelector('[data-table="part"] [data-col="maker_id"]').focus()`);
        await until(
          `${at('db-schema')}.querySelector('.bx-sd-readout')?.textContent.trim() === 'part.maker_id → maker.id'`,
          5000,
        );
        await escape();
        await until(`${at('db-schema')}.querySelector('.bx-sd-readout')?.textContent.trim() === ''`, 5000);
        assert.ok(await evaluate(`!!${at('db-schema')}`), 'first Escape cleared the active FK without closing');
        await escape();
        await until(`!${at('db-schema')} && ${text('db-range')} === ${JSON.stringify(words.range)}`, 10000);

        // Escape yields to an open combobox in the window before closing the diagram.
        await press('db-diagram');
        await until(`!!${at('db-schema')}`, 10000);
        await evaluate(`(() => { const i = ${at('db-place')}.querySelector('input'); i.blur(); i.focus(); })()`);
        await until(`!!${at('db-place')}.querySelector('[role="listbox"]')`, 5000);
        await escape();
        await until(`!${at('db-place')}.querySelector('[role="listbox"]')`, 5000);
        assert.ok(await evaluate(`!!${at('db-schema')}`), 'combobox used Escape first');
        await escape();
        await until(`!${at('db-schema')} && ${text('db-range')} === ${JSON.stringify(words.range)}`, 10000);

        // 390 px wide: no sideways page scroll and axe clean.
        await size(390, 844);
        await until(`!!document.querySelector('.area-slot.narrow') && ${cells('db-tables', 1)}.length === 3`, 15000);
        await press('db-diagram');
        await until(`!!${at('db-schema')}?.querySelector('svg path.bx-sd-line[data-fk="part.maker_id"]')`, 10000);
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), clean);
        assert.deepEqual(await evaluate(textContrast(texts)), []);
        await picture('database-diagram-narrow');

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
