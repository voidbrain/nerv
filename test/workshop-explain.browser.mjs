// @ts-check
// F-169-T06: Explain in the task panel of a step that waits on the owner: it asks the service, shows the answer marked
// as model text in the owner's language, and says in words when the model fails; a step that is agent work has no
// Explain. In Chrome (run `npm run build` first). Italian and English, axe. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

for (const language of ['en', 'it']) {
  test(
    `Explain answers in plain words on an owner step, or says why not (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-explain-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-explain-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n, extra = {}) => ({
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
        ...extra,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [node(1), node(2, { ownerKind: 'decision', title: 'Owner decision: green or blue' })],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const asked = [];
      let fail = false;
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        workshopViews: () => ({ showDone: false, expanded: true, hideOthers: false }),
        explainStep: async (input) => {
          asked.push(input);
          return fail
            ? { state: 'failed', reason: 'The local model did not answer in time.' }
            : { state: 'ready', text: 'It asks you to pick a colour for the shed.', cached: false };
        },
      });
      const token = 'e'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const card = (n) => `document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T0${n}"]')`;
      const button = `document.querySelector('[data-testid="wg-explain"]')`;
      const answer = `document.querySelector('[data-testid="wg-explain-text"]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${card(2)}`, 30000);

          // Agent work has no Explain.
          await evaluate(`${card(1)}.click()`);
          await until(`document.querySelector('#wg-panel-title')?.textContent.trim() === 'Invented step 1'`, 10000);
          assert.equal(await evaluate(`!!${button}`), false);
          await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);

          // An owner step: Explain asks once, in the page's language, and shows the answer marked as model text.
          await evaluate(`${card(2)}.click()`);
          await until(`!!${button}`, 10000);
          assert.equal(await evaluate(`${button}.textContent.trim()`), language === 'it' ? 'Spiega' : 'Explain');
          await evaluate(`${button}.click()`);
          await until(`${answer}?.textContent.includes('pick a colour')`, 10000);
          assert.deepEqual(asked, [{ ref: 'alpha:F-001-T02', language }]);
          assert.match(
            await evaluate(`document.querySelector('[data-testid="wg-explain"]').closest('section').textContent`),
            language === 'it' ? /Testo del modello/ : /Model text/,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');

          // A failed model says so in words.
          fail = true;
          await evaluate(`${button}.click()`);
          await until(
            `document.querySelector('[data-testid="wg-explain-state"]')?.textContent.includes('did not answer in time')`,
            10000,
          );
          assert.equal(await evaluate(`!!${answer}`), false);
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
    },
  );
}
