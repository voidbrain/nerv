// @ts-check
// F-202-T01: the Gauntlet page joins the real service (makeServer, GET /api/gauntlet over the committed ledger and
// NERV's pack files) and the production build (run `npm run build` first): the packs with their case counts, the
// evaluated models and the pack-by-model results, a pack with no run "not evaluated", Italian and English, axe clean
// in every theme and mode, no sideways scroll at 390 px.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: { notEvaluated: 'not evaluated', results: 'Results by pack and model' },
  it: { notEvaluated: 'non valutato', results: 'Risultati per pacchetto e modello' },
};

/** The header selects, in order: language, theme, mode, colour. */
async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 100));
}

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `F-202-T01 join: the Gauntlet page shows the service's packs, models and results (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-gauntlet-web-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const store = new Store(':memory:');
      const token = 'g'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const panel = `document.querySelector('nerv-gauntlet-panel')`;
      const w = WORDS[language];
      try {
        const api = await (
          await fetch(origin + '/api/gauntlet', { headers: { authorization: 'Bearer ' + token } })
        ).json();
        assert.ok(api.packs.some((/** @type {{ id: string }} */ p) => p.id === 'nerv-planner'));
        // nerv-chronicle has a pack file and no run: every model reads not evaluated on its row.
        const unrun = api.rows.find((/** @type {{ pack: string }} */ r) => r.pack === 'nerv-chronicle');
        assert.deepEqual(unrun.results, {});
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/gauntlet#code=' + login.code });
          await until(`!!${panel}?.querySelector('[data-testid="ga-results"] tbody tr')`, 30000);
          if (language === 'it') await choose(evaluate, 0, 'it');
          await until(`${panel}.textContent.includes(${JSON.stringify(w.results)})`, 10000);
          // The page draws what the API serves: every pack a row, every model a list item and a column.
          assert.equal(
            await evaluate(`${panel}.querySelectorAll('[data-testid="ga-packs"] tbody tr').length`),
            api.packs.length,
          );
          assert.equal(
            await evaluate(`${panel}.querySelectorAll('[data-testid="ga-models"] li').length`),
            api.models.length,
          );
          assert.equal(
            await evaluate(`${panel}.querySelectorAll('[data-testid="ga-results"] thead th').length`),
            api.models.length + 1,
          );
          const chronicle = await evaluate(
            `[...${panel}.querySelectorAll('[data-testid="ga-results"] tbody tr')].find((r) => r.textContent.includes('nerv-chronicle')).textContent`,
          );
          assert.ok(chronicle.includes(w.notEvaluated), chronicle);
          assert.ok(!/\b0%/.test(chronicle), 'no run is never a zero score');
          assert.ok(
            await evaluate(
              `[...${panel}.querySelectorAll('[data-testid="ga-results"] a')].some((a) => /\\d+% \\(\\d+\\/\\d+\\)/.test(a.textContent))`,
            ),
            'a run shows its score and links to the evidence',
          );
          await evaluate(AXE_SOURCE);
          for (const theme of ['simple', 'eva'])
            for (const mode of ['dark', 'light']) {
              await choose(evaluate, 1, theme);
              await choose(evaluate, 2, mode);
              assert.deepEqual(
                await evaluate(axeRun('nerv-gauntlet-panel')),
                { violations: [], undecided: [] },
                `axe ${theme} · ${mode}`,
              );
            }
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((done) => setTimeout(done, 300));
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px',
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
