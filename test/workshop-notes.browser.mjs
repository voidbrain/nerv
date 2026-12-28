// @ts-check
// F-169-T02: an owner note on a step: written in the task panel, saved in NERV (the real store and HTTP API), shown as a
// mark on the card, kept after a reload, removed again. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

for (const language of ['en', 'it']) {
  test(`an owner note is saved, marked on its card and removed (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-notes-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-notes-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [1, 2].map((n) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    const proposed = [];
    const acted = [];
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      workshopViews: () => ({ showDone: false, expanded: true }),
      // F-169-T04: the notes go to their records behind the owner's card; here the card is only asked for.
      proposeNotes: async (input) => {
        proposed.push(input);
        return { ok: true, title: 'docs(F-001-T02): owner notes from the NERV Workshop', repos: ['alpha'] };
      },
      act: (action) => {
        acted.push(action);
        return { outcome: 'approval', sortieId: 's1', actionId: 'a1', approvalId: 'p1' };
      },
    });
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const card = `document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T02"]')`;
        const mark = `${card}.querySelector('[data-testid="wg-note-mark"]')`;
        await until(`!!${card}`, 30000);
        assert.equal(await evaluate(`!!${mark}`), false, 'no mark before a note');
        await evaluate(`${card}.click()`);
        const field = `document.querySelector('[data-testid="wg-note"] input')`;
        await until(`!!${field}`, 10000);
        await evaluate(
          `(() => { const f = ${field}; f.value = 'Use the invented fixture'; f.dispatchEvent(new Event('input', { bubbles: true })); f.form.requestSubmit(); })()`,
        );
        await until(`!!${mark}`, 10000);
        await until(
          `document.querySelector('[data-testid="wg-note-text"]')?.textContent.includes('Use the invented fixture')`,
          5000,
        );
        assert.deepEqual(
          store
            .stepNotes()
            .list()
            .map((n) => [n.ref, n.text]),
          [['alpha:F-001-T02', 'Use the invented fixture']],
          'saved in NERV',
        );
        await page('Page.reload', {});
        await until(`!!${mark}`, 30000);
        assert.equal(
          await evaluate(
            `!!document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T01"] [data-testid="wg-note-mark"]')`,
          ),
          false,
          'only the noted step is marked',
        );
        // B-304: with a note saved, axe is clean; axe cannot decide the mark's glyph (non-text characters only), so
        // textContrast measures it against the card.
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('nerv-live-index-card', { '.wg-note-mark': 'measured with textContrast below' })),
          { violations: [], undecided: [] },
          'axe with a note saved',
        );
        assert.deepEqual(await evaluate(textContrast('nerv-live-index-card .wg-note-mark')), [], 'the mark meets AA');
        await evaluate(`${card}.click()`);
        await until(`!!document.querySelector('[data-testid="wg-note-remove"]')`, 10000);
        // F-169-T04: Write the notes into their records asks for the owner's card with the saved notes, words and date.
        const send = `document.querySelector('[data-testid="wg-notes-commit"] button')`;
        assert.match(
          await evaluate(`${send}.textContent`),
          language === 'it' ? /nei record \(1\)/ : /into their records \(1\)/,
        );
        await evaluate(`${send}.click()`);
        await until(
          `/${language === 'it' ? 'In attesa della tua approvazione' : 'Waiting on your approval'}/.test(document.querySelector('[data-testid="wg-notes-state"]').textContent)`,
          10000,
        );
        const [{ notes }] = proposed;
        assert.deepEqual(
          notes.map((/** @type {{ ref: string }} */ n) => n.ref),
          ['alpha:F-001-T02'],
        );
        assert.match(notes[0].updated, /^\d{4}-\d{2}-\d{2}T/);
        assert.equal(acted[0].tool, 'solution.notes_pr');
        assert.deepEqual(acted[0].args, { notes });
        await evaluate(`document.querySelector('[data-testid="wg-note-remove"] button').click()`);
        await until(`!${mark}`, 10000);
        assert.deepEqual(store.stepNotes().list(), []);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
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
