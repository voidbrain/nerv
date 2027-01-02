// @ts-check
// B-244: an area whose work is all done, picked in the Areas panel with Show done on: the index's graph lists a done
// step only while open work depends on it, so it has none of this area's; the view says so in words, with the count
// the Areas panel shows, instead of "No open steps match the selected filters". In Chrome (run `npm run build` first),
// Italian and English, axe clean. Neutral invented data.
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

for (const [language, says] of /** @type {const} */ ([
  ['en', /3 done steps/],
  ['it', /3 passi fatti/],
])) {
  test(`an area with only done steps says why none show (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-donearea-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-donearea-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const answer = (nodes) => {
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({ version: 1, nodes, edges: [] });
      return { state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph };
    };
    const open = {
      id: 'alpha:F-001-T01',
      repo: 'alpha',
      stepId: 'F-001-T01',
      parent: 'F-001',
      kind: 'step',
      title: 'Invented open step',
      state: 'available',
      areas: ['core'],
      remainingHours: 2,
      dependsOn: [],
    };
    const area = (id, done, openCount) => ({
      rank: 1,
      ref: `alpha:${id}`,
      repo: 'alpha',
      id,
      title: id === 'core' ? 'Garden core' : 'Finished speed',
      known: true,
      done,
      open: openCount,
      hoursLeft: openCount * 2,
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      // The index filters by area: the finished area has no open step and no done step open work depends on.
      liveIndexGraph: async (q) => answer(q?.area === 'speed' ? [] : [open]),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [area('core', 0, 1), area('speed', 3, 0)] }),
    });
    const token = 'd'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="wg-finished-areas"] details')`, 30000);
        // F-164-T96: finished areas (0 open) live in a folded group at the bottom of the Areas panel.
        assert.equal(await evaluate(`document.querySelector('[data-testid="wg-finished-areas"] details').open`), false);
        await evaluate(`document.querySelector('[data-testid="wg-finished-areas"] summary').click()`);
        await until(`document.querySelector('[data-testid="wg-finished-areas"] details').open === true`, 5000);
        await until(`!!document.querySelector('bx-button.area[data-area="alpha:speed"]')`, 10000);
        await until(`!!document.querySelector('[data-testid="wg-show-done"]')`, 10000);
        // Show done is a plain button, or an icon button's inner button since the compact toolbar.
        await evaluate(
          `(document.querySelector('[data-testid="wg-show-done"] button') ?? document.querySelector('[data-testid="wg-show-done"]')).click()`,
        );
        await evaluate(`document.querySelector('bx-button.area[data-area="alpha:speed"] button').click()`);
        await until(`!!document.querySelector('.wg-empty')`, 10000);
        await new Promise((done) => setTimeout(done, 300));
        const text = await evaluate(`document.querySelector('.wg-empty').textContent.trim()`);
        assert.match(text, says, text);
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
