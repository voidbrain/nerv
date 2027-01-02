// @ts-check
// F-174-T15: editing a file in the Coding page's file window, in Chrome (run `npm run build` first): typing and saving,
// the warning while a coding job runs there, a file that changed on disk, and unsaved text that would go. Invented names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { recordFileSave } from '../src/file-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    saved: 'Saved.',
    job: 'A coding job works in this folder and may change this file. Edit anyway?',
    changed: 'This file changed on disk since you opened it. Save over it?',
    leave: 'You have changes that are not saved. Drop them?',
    maybe: 'NERV did not answer in time: the file may have been saved. If you save again, NERV checks it first.',
    tools: 'Tools run what is in this file by themselves: a change counts at once, with no further question.',
    packages: 'This is an installed package: it is not edited here.',
  },
  it: {
    saved: 'Salvato.',
    job: 'Un job di codice lavora in questa cartella e può cambiare questo file. Modificare lo stesso?',
    changed: 'Questo file è cambiato sul disco da quando l’hai aperto. Salvare sopra?',
    leave: 'Ci sono modifiche non salvate. Buttarle?',
    maybe:
      'NERV non ha risposto in tempo: il file può essere stato salvato. Se salvi di nuovo, NERV prima lo controlla.',
    tools:
      'Gli strumenti eseguono da soli quello che c’è in questo file: una modifica vale subito, senza altre domande.',
    packages: 'Questo è un pacchetto installato: qui non si modifica.',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`editing a file (${language}) @axe`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-editor-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-editor-home-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const work = join(home, 'code/relay.worktrees/job-a1');
    const put = (/** @type {string} */ path, text = 'invented\n') => {
      mkdirSync(join(work, path, '..'), { recursive: true });
      writeFileSync(join(work, path), text);
    };
    const disk = (/** @type {string} */ path) => readFileSync(join(work, path), 'utf8');
    put('a.md');
    put('b.md', 'the other\n');
    put('.husky/pre-commit', 'echo invented\n');
    put('node_modules/part.js');
    const store = new Store(':memory:', undefined, { home });
    const job = { jobId: 'a1', worktreeJob: 'a1', repoId: 'relay', state: 'completed' };
    store.codingJobList = () => /** @type {any} */ ([job]);
    const terminals = new Terminals({
      folders: () => [{ id: 'relay/job-a1', label: 'relay · job-a1', path: work }],
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: { read: async () => [], save: async () => {} },
      guard: (command) => command,
      startHost: (hear) => ({ send: () => {}, stop: async () => hear({ type: 'gone' }) }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      files: () => ({ home, projects: [{ id: 'relay/job-a1', label: 'relay · job-a1', path: work }], denied: [] }),
      fileSaves: { record: async (use) => recordFileSave(store.ledger, use) },
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors, on }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        const at = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
        const press = async (/** @type {string} */ id) => {
          await until(`!!${at(id)}?.querySelector('button:not(:disabled)')`, 20000);
          await evaluate(`${at(id)}.querySelector('button').click()`);
        };
        const says = (/** @type {string} */ id, /** @type {string} */ text) =>
          until(`${at(id)}?.textContent.trim() === ${JSON.stringify(text)}`, 20000);
        const gone = (/** @type {string} */ id) => until(`!${at(id)}`, 10000);
        const row = (/** @type {string} */ name) =>
          `[...document.querySelectorAll('[data-testid="fw-tree"] [role="treeitem"]')].find((r) => r.querySelector('.bx-sr-only').textContent === ${JSON.stringify(name)})`;
        const pick = async (/** @type {string} */ name) => {
          await until(`!!${row(name)}`, 10000);
          await evaluate(`${row(name)}.click()`);
        };
        const typing = `${at('fv-editor')}?.querySelector('.native-edit-context, textarea.inputarea')`;
        const type = async (/** @type {string} */ text) => {
          await until(`!!${typing}`, 20000);
          await evaluate(`${typing}.focus()`);
          await page('Input.insertText', { text });
          await until(`!${at('fv-save')}.querySelector('button').disabled`, 10000);
        };
        const pageStays = () => evaluate(`!dispatchEvent(new Event('beforeunload', { cancelable: true }))`);
        // The editor colours its text a moment after it changes, in new elements: axe then names one that is gone.
        const drawn = `new Promise((done) => {
          let quiet = setTimeout(done, 300);
          const again = () => (clearTimeout(quiet), (quiet = setTimeout(done, 300)));
          const watch = { subtree: true, childList: true, characterData: true };
          new MutationObserver(again).observe(document.querySelector('nerv-file-window'), watch);
        }).then(() => true)`;
        const check = async (/** @type {string} */ name) => {
          await evaluate(drawn);
          if (PICTURES) {
            const { data } = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(join(PICTURES, `editor-${name}-${language}.png`), Buffer.from(data, 'base64'));
          }
          assert.deepEqual(
            await evaluate(
              axeRun('nerv-file-window', {
                'bx-code-view': 'its colours in test/dashboard-theme.test.ts',
                '.bar, .note': 'measured with textContrast below: the frame of the window in use lies over them',
                'bx-document-view': 'measured with textContrast below, for the same reason',
              }),
            ),
            { violations: [], undecided: [] },
            name,
          );
          // It measures the notes themselves, and everything inside a bar.
          assert.deepEqual(
            await evaluate(
              textContrast('nerv-file-window .note, nerv-file-window .bar, nerv-file-window bx-document-view'),
            ),
            [],
            name,
          );
        };
        await press('tm-files');
        await pick('relay · job-a1');
        await evaluate(AXE_SOURCE);

        // The job ended: no warning. The text typed is the text on disk.
        await pick('a.md');
        await press('fv-edit');
        await until(`!!${at('fv-editor')}`, 10000);
        assert.equal(await evaluate(`!!${at('fv-job')}`), false);
        await type('one ');
        await check('editing');
        await press('fv-save');
        await says('fv-note', words.saved);
        assert.equal(disk('a.md'), 'one invented\n');
        assert.equal(await pageStays(), false, 'nothing is unsaved');

        // It runs again: now the window asks.
        job.state = 'running';
        await press('fv-edit');
        await says('fv-job', words.job);
        assert.equal(await evaluate(`!!${at('fv-editor')}`), false);
        await check('job');
        await press('fv-job-yes');
        await gone('fv-job');

        // The job writes first: saving asks, and then writes over what is there.
        await type('two ');
        put('a.md', 'by the job\n');
        await press('fv-save');
        await says('fv-changed', words.changed);
        assert.equal(disk('a.md'), 'by the job\n');
        await check('changed');
        await press('fv-overwrite');
        await says('fv-note', words.saved);
        assert.equal(disk('a.md'), 'two one invented\n');
        await gone('fv-changed');

        // Unsaved text goes with no other file and no closed window before the owner says so.
        await press('fv-edit');
        await press('fv-job-yes');
        await type('three ');
        await pick('b.md');
        await says('fv-leave', words.leave);
        await says('fv-path', 'a.md');
        await check('leaving');
        await press('fv-stay');
        await gone('fv-leave');
        const closes = `document.querySelectorAll('[data-testid="tm-close"] button')[1]`;
        await evaluate(`${closes}.click()`);
        await says('fv-leave', words.leave);
        assert.equal(await pageStays(), true, 'nor with the page');

        // No answer: it may have been saved, and it was not said to be. The text stays.
        await press('fv-stay');
        await page('Fetch.enable', { patterns: [{ urlPattern: '*/api/files/write' }] });
        on('Fetch.requestPaused', ({ requestId }) => {
          void page('Fetch.fulfillRequest', {
            requestId,
            responseCode: 504,
            body: Buffer.from('{"error":"This does not answer.","code":"silent"}').toString('base64'),
          });
        });
        await press('fv-save');
        await says('fv-note', words.maybe);
        await page('Fetch.disable');
        assert.equal(await evaluate(`${at('fv-editor')}.textContent.includes('three')`), true);
        await pick('b.md');
        await press('fv-drop');
        await says('fv-path', 'b.md');
        assert.equal(disk('a.md'), 'two one invented\n');
        await evaluate(`${closes}.click()`);
        await gone('fv-path');

        await pick('.husky');
        await pick('pre-commit');
        await says('fv-tools', words.tools);
        await until(`!!${at('fv-edit')}`, 10000);
        await pick('node_modules');
        await pick('part.js');
        await says('fv-note', words.packages);
        assert.equal(await evaluate(`!!${at('fv-edit')}`), false);

        // F-174-T94: nor with the Coding page, by a link or by the browser's Back; the windows come back to ask.
        const path = () => evaluate('location.pathname');
        const leaves = async () => {
          await says('fv-leave', words.leave);
          await until(`location.pathname === '/coding'`, 10000);
          // The editor draws its lines again when its place changes.
          await until(`${at('fv-editor')}.textContent.includes('four')`, 10000);
        };
        await evaluate(`document.querySelector('nerv-page-header a[href="/workshop"]').click()`);
        await until(
          `location.pathname === '/workshop' && !!document.querySelector('nerv-page-header a[href="/coding"]')`,
          20000,
        );
        await evaluate(`document.querySelector('nerv-page-header a[href="/coding"]').click()`);
        await press('tm-files');
        // A new Files window starts in the folder used last (F-174-T92), so it is open: a press would close it.
        await pick('a.md');
        await press('fv-edit');
        await press('fv-job-yes');
        await type('four ');
        await press('tm-hide');
        await evaluate(`document.querySelector('nerv-page-header a[href="/workshop"]').click()`);
        await leaves();
        await until(`${at('fv-leave')}.checkVisibility({ visibilityProperty: true })`, 10000);
        await check('leaving-page');
        await press('fv-stay');
        await gone('fv-leave');
        assert.equal(await path(), '/coding');
        await evaluate('history.back()');
        await leaves();
        await press('fv-stay');
        // Nothing typed was lost on the way: it is what a save writes.
        await press('fv-save');
        await says('fv-note', words.saved);
        assert.equal(disk('a.md'), 'four two one invented\n');
        // F-174-T96: that Back changed no page the browser remembers: the next one goes where it was going.
        await evaluate('history.back()');
        await until(
          `location.pathname === '/workshop' && !!document.querySelector('nerv-page-header a[href="/coding"]')`,
          20000,
        );
        await evaluate('history.forward()');
        await until(`location.pathname === '/coding'`, 20000);
        await press('tm-files');
        await pick('a.md');
        await press('fv-edit');
        await press('fv-job-yes');
        await type('five ');
        await evaluate(`document.querySelector('nerv-page-header a[href="/workshop"]').click()`);
        await press('fv-drop');
        await until(`location.pathname === '/workshop' && !${at('fv-editor')}`, 20000);
        assert.equal(disk('a.md'), 'four two one invented\n');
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
