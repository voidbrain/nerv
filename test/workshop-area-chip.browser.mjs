// @ts-check
// F-164-T86 (owner 2026-12-06: "is area filter useful here?"; replaces the B-224 sync of the side column and the Area
// filter): the top row has no Area filter; the Areas panel is the one place to pick areas, and each picked area shows as
// a chip on the toolbar line whose button takes it out. In Chrome (run `npm run build` first); Italian and English; axe.
// Neutral invented data.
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

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a picked area is a chip on the toolbar line, with no Area filter (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-area-chip-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-area-chip-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const steps = [
        ['alpha:F-001-T01', 'api'],
        ['alpha:F-002-T01', 'ui'],
        ['beta:F-003-T01', 'docs'],
      ];
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: steps.map(([id, area]) => ({
          id,
          repo: id.split(':')[0],
          stepId: id.split(':')[1],
          parent: id.split(':')[1].slice(0, 5),
          kind: 'step',
          title: `Invented step ${id}`,
          state: 'available',
          areas: [area],
          area,
          remainingHours: 1,
          dependsOn: [],
          source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
        })),
        edges: [],
        facets: { repos: ['alpha', 'beta'], lanes: [], areas: ['api', 'ui', 'docs'] },
        repos: [
          { id: 'alpha', emoji: null, label: 'Alpha' },
          { id: 'beta', emoji: null, label: 'Beta' },
        ],
      });
      const area = (ref, title) => ({
        rank: 1,
        ref,
        repo: ref.split(':')[0],
        id: ref.split(':')[1],
        title,
        known: true,
        done: 0,
        open: 1,
        hoursLeft: 1,
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({
          state: 'ready',
          problems: [],
          areas: [
            area('alpha:api', 'Invented API'),
            area('alpha:ui', 'Invented UI'),
            area('beta:docs', 'Invented docs'),
          ],
        }),
        liveIndexOrder: () => ({ state: 'ready', order: steps.map(([id]) => id) }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const button = (ref) => `document.querySelector('[data-testid="wg-areas"] bx-button[data-area="${ref}"] button')`;
      const click = (ref, shift = false) =>
        `${button(ref)}.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: ${shift} }))`;
      const chips = `[...document.querySelectorAll('[data-testid="wg-bar"] [data-testid="wg-area-chip"] button')]`;
      const cards = `document.querySelectorAll('.wg-node').length`;
      const remove = language === 'it' ? 'Togli l’area' : 'Remove area';
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${button('alpha:api')} && !!document.querySelector('[data-testid="wg-filter-lane"]')`, 30000);
          await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button')?.click()`);
          await until(`${cards} === 3`, 10000);
          assert.equal(
            await evaluate(`!!document.querySelector('[data-testid="wg-filter-area"]')`),
            false,
            'no Area filter',
          );
          assert.equal(await evaluate(`${chips}.length`), 0);

          // A pick in the Areas panel shows as a chip; Shift adds a second.
          await evaluate(click('alpha:api'));
          await until(`${chips}.length === 1 && ${cards} === 1`, 5000);
          await evaluate(click('alpha:ui', true));
          await until(`${chips}.length === 2 && ${cards} === 2`, 5000);
          assert.deepEqual(
            await evaluate(`${chips}.map((c) => [c.textContent.trim(), c.getAttribute('aria-label')])`),
            [
              ['Invented API ×', `${remove} Invented API`],
              ['Invented UI ×', `${remove} Invented UI`],
            ],
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');

          // A chip's button takes its area out, in the panel too.
          await evaluate(`${chips}[0].click()`);
          await until(`${chips}.length === 1 && ${button('alpha:api')}.getAttribute('aria-pressed') === 'false'`, 5000);
          assert.equal(await evaluate(`${button('alpha:ui')}.getAttribute('aria-pressed')`), 'true');
          await evaluate(`${chips}[0].click()`);
          await until(`${chips}.length === 0 && ${cards} === 3`, 5000);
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
