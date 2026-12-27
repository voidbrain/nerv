// @ts-check
// F-174-T82: "Allow writes" and the card of a statement in the Database window, in Chrome (run `npm run build` first) with
// a stand-in terminal host. English and Italian, axe clean in dark and light, no sideways scroll at 390 px. Invented names
// and rows only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { recordDatabaseUse } from '../src/database-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    field: 'Open a database',
    own: "NERV's own data",
    readOnly: 'read-only',
    allowed: 'writes allowed',
    ask: 'This statement writes. Turn on "Allow writes", and NERV first shows you what it would change.',
    waits: 'Nothing is written yet: see below.',
    effect: 'DELETE part. 2 rows would change.',
    left: 'Not run.',
    changed: '2 rows changed',
    heavy: 'It drops or alters a part of the database.',
    primary: 'This database belongs to a main checkout, where nothing is written. Open it in a worktree.',
    replaces: 'REPLACE can also delete rows that are already there. They are not counted.',
    only: 'This window only reads: the statement was not run.',
    badge: 'This Mac',
  },
  it: {
    field: 'Apri un database',
    own: 'Dati di NERV',
    readOnly: 'sola lettura',
    allowed: 'si può scrivere',
    ask: 'Questa istruzione scrive. Attiva "Permetti di scrivere" e NERV ti mostra prima che cosa cambia.',
    waits: 'Non è ancora stato scritto nulla: guarda qui sotto.',
    effect: 'DELETE part. Cambierebbero 2 righe.',
    left: 'Non eseguita.',
    changed: '2 righe cambiate',
    heavy: 'Elimina o modifica la struttura del database.',
    primary: 'Questo database è di un checkout principale, dove non si scrive. Aprilo in un worktree.',
    replaces: 'REPLACE può anche eliminare righe che ci sono già. Non sono nel conto.',
    only: 'Questa finestra legge soltanto: l’istruzione non è stata eseguita.',
    badge: 'Questo Mac',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a statement that writes runs only from its card (${language})`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-database-writes-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-database-writes-home-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const data = join(home, '.nerv');
    const make = (/** @type {string} */ at, /** @type {string} */ sql) => {
      mkdirSync(dirname(join(home, at)), { recursive: true });
      const db = new DatabaseSync(join(home, at));
      db.exec(sql);
      db.close();
    };
    make(
      'code/relay/data/parts.db',
      "CREATE TABLE part(name TEXT, maker TEXT); INSERT INTO part VALUES ('bolt', 'a'), ('nut', 'a'), ('cog', 'b')",
    );
    make('.nerv/nerv.sqlite', 'CREATE TABLE note(words TEXT)');
    make('code/atlas/gears.db', 'CREATE TABLE gear(name TEXT)');
    const parts = () => {
      const db = new DatabaseSync(join(home, 'code/relay/data/parts.db'), { readOnly: true });
      const names = db
        .prepare('SELECT name FROM part')
        .all()
        .map((r) => r.name);
      db.close();
      return names;
    };
    const store = new Store(':memory:', undefined, { home });
    const projects = [
      { id: 'relay', label: 'relay', path: join(home, 'code/relay') },
      { id: 'atlas', label: 'atlas', path: join(home, 'code/atlas'), readOnly: /** @type {const} */ (true) },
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
    const token = 'k'.repeat(32);
    const roots = { home, projects, denied: [data] };
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      files: () => roots,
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
        const press = async (/** @type {string} */ id) => {
          await until(`!!${at(id)}?.querySelector('button:not(:disabled)')`, 15000);
          await evaluate(`${at(id)}.querySelector('button').click()`);
        };
        await until(`!!${at('tm-database')}`, 30000);
        await press('tm-database');
        const field = `${at('db-open')}?.querySelector('input')`;
        // The page takes NERV's language from the feed a moment after it draws.
        await until(`${field}?.getAttribute('aria-label') === ${JSON.stringify(words.field)}`, 10000);

        const text = (/** @type {string} */ id) => `(${at(id)}?.textContent ?? '').replace(/\\s+/g, ' ').trim()`;
        const says = (/** @type {string} */ id, /** @type {string} */ what) =>
          until(`${text(id)}.startsWith(${JSON.stringify(what)})`, 15000);
        const key = async (/** @type {string} */ name, /** @type {number} */ code, more = {}) => {
          for (const type of ['keyDown', 'keyUp'])
            await page('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...more });
        };
        const editor = `${at('db-editor')}?.querySelector('.view-lines')`;
        const query = async () => {
          await until(`!!${at('db-views')}`, 30000);
          await evaluate(`${at('db-views')}.querySelectorAll('[role="tab"]')[1].click()`);
          await until(`!!${editor}`, 20000);
        };
        const write = async (/** @type {string} */ sql) => {
          await evaluate(`${at('db-editor')}.querySelector('.native-edit-context, textarea').focus()`);
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'a',
            code: 'KeyA',
            windowsVirtualKeyCode: 65,
            modifiers: process.platform === 'darwin' ? 4 : 2,
            commands: ['selectAll'],
          });
          await key('Backspace', 8);
          await page('Input.insertText', { text: sql });
          await until(`${editor}.textContent.replace(/\u00a0/g, ' ') === ${JSON.stringify(sql)}`, 10000);
        };
        const open = async (/** @type {string} */ name) => {
          // The database before stays on the page until this one is read.
          await evaluate(`${at('db-views')}?.setAttribute('data-before', '')`);
          await evaluate(`${field}.focus()`);
          await page('Input.insertText', { text: name });
          await until(
            `${at('db-open')}.querySelectorAll('[role="option"]:not([aria-disabled="true"])').length === 1`,
            15000,
          );
          await key('Enter', 13);
          await until(`${at('db-views')}?.hasAttribute('data-before') === false`, 15000);
        };
        const flip = () => evaluate(`${at('db-allow')}.querySelector('[role="switch"], input, button').click()`);
        const button = (/** @type {0 | 1} */ n) =>
          evaluate(`${at('db-card')}.querySelectorAll('button')[${n}].click()`);
        const DELETE = "DELETE FROM part WHERE maker = 'a'";
        await open('parts');
        await query();
        await write(DELETE);
        await press('db-run');
        await says('db-said', words.ask);
        await picture('allow-writes-off');
        await flip();
        await says('db-badge', words.allowed);
        await press('db-run');
        await says('db-said', words.waits);
        assert.ok((await evaluate(text('db-card'))).includes(words.effect));
        assert.equal(await evaluate(text('db-card-sql')), DELETE);
        assert.equal(await evaluate(text('db-card-where')), 'relay · data/parts.db');
        assert.equal(parts().length, 3, 'the card writes nothing');
        const buttons = await evaluate(
          `[...${at('db-card')}.querySelectorAll('button')].map((x) => x.textContent.trim())`,
        );
        const [no, yes] = language === 'en' ? ['Do not run it', 'Run it'] : ['Non eseguire', 'Esegui'];
        const at0 = /** @type {0 | 1} */ (buttons.indexOf(yes));
        const at1 = /** @type {0 | 1} */ (buttons.indexOf(no));
        assert.deepEqual([...buttons].sort(), [no, yes].sort());

        await evaluate(AXE_SOURCE);
        const measured = {
          '.bx-wl-title': 'measured below',
          'bx-code-view': 'its colours in test/dashboard-theme.test.ts',
          // It lies under the active window's transparent frame, so axe cannot decide its contrast.
          'nerv-database-window': 'measured below',
        };
        const seen =
          'nerv-terminals-panel :is(.bx-wl-title, nerv-database-window :is(p, pre, h3, .said, .meta, select, bx-badge, bx-toggle, [role="tab"], button:not(:disabled)))';
        const clean = async (/** @type {string} */ where) => {
          assert.deepEqual(
            await evaluate(axeRun('nerv-terminals-panel', measured)),
            { violations: [], undecided: [] },
            where,
          );
          const faint = /** @type {{ text: string }[]} */ (await evaluate(textContrast(seen)));
          // The badge on the active window's title bar is 4.34 to 1 in light: F-174-T87.
          const known = (/** @type {{ text: string }} */ x) => where.startsWith('light') && x.text === words.badge;
          assert.deepEqual(
            faint.filter((x) => !known(x)),
            [],
            where,
          );
        };
        await clean('dark card');
        await button(at1);
        await says('db-said', words.left);
        assert.equal(await evaluate(`!!${at('db-card')}`), false);
        await press('db-run');
        await says('db-said', words.waits);
        // Another text in the editor takes the card away.
        await write('SELECT 1');
        await until(`!${at('db-card')}`, 5000);
        // For good: the same text again has no card until Run makes a new one.
        await write(DELETE);
        assert.equal(await evaluate(`!!${at('db-card')}`), false);
        await press('db-run');
        await until(`!!${at('db-card')}`, 15000);
        await button(at0);
        await says('db-said', words.changed);
        assert.deepEqual(parts(), ['cog']);
        await write('DROP TABLE part');
        await press('db-run');
        await says('db-card-heavy', words.heavy);

        await write("REPLACE INTO part VALUES ('pin', 'b')");
        await press('db-run');
        await says('db-card-replaces', words.replaces);

        // A main checkout's database has no switch either, and the refusal says why.
        await open('gears');
        await query();
        await until(`!!${at('db-run')} && !${at('db-allow')}`, 15000);
        await write('DELETE FROM gear');
        await press('db-run');
        await says('db-said', words.primary);

        // NERV's own data has no switch, and the one that was on is off.
        await open('nerv.sqlite');
        await says('db-badge', words.readOnly);
        await query();
        assert.equal(await evaluate(`!!${at('db-allow')}`), false);
        await write('DELETE FROM note');
        await press('db-run');
        await says('db-said', words.only);
        await open('parts');
        await query();
        await says('db-badge', words.readOnly);
        assert.deepEqual(parts(), ['cog'], 'the card that was left did nothing');
        for (let i = 0; i < 100 && !kept.some((w) => w.path === 'data/parts.db'); i++)
          await new Promise((done) => setTimeout(done, 100));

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
            // The narrow page draws its windows anew, and "Allow writes" is off in a new one.
            await until(`!!document.querySelector('.area-slot.narrow') === ${width === 390}`, 30000);
            await query();
            await says('db-badge', words.readOnly);
            await write('DROP TABLE part');
            await flip();
            await says('db-badge', words.allowed);
            await press('db-run');
            await says('db-card-heavy', words.heavy);
            await evaluate(AXE_SOURCE);
            await clean(`${mode} ${name}`);
            assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
            await evaluate(`${at('db-card')}.scrollIntoView({ block: 'center' })`);
            await picture(`allow-writes-${mode}-${name}`);
          }
        }
        assert.deepEqual(parts(), ['cog']);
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
