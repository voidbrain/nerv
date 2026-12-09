// @ts-check
// F-169-T08 (owner 2026-12-05, "is search useful in summary?"): the search box and its scope chips show on Steps and
// Your turn only, the tabs it filters; a query typed there is kept when the owner comes back from another tab. In
// Chrome (run `npm run build` first), English and Italian, axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser, closeSearch } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the search box shows only on the tabs it filters, its query kept (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-search-tabs-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-search-tabs-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          {
            id: 'alpha:F-001-T01',
            repo: 'alpha',
            stepId: 'F-001-T01',
            parent: 'F-001',
            kind: 'step',
            title: 'Paint the shed',
            state: 'available',
            areas: ['core'],
            area: 'core',
            remainingHours: 2,
            dependsOn: [],
            source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
          },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      });
      const token = 't'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const tab = (k) => `document.querySelector('[data-testid="li-tab-${k}"]').click()`;
      const shown = `(() => { const s = document.querySelector('[data-testid="li-search"]'); return !!s && s.getClientRects().length > 0; })()`;
      const query = `document.querySelector('[data-testid="li-search"] input[role="combobox"]')?.value ?? ''`;
      try {
        await browser(async ({ page, evaluate, until }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await evaluate(tab('graph'));
          await until(shown, 10000);
          // One character: kept in the box, no search asked.
          await evaluate(
            `(() => { const i = document.querySelector('[data-testid="li-search"] input[role="combobox"]'); i.value = 'p'; i.dispatchEvent(new Event('input')); })()`,
          );
          await evaluate(tab('summary'));
          await until(`!${shown}`, 10000);
          await evaluate(tab('order'));
          await until(`!${shown}`, 10000);
          await evaluate(tab('todo'));
          await until(shown, 10000);
          assert.equal(await evaluate(query), 'p', 'the query is kept');
          await evaluate(tab('graph'));
          await until(shown, 10000);
          assert.equal(await evaluate(query), 'p', 'the query is kept');
          await evaluate(AXE_SOURCE);
          await closeSearch(evaluate, until);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');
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
