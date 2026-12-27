// @ts-check
// F-174-T92: a new window of the Coding page starts where the owner is working, the folder lists put what is in use
// first and are searched by typing, and a folder without a database offers those of the other open folders. In English
// and Italian, at 1440 and 390 px. With NERV_PICTURES=<folder> it keeps pictures.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { recordDatabaseUse } from '../src/database-ledger.ts';
import { recordGitEnd, recordGitStart } from '../src/git-ledger.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser, pickByTyping } from './fixtures/browser.mjs';
import { gitProject } from './fixtures/git-project.ts';

const WORDS = {
  en: {
    terminal: 'Terminal',
    files: 'Files',
    groups: ['Open in other windows', 'Used recently', 'Others', 'Merged, nothing left to commit'],
    primary: 'relay · main checkout',
    none: 'There is no SQLite database here.',
    open: 'Open a database',
    pick: 'Choose a project',
  },
  it: {
    terminal: 'Terminale',
    files: 'File',
    groups: ['Aperte in altre finestre', 'Usate di recente', 'Altre', 'Già in main, niente da committare'],
    primary: 'relay · checkout principale',
    none: 'Qui non c’è nessun database SQLite.',
    open: 'Apri un database',
    pick: 'Scegli un progetto',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a new window starts where the owner works (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-start-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const usual = process.env.HOME;
    const p = gitProject();
    for (const name of ['about', 'zed', 'over']) p.worktree(name, '-b', name);
    const db = new DatabaseSync(join(p.lane, 'parts.db'));
    db.exec('CREATE TABLE part(name TEXT)');
    db.close();
    const store = new Store(':memory:', undefined, { home: p.home });
    Object.assign(store, {
      compare: () => ({
        projects: () => ['atlas', 'relay'],
        sides: async (/** @type {string} */ repo) => ({
          repo,
          defaultBranch: 'main',
          branches: ['main'],
          worktrees: ['about', 'lane', 'zed'].map((name) => ({ name, branch: name })),
          hidden: 0,
        }),
        versions: async () => {
          throw new Error('not compared here');
        },
      }),
    });
    const folders = () =>
      p.folders().map(({ id, label, path, kind }) => ({
        id,
        label,
        path,
        ...(kind === 'primary' && { readOnly: /** @type {const} */ (true) }),
      }));
    /** @type {import('../src/terminal-view.ts').SavedWindow[]} */
    let kept = [];
    const terminals = new Terminals({
      folders,
      finished: () => new Set(['relay/about', 'relay/over']),
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: { read: async () => kept, save: async (_device, windows) => void (kept = windows) },
      guard: (command) => command,
      installed: () => true,
      startHost: (hear) => ({
        send: (m) => {
          if (m.type === 'open') queueMicrotask(() => hear({ type: 'opened', id: m.id }));
          else if (m.type === 'close') queueMicrotask(() => hear({ type: 'exit', id: m.id, code: 0 }));
        },
        stop: async () => hear({ type: 'gone' }),
      }),
    });
    const token = 'k'.repeat(32);
    const roots = () => ({ home: p.home, projects: folders(), denied: [] });
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      files: roots,
      databases: {
        roots: () => ({ ...roots(), data: join(p.home, '.nerv') }),
        record: async (use) => recordDatabaseUse(store.ledger, use),
      },
      git: {
        folders: p.folders,
        record: {
          start: async (use) => recordGitStart(store.ledger, use),
          end: async (use) => recordGitEnd(store.ledger, use),
        },
      },
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    try {
      // Chrome starts with the usual home: in an empty one it wakes its updater.
      if (usual) process.env.HOME = usual;
      await browser(async (on) => {
        const { page, evaluate, until, errors } = on;
        process.env.HOME = p.home;
        const picture = async (/** @type {string} */ name) => {
          if (!PICTURES) return;
          const { data: png } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(PICTURES, `${name}-${language}.png`), Buffer.from(png, 'base64'));
        };
        const size = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await size(1440, 1000);
        const signIn = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
          await until(`!!${at('tm-git')}`, 30000);
        };
        const at = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
        const press = (/** @type {string} */ id) => evaluate(`${at(id)}.querySelector('button').click()`);
        const value = (/** @type {string} */ id) => `(${at(id)}?.querySelector('input')?.value ?? '')`;
        const titles = `[...document.querySelectorAll('.bx-wl-title .bx-wl-name')].map((x) => x.textContent.trim())`;
        const shows = (/** @type {string[]} */ ...all) =>
          until(`JSON.stringify(${titles}.sort()) === ${JSON.stringify(JSON.stringify([...all].sort()))}`, 15000);
        const front = (/** @type {string} */ title) =>
          until(
            `document.querySelector('.bx-wl-window.bx-wl-active')?.getAttribute('aria-label') === ${JSON.stringify(title)}`,
            15000,
          );
        const go = async (/** @type {string} */ title) => {
          await evaluate(
            `[...document.querySelectorAll('.bx-wl-window')].find((w) => w.getAttribute('aria-label') === ${JSON.stringify(title)}).focus()`,
          );
          await front(title);
        };
        const close = async (/** @type {string} */ title) => {
          await evaluate(
            `[...document.querySelectorAll('[data-testid="tm-close"] button')].find((b) => b.getAttribute('aria-label').endsWith(${JSON.stringify(title)})).click()`,
          );
          await until(`!${titles}.includes(${JSON.stringify(title)})`, 10000);
        };

        await signIn();
        // Nothing was used yet: the window asks.
        await press('tm-git');
        await until(`${at('git-place')}?.querySelector('input')?.placeholder === ${JSON.stringify(words.pick)}`, 15000);
        assert.equal(await evaluate(value('git-place')), '');
        await close('Git');

        const terminal = `${words.terminal} · relay · lane`;
        await pickByTyping(on, 'tm-folder', 'LANE', 'relay · lane');
        await press('tm-open');
        await shows(terminal);
        await front(terminal);
        await press('tm-git');
        await shows(terminal, 'Git · relay · lane');

        // The Git window goes elsewhere, and the terminal coming to the front does not call it back.
        await pickByTyping(on, 'git-place', 'zed', 'relay · zed');
        await shows(terminal, 'Git · relay · zed');
        await go(terminal);
        await press('tm-git');
        await front('Git · relay · zed');
        await shows(terminal, 'Git · relay · zed');

        // Its list: the folders of the other windows, the one just used, the rest with the main checkout named, the finished ones.
        await evaluate(`${at('git-place')}.querySelector('input').focus()`);
        const list = `[...${at('git-place')}.querySelectorAll('.bx-listbox-group')].map((g) => [g.querySelector('.bx-listbox-group-heading').textContent.trim(), ...[...g.querySelectorAll('.bx-listbox-label')].map((x) => x.textContent.trim())])`;
        await until(`${list}.length === 4`, 10000);
        const [open, recent, rest, done] = words.groups;
        assert.deepEqual(await evaluate(list), [
          [open, 'relay · lane'],
          [recent, 'relay · zed'],
          [rest, words.primary],
          [done, 'relay · about', 'relay · over'],
        ]);
        await picture('folders');
        await evaluate(`${at('git-place')}.querySelector('input').blur()`);

        // Files and Compare start where the Git window is, the last one in front.
        await go('Git · relay · zed');
        await press('tm-files');
        await shows(terminal, 'Git · relay · zed', `${words.files} · relay · zed`);
        await go('Git · relay · zed');
        await press('vc-open');
        await until(`${value('vc-to')} === 'zed'`, 15000);
        await press('vc-close');

        // A folder without a database: the note, the databases of the other open folders, and the field above.
        await press('tm-database');
        await until(`${at('db-note')}?.textContent.trim() === ${JSON.stringify(words.none)}`, 15000);
        const offers = `[...(${at('db-others')}?.querySelectorAll('button') ?? [])].map((b) => b.textContent.trim())`;
        await until(`${offers}.length === 2`, 15000);
        assert.deepEqual(await evaluate(offers), ['parts.db · relay · lane', words.open]);
        await picture('no-database');
        await evaluate(AXE_SOURCE);
        const axe = async () =>
          assert.deepEqual(
            await evaluate(
              axeRun('nerv-database-window', {
                'nerv-database-window': 'under the active window, whose frame is clear',
              }),
            ),
            { violations: [], undecided: [] },
          );
        await axe();
        await evaluate(`${at('db-others')}.querySelectorAll('button')[1].click()`);
        assert.equal(await evaluate(`document.activeElement === ${at('db-open')}.querySelector('input')`), true);
        await evaluate(`document.activeElement.blur()`);
        await evaluate(`${at('db-others')}.querySelectorAll('button')[0].click()`);
        await until(`${titles}.includes('Database · parts.db')`, 15000);
        assert.equal(await evaluate(value('db-place')), 'relay · lane');

        // All closed and the page loaded again: the last folder used.
        for (const title of await evaluate(titles)) await close(title);
        await until(`!document.querySelector('.bx-wl-window')`, 10000);
        const saved = Date.now();
        while (kept.length && Date.now() - saved < 10000) await new Promise((ok) => setTimeout(ok, 50));
        await signIn();
        await until(`${value('tm-folder')} === 'relay · lane'`, 10000);
        await press('tm-git');
        await shows('Git · relay · lane');

        // On a phone, by keyboard: the picker is as wide as the page and picks.
        await size(390, 844);
        await until(`!!document.querySelector('.area-slot.narrow')`, 10000);
        await pickByTyping(on, 'git-place', 'checkout', words.primary);
        await until(`${value('git-place')} === ${JSON.stringify(words.primary)}`, 10000);
        await evaluate(`document.activeElement.blur()`);
        await evaluate(`${at('git-place')}.querySelector('input').focus()`);
        await until(`${at('git-place')}.querySelectorAll('[role="option"]').length === 5`, 10000);
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
        // Also while the window is still reading, and so has little else in it, the list is not cut.
        assert.ok(
          (await evaluate(
            `document.querySelector('.area-slot.narrow nerv-git-window').getBoundingClientRect().height`,
          )) >= 260,
        );
        await picture('folders-narrow');
        await evaluate(`document.activeElement.blur()`);
        await evaluate(`${at('tm-plus')}.querySelector('button').click()`);
        await press('tm-database');
        await until(`${value('db-place')} === ${JSON.stringify(words.primary)}`, 15000);
        await until(`${offers}.length === 1`, 15000);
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
      p.remove();
    }
  });
}
